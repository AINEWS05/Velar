import fs from 'node:fs'
import type { ActionEnvelope } from '@usevelar/shared'
import { withKeyedActor } from './actor-key'
import { flushLifecycleQueue } from './lifecycle'
import { askEvidenceQueuePath, noteLastSend, readQueue, recordRefused, removeFromQueue, type SendAnswer } from './queue'

export interface ReporterConfig {
  apiBaseUrl: string
  token: string
  /** The organization the token is for. Records of another one are not sent with it. */
  orgId?: string
}

export type FetchFn = typeof fetch

/**
 * How long the sender (send-reports.ts) waits for one answer. Nobody waits for
 * the sender. Up to 0.7.2 it was 1.5 seconds, from the time when the hook did
 * this itself, and the first record without an answer ended the sender. On a
 * computer with an unstable network (WSL: an answer took seconds, or never
 * came, while the server needed 0.3) none of 1000 records arrived (2026-12-30).
 */
export const SEND_TIMEOUT_MS = 10_000
/** So many records on their way at the same time. One without an answer holds up its own place only. */
export const AT_ONCE = 8
/** Between two starts: at most 300 records a minute. The server takes 600 a minute from one organization, and somebody may work in two projects. */
export const PACE_MS = 200
/** So often one record is tried by one sender, and after so many tries in a row without any success the sender gives up. */
export const TRIES = 3

/** 400: the server read the record and does not take this one, today or tomorrow. */
const isDone = (answer: SendAnswer): boolean => answer === 'sent' || answer === 400
/** The login (401, 403), too many requests (429) and the like: the next record gets the same answer. Not after no answer, or a fault of the server (5xx): that can be this one record. */
const isForAll = (answer: SendAnswer): boolean => typeof answer === 'number' && answer < 500

/** One bounded-timeout attempt to send a single event. Never throws. */
export async function sendEvent(config: ReporterConfig, event: ActionEnvelope, fetchImpl: FetchFn = fetch): Promise<SendAnswer> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), SEND_TIMEOUT_MS)
  let answer: SendAnswer = 'no-connection'
  try {
    const res = await fetchImpl(`${config.apiBaseUrl}/api/v1/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.token}` },
      body: JSON.stringify(withKeyedActor(event)),
      signal: controller.signal,
    })
    answer = res.ok ? 'sent' : res.status
    // To its end, or the next record needs a connection of its own.
    await res.arrayBuffer()
  } catch {
    if (answer === 'no-connection' && controller.signal.aborted) answer = 'timeout'
  } finally {
    clearTimeout(timer)
  }
  return answer
}

/** `time`: the deadline came before the end of the queue, and until then the server took everything. */
export type Flushed = 'done' | 'failed' | 'time'

/**
 * One look at the queues of a project, for the sender (send-reports.ts).
 * Nothing new is sent after `deadlineMs`, or when `goOn` says no.
 */
export async function flushReports(velarDir: string, config: ReporterConfig, fetchImpl: FetchFn, deadlineMs: number, goOn: () => boolean = () => true): Promise<Flushed> {
  const { sent, refused, stopped, timeUp } = await flushQueue(velarDir, config, fetchImpl, deadlineMs, goOn)
  // Not when the API just failed to answer.
  if (stopped && sent + refused === 0) return timeUp ? 'time' : 'failed'
  await flushLifecycleQueue(velarDir, config, fetchImpl, deadlineMs, goOn)
  // Needs zod, and is hardly ever there.
  if (Date.now() < deadlineMs && fs.existsSync(askEvidenceQueuePath(velarDir))) await (await import('./ask-evidence')).flushAskEvidence(velarDir, config, fetchImpl, deadlineMs, goOn)
  return !stopped ? 'done' : timeUp ? 'time' : 'failed'
}

/**
 * Sends queued events oldest-first: the first one alone until the server has
 * taken one, then AT_ONCE at a time.
 *
 * No answer in time, no connection, or a fault of the server (5xx): the record
 * stays, the next one is sent, and this one is tried again after the others.
 * What gave up its connection gets a new one. Three such tries in a row end it,
 * so a downed API doesn't get hammered — the rest stays queued for next time.
 * "In a row" is one after the other, with nothing taken in between: the eight
 * that hang at the same moment count once.
 *
 * What was sent and is still in the queue goes out again. The server knows it
 * by its id and does not count it twice.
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
  deadlineMs = Infinity,
  goOn: () => boolean = () => true,
): Promise<{ sent: number; refused: number; remaining: number; stopped: boolean; timeUp?: true }> {
  const work = [...new Map(readQueue(velarDir).map((e) => [e.actionId, e])).values()].filter((e) => config.orgId === undefined || e.tenantId === config.orgId)
  const tries = new Map<string, number>()
  const places: Array<Promise<void>> = []
  let end: 'given up' | 'time' | null = null
  let sent = 0
  let refused = 0
  let left = 0
  let nextStart = 0
  let inARow = 0
  /** When the last record was taken, or the last try of the row ended. */
  let since = 0

  // The queue is written about once a second, not for each record.
  let done: string[] = []
  let writtenAt = Date.now()
  const takeOut = () => {
    if (done.length > 0) removeFromQueue(velarDir, ...done)
    done = []
    writtenAt = Date.now()
  }

  const place = async (): Promise<void> => {
    for (let item = work.shift(); item !== undefined; item = work.shift()) {
      nextStart = Math.max(Date.now(), nextStart + PACE_MS)
      if (nextStart > Date.now()) await new Promise((resolve) => setTimeout(resolve, nextStart - Date.now()))
      if (end === null && Date.now() >= deadlineMs) end = 'time'
      if (end === null && !goOn()) end = 'given up'
      if (end !== null) return
      const begun = Date.now()
      const answer = await sendEvent(config, item, fetchImpl)
      noteLastSend(velarDir, answer)
      if (isDone(answer)) {
        if (answer === 'sent') sent += 1
        else {
          recordRefused(velarDir, item.actionId)
          refused += 1
        }
        done.push(item.actionId)
        inARow = 0
        since = Date.now()
        while (places.length < AT_ONCE) places.push(place())
      } else if (isForAll(answer)) {
        end = 'given up'
      } else {
        if (begun >= since) {
          inARow += 1
          since = Date.now()
        }
        const n = (tries.get(item.actionId) ?? 0) + 1
        tries.set(item.actionId, n)
        if (inARow >= TRIES) end = 'given up'
        else if (n < TRIES) work.push(item)
        else left += 1
      }
      if (Date.now() - writtenAt >= 1_000) takeOut()
    }
  }
  places.push(place())
  // The others are added while the first one runs.
  for (let i = 0; i < places.length; i++) await places[i]
  takeOut()
  return { sent, refused, remaining: readQueue(velarDir).length, stopped: end !== null || left > 0, ...(end === 'time' ? { timeUp: true } : {}) }
}
