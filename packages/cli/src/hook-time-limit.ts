import { Worker } from 'node:worker_threads'

/**
 * A hook that gates an operation answers in time, or the operation is blocked
 * (0.7.0).
 *
 * What an agent does when its own limit is reached is not Velar's to choose:
 * Copilot CLI runs the operation ("Timeouts are fail-open for every event",
 * https://docs.github.com/en/copilot/reference/hooks-configuration, read
 * 2026-12-27, and measured), after 30 seconds unless the entry says more. So
 * Velar stops itself long before that, in two steps:
 *
 *   1. ANSWER_WITHIN_MS: a timer in the process says "blocked", in the
 *      agent's own form. It covers everything that waits: input that never
 *      ends, a network that does not answer.
 *   2. END_AFTER_MS: judging that does not come back (an endless loop, a read
 *      of a file that never ends) holds the only thread of JavaScript, and no
 *      timer runs. A second thread then ends the process. The guard in the
 *      hook's command (hook-launch.ts) turns every end but 0 and 2 into a deny.
 *
 * Not covered: Velar's process does not start at all, because the computer is
 * asleep, frozen or too busy (docs/adapters/copilot.md).
 *
 * Both count from the start of the process. A hook takes about 0.15 seconds.
 */
export const ANSWER_WITHIN_MS = 8_000
export const END_AFTER_MS = 10_000

const seconds = (ms: number) => Math.round(ms / 1000)

/** Plain JavaScript in a string: a file of its own would have to be found from the vendored copy, and read. */
const WATCHER = `
const { workerData: d } = require('node:worker_threads')
setTimeout(() => {
  try { require('node:fs').writeSync(2, d.note) } catch {}
  process.kill(process.pid, 'SIGKILL')
}, d.ms)`

export interface TimeLimits {
  answerWithinMs?: number
  endAfterMs?: number
}

/** Starts both. `timeUp` has to end the process with a deny. Neither keeps the process alive. */
export function startTimeLimit(timeUp: (why: string) => void, limits: TimeLimits = {}): void {
  const answer = limits.answerWithinMs ?? ANSWER_WITHIN_MS
  const end = limits.endAfterMs ?? END_AFTER_MS
  const left = (ms: number) => Math.max(1, ms - process.uptime() * 1000)
  setTimeout(() => timeUp(`did not finish within ${seconds(answer)} seconds`), left(answer)).unref()
  try {
    const note = `⚠ Velar hook gave no answer within ${seconds(end)} seconds — blocking by default.\n`
    const watcher = new Worker(WATCHER, { eval: true, workerData: { ms: left(end), note } })
    // Without a thread the timer above is still there.
    watcher.on('error', () => {})
    watcher.unref()
  } catch {
    // The same.
  }
}
