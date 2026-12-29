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
 *      agent's own form. It covers everything that waits, like input that
 *      never ends.
 *   2. END_AFTER_MS: judging that does not come back (an endless loop, a read
 *      of a file that never ends) holds the only thread of JavaScript, and no
 *      timer runs. A second thread then ends the process. The guard in the
 *      hook's command (hook-launch.ts) turns every end but 0 and 2 into a deny.
 *
 * The second step also ends a hook that has decided and is still there, and the
 * guard cannot tell the difference. So nothing in a hook may go on after the
 * decision: it uses no network (report-sender.ts, 0.7.1).
 *
 * Not covered: Velar's process does not start at all, because the computer is
 * asleep, frozen or too busy (docs/adapters/copilot.md).
 *
 * Both count from the start of the process. A hook takes about 0.15 seconds.
 */
export const ANSWER_WITHIN_MS = 8_000
export const END_AFTER_MS = 10_000

/** In both languages: it also stands in the line that the shell runs, which is written once. */
export const TIME_UP_MESSAGE =
  'Velar blocked this operation. Not because it is dangerous: the check did not finish in time. Try the same operation again. / ' +
  'Velar がこの操作を止めました。危険だからではなく、判定が間に合いませんでした。同じ操作をもう一度試してください。'

/** Plain JavaScript in a string: a file of its own would have to be found from the vendored copy, and read. The guard in the hook's command says why. */
const WATCHER = `setTimeout(() => process.kill(process.pid, 'SIGKILL'), require('node:worker_threads').workerData)`

export interface TimeLimits {
  answerWithinMs?: number
  endAfterMs?: number
}

/** Starts both. `timeUp` has to end the process, for a hook with a deny. Neither keeps the process alive. */
export function startTimeLimit(timeUp: () => void, limits: TimeLimits = {}): void {
  const left = (ms: number) => Math.max(1, ms - process.uptime() * 1000)
  setTimeout(timeUp, left(limits.answerWithinMs ?? ANSWER_WITHIN_MS)).unref()
  try {
    const watcher = new Worker(WATCHER, { eval: true, workerData: left(limits.endAfterMs ?? END_AFTER_MS) })
    // Without a thread the timer above is still there.
    watcher.on('error', () => {})
    watcher.unref()
  } catch {
    // The same.
  }
}
