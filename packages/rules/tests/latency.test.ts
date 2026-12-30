import { describe, it, expect } from 'vitest'
import { evaluate } from '../src/index'
import type { NormalizedOperation } from '@usevelar/shared'

/**
 * How much work a judgement is (2026-12-26).
 *
 * Until 0.5.1 this was a time: 1000 judgements in 15ms. That measures the
 * machine as much as the rules. A slow CI runner took 16.8ms and failed, with
 * the same commit passing on another one; and here, next to 12 busy processes,
 * the same code went from 5.7 to 13.9ms.
 *
 * Now it is a ratio: the time of the judgements divided by the time of a fixed
 * piece of work (REFERENCE), which does what the rules do all day — regular
 * expressions, cutting text into words, small maps — and never changes. The two
 * take turns, in slices of about a millisecond, so both meet the same machine.
 * A slow or busy machine makes both slower and leaves the ratio where it was;
 * slower rules raise it on every machine.
 *
 * Of each, the fastest slice counts: other programs only ever add time. If a
 * measurement misses its budget it is repeated (3 tries in all). Slower rules
 * miss it every time.
 *
 * Measured on 2026-12-26 (WSL2, 12 cores, Node.js 24.24.0), simple / everyday /
 * with a rule:
 *   alone                              1.05-1.11 / 2.08-2.27 / 1.46-1.56
 *   next to 14 busy processes          1.04-1.07 / 1.94-2.19
 *   on one core shared with 2 others   1.06-1.12 / 2.15-2.22
 *   next to a build that fills the     1.18-1.33 / 2.49-3.06 / 1.78-2.61
 *   memory, all times 1.7 times as long
 * The ratio is not free of the machine, but it moves far less than the time.
 * The budgets were about 2.1 times the ratio alone. The 15ms were 2.3 times the
 * usual time, so this was no wider. CI prints its own numbers in the log.
 *
 * Do not change REFERENCE to make this pass: the budgets are only right for it.
 *
 * Raised once, for 0.8.0 (2026-12-29): everyday 4.4 -> 6.0, with a rule
 * 3.2 -> 4.2. Simple stays at 2.2. The rules of 0.8.0 look at more (what would be
 * lost, publishing with other tools, production, databases, velar.yaml). Each
 * branch alone passed, all of them together did not. Measured
 * that day on the same machine, 0.7.2 and the joined branch in turns, five runs
 * of this file each, every try, with other programs running (load 3 to 6):
 *   0.7.2                              1.38-1.52 / 3.74-3.93 / 2.49-2.71
 *   0.8.0, before its release          1.73-1.90 / 4.13-5.27 / 2.95-3.42
 *   the same, four times as slow       6.86-7.71 / 12.39-13.63 / 8.53-9.00
 * One judgement of an everyday operation went from 0.008-0.009 to 0.010 ms.
 *
 * Do not raise them again: make the rules faster. What a person waits for is the
 * whole hook, and that has a limit of its own next to 0.7.2:
 * packages/cli/tests/heavy/hook-time.test.ts.
 */
const SLICE = 200
const SLICES = 100
const TRIES = 3

const TEXTS = Array.from({ length: SLICE }, (_, i) => `docker compose up -d && cat src/file${i}.ts | grep TODO${i} > out/${i}.txt; echo "done ${i}"`)
const SEARCHES = Array.from({ length: 40 }, (_, i) => new RegExp(`\\b(?:word${i}|name${i}\\s+-[a-z]*f)\\b[^|;&\\n]*\\s(?:--all|/x${i})`, 'i'))
let kept = 0
function REFERENCE(): void {
  for (const t of TEXTS) {
    for (const re of SEARCHES) if (re.test(t)) kept++
    const seen = new Map<string, number>()
    for (const w of t.split(/\s+/)) seen.set(w, (seen.get(w) ?? 0) + w.replace(/[^\w.]/g, '').length)
    kept += seen.size
  }
}

function time(work: () => void): number {
  const start = performance.now()
  work()
  return performance.now() - start
}

interface Measured {
  /** Fastest slice of judgements / fastest slice of the fixed work. */
  ratio: number
  detail: string
}

/** `repeat`: every operation is judged so many times, as if the rules were that much slower. */
function measure(ops: NormalizedOperation[], repeat = 1): Measured {
  const judgements = () => {
    for (const op of ops) for (let n = 0; n < repeat; n++) evaluate(op)
  }
  // Untimed: the first runs compile the code and the regular expressions.
  for (let k = 0; k < 10; k++) {
    REFERENCE()
    judgements()
  }
  let rules = Infinity
  let fixed = Infinity
  for (let k = 0; k < SLICES; k++) {
    fixed = Math.min(fixed, time(REFERENCE))
    rules = Math.min(rules, time(judgements))
  }
  return { ratio: rules / fixed, detail: `${(rules / fixed).toFixed(2)} (${rules.toFixed(2)}ms / ${fixed.toFixed(2)}ms)` }
}

/** The first try within the budget, or the last one; with every try, for the failure message. */
function measureWithRetries(ops: NormalizedOperation[], budget: number): Measured {
  const seen: string[] = []
  let last: Measured = { ratio: Infinity, detail: '' }
  for (let t = 0; t < TRIES; t++) {
    last = measure(ops)
    seen.push(last.detail)
    if (last.ratio < budget) break
  }
  return { ratio: last.ratio, detail: `judgements / fixed work, per try: ${seen.join(' | ')}` }
}

const ECHO_OPS: NormalizedOperation[] = Array.from({ length: SLICE }, (_, i) => ({ operationType: 'bash', command: `echo hello-${i}` }))
const MIXED_OPS: NormalizedOperation[] = Array.from({ length: SLICE }, (_, i) => [
  { operationType: 'bash', command: `git status && npm test -- --grep t${i}` },
  { operationType: 'bash', command: `cat src/file${i}.ts | grep TODO | head -5` },
  { operationType: 'file_read', path: `src/a${i}.ts` },
  { operationType: 'file_write', path: `src/b${i}.ts` },
  { operationType: 'bash', command: `docker compose up -d && kubectl get pods -n ns${i}` },
][i % 5] as NormalizedOperation)

/** From rules-phase3.test.ts, where 1000 of them had to take less than 50ms: operations that meet a rule. */
const RULE_OPS: NormalizedOperation[] = Array.from({ length: SLICE }, (_, i) => [
  { operationType: 'file_read', path: `/repo/src/file-${i}.ts` },
  { operationType: 'bash', command: 'git status' },
  { operationType: 'bash', command: 'terraform apply -auto-approve' },
  { operationType: 'file_write', path: '/repo/.env.production' },
  { operationType: 'bash', command: 'curl https://api.github.com' },
][i % 5] as NormalizedOperation)

const ECHO_BUDGET = 2.2
const MIXED_BUDGET = 6.0
const RULE_BUDGET = 4.2
const show = (what: string, detail: string) => {
  if (process.env.CI || process.env.VELAR_SHOW_SPEED) console.log(`speed, ${what}: ${detail}`)
}

describe('evaluate — how much work a local judgement is', () => {
  it('simple commands stay within the budget', () => {
    const { ratio, detail } = measureWithRetries(ECHO_OPS, ECHO_BUDGET)
    show('simple', detail)
    expect(ratio, detail).toBeLessThan(ECHO_BUDGET)
  })
  it('everyday operations (pipes, &&, reads, writes) stay within the budget', () => {
    const { ratio, detail } = measureWithRetries(MIXED_OPS, MIXED_BUDGET)
    show('everyday', detail)
    expect(ratio, detail).toBeLessThan(MIXED_BUDGET)
  })
  it('operations that meet a rule stay within the budget', () => {
    const { ratio, detail } = measureWithRetries(RULE_OPS, RULE_BUDGET)
    show('with a rule', detail)
    expect(ratio, detail).toBeLessThan(RULE_BUDGET)
  })
  it('a real slowdown fails: rules four times as slow miss every budget', () => {
    for (const [ops, budget] of [[ECHO_OPS, ECHO_BUDGET], [MIXED_OPS, MIXED_BUDGET], [RULE_OPS, RULE_BUDGET]] as const) {
      const { ratio, detail } = measure(ops, 4)
      show('four times as slow', detail)
      expect(ratio, detail).toBeGreaterThan(budget)
    }
    expect(kept).toBeGreaterThan(0)
  })
})
