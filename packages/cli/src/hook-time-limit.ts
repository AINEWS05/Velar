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
 *      never ends. A computer can be so busy that this time is over when the
 *      hook has only just started. So the timer waits LAST_LOOK_MS more, in which
 *      what the agent has sent is read, and often judged too (0.8.0).
 *   2. END_AFTER_MS: judging that does not come back (an endless loop, a read
 *      of a file that never ends) holds the only thread of JavaScript, and no
 *      timer runs. A second thread then ends the process. The guard in the
 *      hook's command (hook-launch.ts) turns every end but 0 and 2 into a deny.
 *      Before that it writes one line, for the count at the end of a reply
 *      (0.8.0). It does not wait for the disk, which may be what hangs.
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
export const LAST_LOOK_MS = 200
export const END_AFTER_MS = 10_000

/** In both languages: it also stands in the line that the shell runs, which is written once. */
export const TIME_UP_MESSAGE =
  'Velar blocked this operation. Not because it is dangerous: the check did not finish in time. Try the same operation again. / ' +
  'Velar がこの操作を止めました。危険だからではなく、判定が間に合いませんでした。同じ操作をもう一度試してください。'

/** Plain JavaScript in a string: a file of its own would have to be found from the vendored copy, and read. The guard in the hook's command says why. */
const WATCHER = `
const { parentPort, workerData } = require('node:worker_threads')
let last
parentPort.on('message', (m) => { last = m })
const end = () => process.kill(process.pid, 'SIGKILL')
setTimeout(() => {
  if (!last) return end()
  setTimeout(end, 200)
  require('node:fs').appendFile(last.file, JSON.stringify({ t: Date.now(), ...last.line }) + '\\n', end)
}, workerData)`
let watcher: Worker | null = null

/** The line that the second thread adds to this file if it has to end the process. */
export function noteIfEnded(file: string, line: Record<string, unknown>): void {
  watcher?.postMessage({ file, line })
}

export interface TimeLimits {
  answerWithinMs?: number
  endAfterMs?: number
}

/** Starts both. `timeUp` has to end the process, for a hook with a deny. Neither keeps the process alive. */
export function startTimeLimit(timeUp: () => void, limits: TimeLimits = {}): void {
  const left = (ms: number) => Math.max(1, ms - process.uptime() * 1000)
  setTimeout(() => setTimeout(timeUp, LAST_LOOK_MS).unref(), left(limits.answerWithinMs ?? ANSWER_WITHIN_MS)).unref()
  try {
    watcher = new Worker(WATCHER, { eval: true, workerData: left(limits.endAfterMs ?? END_AFTER_MS) })
    // Without a thread the timer above is still there.
    watcher.on('error', () => {})
    watcher.unref()
  } catch {
    // The same.
  }
}
