import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { NormalizedOperation } from '@usevelar/shared'
import { classifyCodexPayload } from '../../cli/src/adapters/codex-classify'
import { classifyPayload } from '../../cli/src/classify'
import { logFolder, readSessionLogs } from '../../cli/src/session-log'
import { evaluate } from '../src/index'
import { failedReaders } from '../src/unread'

/**
 * Every call that the agents on this machine have made, judged again
 * (2026-12-29): no reader may fail on one of them. Skipped where there are no
 * records. Nothing is run or written, and a failure says how many calls and
 * which reader, never what stands in a call.
 */
const HAS_RECORDS = (['claude-code', 'codex'] as const).some((agent) => existsSync(logFolder(agent)))

describe.skipIf(!HAS_RECORDS)('the records of this machine', () => {
  it('no call makes a reader fail', () => {
    const seen = new Set<string>()
    const failed: Record<string, number> = {}
    const note = (what: string) => void (failed[what] = (failed[what] ?? 0) + 1)
    const judge = (op: NormalizedOperation): void => {
      const key = JSON.stringify([op.operationType, op.command, op.path, op.cwd, op.shellDialect, op.operationType === 'mcp_tool_call' ? op : null])
      if (seen.has(key)) return
      seen.add(key)
      const before = failedReaders().length
      try {
        evaluate(op)
      } catch (e) {
        note((e as Error).name)
      }
      for (const reader of failedReaders().slice(before)) note(reader)
    }
    readSessionLogs({
      onCall: (call) => {
        if (call.agent !== 'codex') return judge(classifyPayload(call.payload).operation)
        const c = classifyCodexPayload(call.payload)
        for (const op of [...(c.patchOperations.length > 0 ? c.patchOperations : [c.operation]), ...(c.alsoJudged ?? [])]) judge(op)
      },
      onResult: () => {},
    })
    expect(failed).toEqual({})
  }, 300_000)
})
