import { describe, it, expect } from 'vitest'
import { evaluate } from '../src/index'
import type { NormalizedOperation } from '@usevelar/shared'

/**
 * Latency budget (re-set 2026-12-21, measured on the rules of #22).
 *
 * What we measure: 1000 judgements, after one untimed warm-up pass (JIT,
 * first-use regex compilation). 15 timed passes; the test uses the FASTEST
 * one. Machine noise only ever adds time, so the fastest pass is the closest
 * to the real cost. A real slowdown in the rules makes every pass slower,
 * the fastest one included, so it still fails.
 *
 * Measured (ms per 1000 judgements, fastest / median / slowest of 15 passes):
 *   local WSL2, 12 cores, alone:           4.1-6.3 / 4.6-7.2 / 6.5-10.9
 *   local, whole `pnpm -r test` at once:   5.3-5.5 / 6.0-6.4 / 9.9-13.6
 *   GitHub ubuntu-latest CI (`unit`, 2 runs, both loads):
 *                                          4.1-4.9 / 4.9-8.9 / 21.3-46.2
 * The old check (median of 5 passes < 50ms) failed once in CI at 240ms:
 * the cli tests spawn many node processes in parallel with these, and on
 * a 4-vCPU runner whole passes stall. That was noise, not the rules.
 *
 * 2026-12-25: with 71 rules it had grown to 8.3 locally, and to 15.2-16.5 on
 * a slow CI runner, where the test failed. The rules were made faster (6.3-6.9
 * locally, fastest of 45 passes) and the budget stayed. Next to the other test
 * files the same passes took up to 1.6x as long, so this file runs before
 * them: see vitest.config.ts.
 *
 * Budget: fastest pass < 15ms, the same locally and in CI. If a measurement misses, it is retried (3 tries in all);
 * only three misses in a row fail. A 5x slowdown (about 23ms, measured with
 * 5000 judgements) fails on every try. A 25ms budget would not catch it.
 */
const LATENCY_BUDGET_MS = 15
const LATENCY_TRIES = 3

function fastestMs(ops: NormalizedOperation[]): { fastest: number; passes: number[] } {
  for (const op of ops) evaluate(op)
  const passes: number[] = []
  for (let r = 0; r < 15; r++) {
    const start = performance.now()
    for (const op of ops) evaluate(op)
    passes.push(performance.now() - start)
  }
  passes.sort((a, b) => a - b)
  return { fastest: passes[0], passes }
}

/** The fastest pass of the first try that meets the budget, or of the last try; with every pass, for the failure message. */
function measureWithRetries(ops: NormalizedOperation[], budget = LATENCY_BUDGET_MS, tries = LATENCY_TRIES): { fastest: number; detail: string } {
  const seen: string[] = []
  let last = Infinity
  for (let t = 0; t < tries; t++) {
    const { fastest, passes } = fastestMs(ops)
    last = fastest
    seen.push(passes.map((x) => x.toFixed(1)).join(','))
    if (fastest < budget) break
  }
  return { fastest: last, detail: `passes (ms, sorted) per try: ${seen.join(' | ')}` }
}

const ECHO_OPS: NormalizedOperation[] = Array.from({ length: 1000 }, (_, i) => ({ operationType: 'bash', command: `echo hello-${i}` }))
const MIXED_OPS: NormalizedOperation[] = Array.from({ length: 1000 }, (_, i) => [
  { operationType: 'bash', command: `git status && npm test -- --grep t${i}` },
  { operationType: 'bash', command: `cat src/file${i}.ts | grep TODO | head -5` },
  { operationType: 'file_read', path: `src/a${i}.ts` },
  { operationType: 'file_write', path: `src/b${i}.ts` },
  { operationType: 'bash', command: `docker compose up -d && kubectl get pods -n ns${i}` },
][i % 5] as NormalizedOperation)

describe('evaluate — local judgement latency', () => {
  it(`1000 simple commands: fastest pass under ${LATENCY_BUDGET_MS}ms`, () => {
    const { fastest, detail } = measureWithRetries(ECHO_OPS)
    expect(fastest, detail).toBeLessThan(LATENCY_BUDGET_MS)
  })
  it(`1000 mixed everyday operations (pipes, &&, reads, writes): fastest pass under ${LATENCY_BUDGET_MS}ms`, () => {
    const { fastest, detail } = measureWithRetries(MIXED_OPS)
    expect(fastest, detail).toBeLessThan(LATENCY_BUDGET_MS)
  })
  it('a real slowdown fails: 5x the work (5000 judgements) misses the same budget', () => {
    // Stands in for rules that became 5x slower: same budget, five times the judgements per pass.
    const fiveTimes = [...MIXED_OPS, ...MIXED_OPS, ...MIXED_OPS, ...MIXED_OPS, ...MIXED_OPS]
    const { fastest } = measureWithRetries(fiveTimes, LATENCY_BUDGET_MS, 1)
    expect(fastest).toBeGreaterThan(LATENCY_BUDGET_MS)
  })
})
