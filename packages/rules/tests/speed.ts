let runs = 0

/**
 * For the tests that a line made to be slow is judged in time: they look for
 * work that grows with the square of the line, which takes many times the
 * limit on any machine. One run can be held up by whatever else the machine
 * does (2026-12-26: 2.1s instead of 0.2s next to three other test runs), so a
 * run over the limit is repeated, up to three times in all, and the fastest
 * one counts. The limits are the same as before.
 *
 * The analysis of a line is kept by its text, so every run needs another one:
 * put `mark` before the command.
 */
export function fastestMs(limit: number, work: (mark: string) => void): number {
  let best = Infinity
  for (let k = 0; k < 3 && best >= limit; k++) {
    const start = performance.now()
    work(`: ${++runs}; `)
    best = Math.min(best, performance.now() - start)
  }
  return best
}
