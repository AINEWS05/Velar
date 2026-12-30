import { evaluate, RULES } from '@usevelar/rules'
import type { NormalizedOperation, RiskLevel, RuleMatch } from '@usevelar/shared'
import { classifyCodexPayload } from './adapters/codex-classify'
import { checkToolPayload, HOOK_INPUT_UNREADABLE_RULE_ID } from './hook-input'
import { readOperations } from './hook-payload'
import type { LoggedCall } from './session-log'

/** A logged call as the hook of its agent would judge it today. Nothing is run and nothing is written. */
export interface Judged {
  operation: NormalizedOperation
  ruleId: string
  riskLevel: RiskLevel
  /** The rule that an exception in velar.yaml took out. */
  exception?: string
}

const RANK: Record<RiskLevel, number> = { allow: 0, warn: 1, critical: 2 }

const judge = (operation: NormalizedOperation): Judged => ({ operation, ...evaluate(operation) })
const stricter = (a: Judged, b: Judged): Judged => (RANK[b.riskLevel] > RANK[a.riskLevel] ? b : a)

/** The verdict of an input that names several operations. `operations` holds at least one. `by`: with the velar.yaml of the project (policy.ts). */
export const strictest = (operations: NormalizedOperation[], by: (op: NormalizedOperation) => RuleMatch & { exception?: string } = evaluate): Judged =>
  operations.map((operation) => ({ operation, ...by(operation) })).reduce(stricter)

/** `unknownIsCritical`: the setting of the organization that stops every tool Velar does not know (config.ts, resolveUnclassifiedToolRisk). */
export function judgeCall(call: LoggedCall, unknownIsCritical = false): Judged {
  const unreadable: Judged = { operation: { operationType: 'unclassified' }, ruleId: HOOK_INPUT_UNREADABLE_RULE_ID, riskLevel: 'critical' }
  const operations: NormalizedOperation[] = []
  if (call.agent === 'codex') {
    if (checkToolPayload('codex', call.payload)) return unreadable
    const c = classifyCodexPayload(call.payload)
    operations.push(...(c.patchOperations.length > 0 ? c.patchOperations : [c.operation]), ...(c.alsoJudged ?? []))
  } else {
    const read = readOperations(call.payload)
    if (read.problem) return unreadable
    operations.push(...read.operations)
  }
  const orCritical = (r: Judged): Judged => (unknownIsCritical && /^(?:mcp-unknown-tool|unclassified-tool)-default$/.test(r.ruleId) ? { ...r, riskLevel: 'critical' } : r)
  return operations.map((o) => orCritical(judge(o))).reduce(stricter)
}

export const ruleById = (id: string) => RULES.find((r) => r.id === id)
