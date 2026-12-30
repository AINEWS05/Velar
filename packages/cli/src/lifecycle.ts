import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
// Not from the package as a whole: see log.ts.
import { LIFECYCLE_EVENT_VERSION } from '@usevelar/shared/dist/versions'
import type { LifecycleEvent } from '@usevelar/shared'
import { computeActor, withKeyedActor } from './actor-key'
import { computeProjectPseudonym } from './wire-mapper'
import { ownCliVersion } from './cli-version'
import { whileLocked } from './file-lock'
import type { ReporterConfig, FetchFn } from './reporter'

/**
 * Phase 4a-2 — Lifecycle Event tracking and (best-effort) reporting.
 *
 * A SEPARATE stream from the per-operation Action Envelope (wire-mapper.ts)
 * — its own local queue file, its own wire shape. See lifecycle-event.ts in
 * @usevelar/shared for the full rationale on why this must never be
 * conflated with Action Envelopes, and why any dashboard aggregate built
 * from it must say "connected installs", never "total installs".
 */

/** These fire at most once per project, ever — every other type fires every time it's called (each call is already a discrete, deliberate action). */
const FIRST_ONLY_TYPES: ReadonlySet<LifecycleEvent['eventType']> = new Set([
  'first_real_decision',
  'first_real_critical_block',
])

function stateFilePath(velarDir: string): string {
  return path.join(velarDir, 'lifecycle-state.json')
}

function lifecycleQueuePath(velarDir: string): string {
  return path.join(velarDir, 'queue', 'lifecycle-pending.jsonl')
}

/** Reached before an account was connected (`init`, then `login`). Sent once there is one, with the time they really happened. */
const WAITING_TYPES: ReadonlySet<LifecycleEvent['eventType']> = new Set(['init_success', 'doctor_pass', 'test_pass'])

interface LifecycleState {
  firedTypes: string[]
  waiting?: Array<Pick<LifecycleEvent, 'eventType' | 'occurredAt'>>
}

function readState(velarDir: string): LifecycleState {
  try {
    const parsed = JSON.parse(fs.readFileSync(stateFilePath(velarDir), 'utf8'))
    return {
      firedTypes: Array.isArray(parsed?.firedTypes) ? parsed.firedTypes : [],
      waiting: Array.isArray(parsed?.waiting) ? parsed.waiting.filter((w: LifecycleEvent | null) => w && WAITING_TYPES.has(w.eventType) && !Number.isNaN(Date.parse(w.occurredAt))) : [],
    }
  } catch {
    return { firedTypes: [] }
  }
}

function writeState(velarDir: string, { firedTypes, waiting }: LifecycleState): void {
  fs.mkdirSync(velarDir, { recursive: true })
  fs.writeFileSync(stateFilePath(velarDir), JSON.stringify(waiting?.length ? { firedTypes, waiting } : { firedTypes }, null, 2) + '\n', 'utf8')
}

function readLifecycleQueue(velarDir: string): LifecycleEvent[] {
  const qPath = lifecycleQueuePath(velarDir)
  if (!fs.existsSync(qPath)) return []
  return fs
    .readFileSync(qPath, 'utf8')
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => {
      try {
        const parsed = JSON.parse(l)
        return parsed && typeof parsed.eventId === 'string' ? (parsed as LifecycleEvent) : null
      } catch {
        return null
      }
    })
    .filter((e): e is LifecycleEvent => e !== null)
}

function writeLifecycleQueue(velarDir: string, items: LifecycleEvent[]): void {
  const qPath = lifecycleQueuePath(velarDir)
  fs.mkdirSync(path.dirname(qPath), { recursive: true })
  fs.writeFileSync(qPath, items.length ? items.map((i) => JSON.stringify(i)).join('\n') + '\n' : '', 'utf8')
}

function appendToLifecycleQueue(velarDir: string, event: LifecycleEvent): void {
  const qPath = lifecycleQueuePath(velarDir)
  fs.mkdirSync(path.dirname(qPath), { recursive: true })
  whileLocked(qPath, () => fs.appendFileSync(qPath, JSON.stringify(event) + '\n', 'utf8'))
}

export function buildLifecycleEvent(
  type: LifecycleEvent['eventType'],
  context: { tenantId: string; projectName: string },
): LifecycleEvent {
  return {
    lifecycleVersion: LIFECYCLE_EVENT_VERSION,
    eventId: randomUUID(),
    tenantId: context.tenantId,
    projectPseudonym: computeProjectPseudonym(context.tenantId, context.projectName),
    actor: computeActor(),
    eventType: type,
    occurredAt: new Date().toISOString(),
    cliVersion: ownCliVersion(),
  }
}

/** For a command: a person waits for it. The sender has more time (reporter.ts). */
const SEND_TIMEOUT_MS = 1500
const SENDER_TIMEOUT_MS = 10_000
/** How long one command may spend sending milestones. */
const SEND_BUDGET_MS = 3000
/** What the server answers when it will never take this one: malformed, or meant for an organization this token is not for. A proxy that says 403 does not count. */
const REFUSALS: ReadonlySet<unknown> = new Set(['invalid_payload', 'org_mismatch'])

/**
 * One direct, bounded-timeout best-effort send — bypasses the local queue
 * entirely. Used for `uninstall_reported`: by the time it's known,
 * .velar/ (where the queue would live) is about to be deleted anyway, so
 * there's no "later" to durably retry into.
 */
export async function sendLifecycleEvent(config: ReporterConfig, event: LifecycleEvent, fetchImpl: FetchFn): Promise<boolean> {
  return (await post(config, event, fetchImpl)) === 'sent'
}

async function post(config: ReporterConfig, event: LifecycleEvent, fetchImpl: FetchFn, timeoutMs = SEND_TIMEOUT_MS): Promise<'sent' | 'refused' | 'failed'> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetchImpl(`${config.apiBaseUrl}/api/v1/lifecycle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.token}` },
      body: JSON.stringify(withKeyedActor(event)),
      signal: controller.signal,
    })
    if (res.ok) return 'sent'
    const answer = (await res.json()) as { error?: unknown } | null
    return REFUSALS.has(answer?.error) ? 'refused' : 'failed'
  } catch {
    return 'failed'
  } finally {
    clearTimeout(timer)
  }
}

/** Also called by the sender after the operations (reporter.ts), then with a deadline: the init commands and the hooks only queue their milestones. */
export async function flushLifecycleQueue(velarDir: string, config: ReporterConfig, fetchImpl: FetchFn, deadlineMs?: number, goOn: () => boolean = () => true): Promise<void> {
  const deadline = deadlineMs ?? Date.now() + SEND_BUDGET_MS
  for (const item of readLifecycleQueue(velarDir)) {
    // Of another organization: it waits for a login to that one, like the events in reporter.ts.
    if (config.orgId !== undefined && item.tenantId !== config.orgId) continue
    if (Date.now() >= deadline || !goOn() || (await post(config, item, fetchImpl, deadlineMs === undefined ? SEND_TIMEOUT_MS : SENDER_TIMEOUT_MS)) === 'failed') return
    if (!fs.existsSync(lifecycleQueuePath(velarDir))) return
    // Read again: another hook may have added one in the meantime.
    whileLocked(lifecycleQueuePath(velarDir), () => writeLifecycleQueue(velarDir, readLifecycleQueue(velarDir).filter((e) => e.eventId !== item.eventId)))
  }
}

/**
 * Records (and, if logged in, best-effort reports) a lifecycle milestone.
 *
 * `first_real_decision`/`first_real_critical_block` are deduplicated
 * PERMANENTLY per project via .velar/lifecycle-state.json, regardless of
 * login state at the time — this is deliberate: if a user runs Velar
 * locally-only for months, then logs in, the next real block must NOT be
 * (mis)reported as "first ever", since it isn't. The true first occurrence
 * is recorded locally the moment it happens; only the *reporting* of it is
 * gated on being logged in, and if it happened before login, it is never
 * retroactively (and misleadingly) reported as fresh.
 *
 * Nothing is queued or sent when `context.tenantId` is falsy (not logged in)
 * — see lifecycle-event.ts for why this is what makes any server-side
 * aggregate a count of "connected installs". What a person did on the way to
 * connecting (WAITING_TYPES) is kept in the state file, and queued by the
 * first call after that.
 *
 * With a reporterConfig it also sends the queue. The hooks give none: they
 * answer the agent within a time limit, and reportEvent() sends within that.
 */
export async function recordLifecycleMilestone(
  velarDir: string,
  type: LifecycleEvent['eventType'],
  context: { tenantId?: string | null; projectName: string },
  options: { reporterConfig?: ReporterConfig | null; fetchImpl?: FetchFn } = {},
): Promise<void> {
  const { firedTypes, waiting = [] } = readState(velarDir)
  const tenantId = context.tenantId
  if (tenantId && waiting.length > 0) {
    writeState(velarDir, { firedTypes })
    for (const w of waiting) appendToLifecycleQueue(velarDir, { ...buildLifecycleEvent(w.eventType, { tenantId, projectName: context.projectName }), occurredAt: w.occurredAt })
  }
  if (FIRST_ONLY_TYPES.has(type)) {
    if (firedTypes.includes(type)) return
    writeState(velarDir, { firedTypes: [...firedTypes, type], waiting: tenantId ? [] : waiting })
  }

  if (!tenantId) {
    if (WAITING_TYPES.has(type) && !waiting.some((w) => w.eventType === type)) writeState(velarDir, { firedTypes, waiting: [...waiting, { eventType: type, occurredAt: new Date().toISOString() }] })
    return
  }

  appendToLifecycleQueue(velarDir, buildLifecycleEvent(type, { tenantId, projectName: context.projectName }))
  if (options.reporterConfig) {
    await flushLifecycleQueue(velarDir, options.reporterConfig, options.fetchImpl ?? fetch)
  }
}
