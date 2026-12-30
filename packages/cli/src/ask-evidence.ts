import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { ASK_EVIDENCE_VERSION, askEvidenceSchema, type AskEvidence, type AskOutcome } from '@usevelar/shared'
import { whileLocked } from './file-lock'
import type { FetchFn, ReporterConfig } from './reporter'
import { keyedDigest } from './param-digest'
import { askEvidenceQueuePath as queuePath } from './queue'

/**
 * Evidence for "Velar asked the human" (Claude Code `permissionDecision:
 * "ask"`) — see packages/shared/src/ask-evidence.ts for the wire contract.
 * Only asks of versions before 2026-12-25 are left to resolve: the hook no
 * longer asks.
 *
 * Flow:
 *   PreToolUse (ask)        → recordPendingAsk()  .velar/pending-asks.json
 *   PostToolUse             → resolve as 'executed'
 *   PostToolUseFailure      → resolve as 'failed'
 *   no Post within 30 min   → 'not_observed' (swept lazily on the next hook)
 *
 * Every resolved ask is appended to .velar/ask-evidence.jsonl (local, kept)
 * and queued in .velar/queue/ask-evidence.jsonl for the dashboard. Neither
 * file, nor anything sent, contains the command: only the rule id, a keyed
 * digest of the command, times and the outcome.
 *
 * Matching Post to Pre: by `tool_use_id` when both carry one, else by the
 * digest of the command (the hooks doc lists tool_use_id on both events but
 * does not state they are equal for the same call — unverified, so the
 * digest is the fallback).
 */
export const ASK_PENDING_TTL_MS = 30 * 60 * 1000
const PENDING_MAX = 200
const EVIDENCE_QUEUE_MAX = 1000
/** As in reporter.ts: only the sender does this. */
const SEND_TIMEOUT_MS = 10_000

interface PendingAsk {
  key: string
  toolUseId: string | null
  ruleId: string
  actionType: AskEvidence['actionType']
  paramDigest: string
  askedAt: string
}

const pendingPath = (velarDir: string) => path.join(velarDir, 'pending-asks.json')
const localLogPath = (velarDir: string) => path.join(velarDir, 'ask-evidence.jsonl')
/** HMAC-SHA256(project key, trimmed command) — see param-digest.ts. Same value as the event's canonicalizedParameterDigest. */
export function commandDigest(velarDir: string, command: string): string {
  return keyedDigest(velarDir, command)
}

function readPending(velarDir: string): PendingAsk[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(pendingPath(velarDir), 'utf8'))
    return Array.isArray(parsed) ? parsed.filter((p) => p && typeof p.key === 'string' && typeof p.paramDigest === 'string') : []
  } catch {
    return []
  }
}

function writePending(velarDir: string, items: PendingAsk[]): void {
  fs.mkdirSync(velarDir, { recursive: true })
  const tmp = pendingPath(velarDir) + '.' + process.pid + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(items.slice(-PENDING_MAX)), 'utf8')
  fs.renameSync(tmp, pendingPath(velarDir))
}

export function hasPendingAsks(velarDir: string): boolean {
  return fs.existsSync(pendingPath(velarDir))
}

export function recordPendingAsk(
  velarDir: string,
  p: { toolUseId: string | null; ruleId: string; actionType: AskEvidence['actionType']; command: string; now?: number },
): void {
  const paramDigest = commandDigest(velarDir, p.command)
  const askedAt = new Date(p.now ?? Date.now()).toISOString()
  const key = p.toolUseId ?? `${paramDigest}@${askedAt}`
  writePending(velarDir, [...readPending(velarDir).filter((x) => x.key !== key), { key, toolUseId: p.toolUseId, ruleId: p.ruleId, actionType: p.actionType, paramDigest, askedAt }])
}

export interface ResolvedAsk {
  ruleId: string
  actionType: AskEvidence['actionType']
  paramDigest: string
  askedAt: string
  outcome: AskOutcome
  observedAt: string
}

/**
 * Resolves the pending ask a Post event belongs to (by tool_use_id, else
 * the oldest pending ask with the same command digest), and sweeps asks
 * older than the TTL as 'not_observed'. Returns everything resolved.
 */
export function resolveAsks(
  velarDir: string,
  post: { toolUseId: string | null; command: string | null; outcome: Exclude<AskOutcome, 'not_observed'> } | null,
  now: number = Date.now(),
): ResolvedAsk[] {
  let pending = readPending(velarDir)
  if (pending.length === 0) return []
  const observedAt = new Date(now).toISOString()
  const out: ResolvedAsk[] = []
  if (post) {
    let idx = post.toolUseId ? pending.findIndex((p) => p.toolUseId === post.toolUseId) : -1
    if (idx === -1 && post.command) {
      const d = commandDigest(velarDir, post.command)
      idx = pending.findIndex((p) => p.paramDigest === d)
    }
    if (idx !== -1) {
      const hit = pending[idx]
      pending = pending.filter((_, i) => i !== idx)
      out.push({ ruleId: hit.ruleId, actionType: hit.actionType, paramDigest: hit.paramDigest, askedAt: hit.askedAt, outcome: post.outcome, observedAt })
    }
  }
  const stale = pending.filter((p) => now - Date.parse(p.askedAt) > ASK_PENDING_TTL_MS || Number.isNaN(Date.parse(p.askedAt)))
  for (const s of stale) {
    out.push({ ruleId: s.ruleId, actionType: s.actionType, paramDigest: s.paramDigest, askedAt: s.askedAt, outcome: 'not_observed', observedAt })
  }
  if (out.length > 0) {
    const remaining = pending.filter((p) => !stale.includes(p))
    if (remaining.length === 0) fs.rmSync(pendingPath(velarDir), { force: true })
    else writePending(velarDir, remaining)
  }
  return out
}

/** Builds the wire record. Throws only if the result would violate the strict schema (a bug). */
export function buildAskEvidence(
  r: ResolvedAsk,
  meta: { tenantId: string; projectPseudonym: string; policyVersion: string; cliVersion: string },
): AskEvidence {
  return askEvidenceSchema.parse({
    schemaVersion: ASK_EVIDENCE_VERSION,
    evidenceId: crypto.randomUUID(),
    tenantId: meta.tenantId,
    projectPseudonym: meta.projectPseudonym,
    agentName: 'claude-code',
    actionType: r.actionType,
    ruleId: r.ruleId,
    paramDigest: r.paramDigest,
    askedAt: r.askedAt,
    outcome: r.outcome,
    observedAt: r.observedAt,
    policyVersion: meta.policyVersion,
    cliVersion: meta.cliVersion,
  })
}

/** Local, kept record (no tenant needed — written even without `velar login`). */
export function appendLocalAskEvidence(velarDir: string, r: ResolvedAsk): void {
  fs.mkdirSync(velarDir, { recursive: true })
  const line = { decision: 'asked', ruleId: r.ruleId, actionType: r.actionType, paramDigest: r.paramDigest, askedAt: r.askedAt, outcome: r.outcome, observedAt: r.observedAt }
  fs.appendFileSync(localLogPath(velarDir), JSON.stringify(line) + '\n', 'utf8')
}

function readEvidenceQueue(velarDir: string): AskEvidence[] {
  try {
    return fs
      .readFileSync(queuePath(velarDir), 'utf8')
      .split('\n')
      .filter((l) => l.trim() !== '')
      .map((l) => {
        try {
          const parsed = askEvidenceSchema.safeParse(JSON.parse(l))
          return parsed.success ? parsed.data : null
        } catch {
          return null
        }
      })
      .filter((e): e is AskEvidence => e !== null)
  } catch {
    return []
  }
}

function writeEvidenceQueue(velarDir: string, items: AskEvidence[]): void {
  fs.mkdirSync(path.dirname(queuePath(velarDir)), { recursive: true })
  const kept = items.slice(-EVIDENCE_QUEUE_MAX)
  fs.writeFileSync(queuePath(velarDir), kept.length ? kept.map((i) => JSON.stringify(i)).join('\n') + '\n' : '', 'utf8')
}

export function enqueueAskEvidence(velarDir: string, e: AskEvidence): void {
  whileLocked(queuePath(velarDir), () => writeEvidenceQueue(velarDir, [...readEvidenceQueue(velarDir), e]))
}

/**
 * Sends queued evidence oldest-first. 2xx → sent. 4xx (e.g. a server that
 * does not have this endpoint yet → 404, or rejects the shape → 400) →
 * dropped from the queue; the local ask-evidence.jsonl keeps it. 5xx /
 * network → kept for next time, stop. What belongs to another organization
 * than the login is passed over and kept. Independent of the regular event
 * queue: it can never block it.
 */
export async function flushAskEvidence(
  velarDir: string,
  config: ReporterConfig,
  fetchImpl: FetchFn = fetch,
  deadlineMs = Infinity,
  goOn: () => boolean = () => true,
): Promise<{ sent: number; dropped: number; remaining: number }> {
  const queue = readEvidenceQueue(velarDir)
  let sent = 0
  let dropped = 0
  const done = new Set<string>()
  for (const item of queue) {
    if (config.orgId !== undefined && item.tenantId !== config.orgId) continue
    if (Date.now() >= deadlineMs || !goOn()) break
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), SEND_TIMEOUT_MS)
    let status = 0
    try {
      const res = await fetchImpl(`${config.apiBaseUrl}/api/v1/ask-evidence`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.token}` },
        body: JSON.stringify(item),
        signal: controller.signal,
      })
      status = res.status
    } catch {
      status = 0
    } finally {
      clearTimeout(timer)
    }
    if (status >= 200 && status < 300) sent++
    else if (status >= 400 && status < 500 && status !== 408 && status !== 429) dropped++
    else break
    done.add(item.evidenceId)
  }
  const left = (items: AskEvidence[]) => items.filter((e) => !done.has(e.evidenceId))
  // Read again: a hook may have added one in the meantime.
  if (done.size > 0 && fs.existsSync(queuePath(velarDir))) whileLocked(queuePath(velarDir), () => writeEvidenceQueue(velarDir, left(readEvidenceQueue(velarDir))))
  return { sent, dropped, remaining: left(queue).length }
}
