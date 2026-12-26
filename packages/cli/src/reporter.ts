import type { ActionEnvelope } from '@usevelar/shared'
import { withKeyedActor } from './actor-key'
import { flushLifecycleQueue } from './lifecycle'
import { appendToQueue, readQueue, removeFromQueue } from './queue'

export interface ReporterConfig {
  apiBaseUrl: string
  token: string
  /** The organization the token is for. Records of another one are not sent with it. */
  orgId?: string
}

export type FetchFn = typeof fetch

const SEND_TIMEOUT_MS = 1500

/**
 * How long one hook call may spend emptying the report queue. A host stops a
 * hook that runs past its own limit (Codex: 15s in the entry Velar writes)
 * and may then run the operation, so a long queue on a slow connection must
 * not use that time up. What is left stays queued for the next call.
 */
export const REPORT_BUDGET_MS = 3000

/** One bounded-timeout attempt to send a single event. Never throws. */
export async function sendEvent(config: ReporterConfig, event: ActionEnvelope, fetchImpl: FetchFn = fetch): Promise<boolean> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), SEND_TIMEOUT_MS)
  try {
    const res = await fetchImpl(`${config.apiBaseUrl}/api/v1/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.token}` },
      body: JSON.stringify(withKeyedActor(event)),
      signal: controller.signal,
    })
    return res.ok
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Reports one event: durably queues it first (a synchronous, fast local
 * write — never lost even if the process is killed a moment later), then
 * makes one best-effort, bounded-timeout attempt to flush the whole queue.
 *
 * This function never throws and never affects the already-finalized local
 * allow/block decision — call it AFTER that decision and its exit code are
 * settled. If there's no config (no `velar login` yet), the event simply
 * stays queued locally.
 */
export async function reportEvent(
  velarDir: string,
  config: ReporterConfig | null,
  event: ActionEnvelope,
  fetchImpl: FetchFn = fetch,
  warn: (msg: string) => void = () => {},
  /** Absolute ms-since-epoch deadline for the flush loop — hosts with a hard hook timeout (Cursor) pass one so reporting can never push the hook past it. */
  deadlineMs?: number,
): Promise<void> {
  appendToQueue(velarDir, event, warn)
  if (!config) return
  const { sent, stopped } = await flushQueue(velarDir, config, fetchImpl, deadlineMs)
  // Not when the API just failed to answer.
  if (sent > 0 || !stopped) await flushLifecycleQueue(velarDir, config, fetchImpl, deadlineMs)
}

/**
 * Sends queued events oldest-first, stopping at the first failure so a
 * downed API doesn't get hammered — the rest just stay queued for next time.
 *
 * Events of another organization (`velar login` changed it) are passed over:
 * the server never takes them with this token, and they used to hold up every
 * event after them (2026-12-25). They stay queued and go out after a login to
 * that organization; the size limit of the queue drops the oldest first.
 */
export async function flushQueue(
  velarDir: string,
  config: ReporterConfig,
  fetchImpl: FetchFn = fetch,
  deadlineMs?: number,
): Promise<{ sent: number; remaining: number; stopped: boolean }> {
  let sent = 0
  let stopped = false
  for (const item of readQueue(velarDir)) {
    if (config.orgId !== undefined && item.tenantId !== config.orgId) continue
    stopped = (deadlineMs !== undefined && Date.now() >= deadlineMs) || !(await sendEvent(config, item, fetchImpl))
    if (stopped) break
    removeFromQueue(velarDir, item.actionId)
    sent += 1
  }
  return { sent, remaining: readQueue(velarDir).length, stopped }
}
