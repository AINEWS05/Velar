import fs from 'node:fs'
import type { ActionEnvelope } from '@usevelar/shared'
import { withKeyedActor } from './actor-key'
import { flushLifecycleQueue } from './lifecycle'
import { askEvidenceQueuePath, readQueue, recordRefused, removeFromQueue } from './queue'

export interface ReporterConfig {
  apiBaseUrl: string
  token: string
  /** The organization the token is for. Records of another one are not sent with it. */
  orgId?: string
}

export type FetchFn = typeof fetch

const SEND_TIMEOUT_MS = 1500

/**
 * `refused`: the server answered 400. It read the record and does not take this
 * one, today or tomorrow. Everything else that is no success is `failed`: the
 * login (401, 403), too many requests (429), the server itself (5xx), no
 * connection. The same record may be taken later.
 */
export type SendResult = 'sent' | 'refused' | 'failed'

/** One bounded-timeout attempt to send a single event. Never throws. */
export async function sendEvent(config: ReporterConfig, event: ActionEnvelope, fetchImpl: FetchFn = fetch): Promise<SendResult> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), SEND_TIMEOUT_MS)
  try {
    const res = await fetchImpl(`${config.apiBaseUrl}/api/v1/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.token}` },
      body: JSON.stringify(withKeyedActor(event)),
      signal: controller.signal,
    })
    if (res.ok) return 'sent'
    return res.status === 400 ? 'refused' : 'failed'
  } catch {
    return 'failed'
  } finally {
    clearTimeout(timer)
  }
}

/**
 * One look at the queues of a project, for the sender (send-reports.ts). False
 * when something could not be sent: the server did not answer or did not take
 * it, or the time was up.
 */
export async function flushReports(velarDir: string, config: ReporterConfig, fetchImpl: FetchFn, deadlineMs: number): Promise<boolean> {
  const { sent, refused, stopped } = await flushQueue(velarDir, config, fetchImpl, deadlineMs)
  // Not when the API just failed to answer.
  if (stopped && sent + refused === 0) return false
  await flushLifecycleQueue(velarDir, config, fetchImpl, deadlineMs)
  // Needs zod, and is hardly ever there.
  if (Date.now() < deadlineMs && fs.existsSync(askEvidenceQueuePath(velarDir))) await (await import('./ask-evidence')).flushAskEvidence(velarDir, config, fetchImpl)
  return !stopped
}

/**
 * Sends queued events oldest-first, stopping at the first failure so a
 * downed API doesn't get hammered — the rest just stay queued for next time.
 *
 * Events of another organization (`velar login` changed it) are passed over:
 * the server never takes them with this token, and they used to hold up every
 * event after them (2026-12-25). They stay queued and go out after a login to
 * that organization; the size limit of the queue drops the oldest first.
 *
 * A record that the server refuses (400) is taken out of the queue and counted
 * for `velar doctor`. It used to stay in front, and nothing after it was ever
 * sent (2026-12-27). The local log still has it.
 */
export async function flushQueue(
  velarDir: string,
  config: ReporterConfig,
  fetchImpl: FetchFn = fetch,
  deadlineMs?: number,
): Promise<{ sent: number; refused: number; remaining: number; stopped: boolean }> {
  let sent = 0
  let refused = 0
  let stopped = false
  for (const item of readQueue(velarDir)) {
    if (config.orgId !== undefined && item.tenantId !== config.orgId) continue
    const result = deadlineMs !== undefined && Date.now() >= deadlineMs ? 'failed' : await sendEvent(config, item, fetchImpl)
    if (result === 'failed') {
      stopped = true
      break
    }
    if (result === 'refused') {
      recordRefused(velarDir, item.actionId)
      refused += 1
    } else sent += 1
    removeFromQueue(velarDir, item.actionId)
  }
  return { sent, refused, remaining: readQueue(velarDir).length, stopped }
}
