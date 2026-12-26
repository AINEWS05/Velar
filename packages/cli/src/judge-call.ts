import { evaluate, RULES } from '@usevelar/rules'
import type { NormalizedOperation, RiskLevel } from '@usevelar/shared'
import { classifyPayload } from './classify'
import { classifyCodexPayload } from './adapters/codex-classify'
import { checkToolPayload, HOOK_INPUT_UNREADABLE_RULE_ID } from './hook-input'
import type { LoggedCall } from './session-log'

/** A logged call as the hook of its agent would judge it today. Nothing is run and nothing is written. */
export interface Judged {
  operation: NormalizedOperation
  ruleId: string
  riskLevel: RiskLevel
}

const RANK: Record<RiskLevel, number> = { allow: 0, warn: 1, critical: 2 }

/** `unknownIsCritical`: the setting of the organization that stops every tool Velar does not know (config.ts, resolveUnclassifiedToolRisk). */
export function judgeCall(call: LoggedCall, unknownIsCritical = false): Judged {
  if (checkToolPayload(call.agent, call.payload)) return { operation: { operationType: 'unclassified' }, ruleId: HOOK_INPUT_UNREADABLE_RULE_ID, riskLevel: 'critical' }
  const operations: NormalizedOperation[] = []
  if (call.agent === 'codex') {
    const c = classifyCodexPayload(call.payload)
    operations.push(...(c.patchOperations.length > 0 ? c.patchOperations : [c.operation]), ...(c.alsoJudged ?? []))
  } else operations.push(classifyPayload(call.payload).operation)
  const judge = (operation: NormalizedOperation): Judged => {
    const r = evaluate(operation)
    return { operation, ...r, ...(unknownIsCritical && /^(?:mcp-unknown-tool|unclassified-tool)-default$/.test(r.ruleId) ? { riskLevel: 'critical' as const } : {}) }
  }
  return operations.map(judge).reduce((a, b) => (RANK[b.riskLevel] > RANK[a.riskLevel] ? b : a))
}

export const ruleById = (id: string) => RULES.find((r) => r.id === id)
