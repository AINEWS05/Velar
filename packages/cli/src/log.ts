import path from 'node:path'
// Not from the package as a whole: that loads zod too, a third of the time a hook takes, and no hook needs it.
import { buildVelarEvent } from '@usevelar/shared/dist/redact'
import type { ApprovalMethod, Decision, NormalizedOperation, RiskLevel } from '@usevelar/shared'
import { appendRecord } from './record-chain'

/**
 * Appends one event to .velar/events.jsonl. This is the ONLY place the CLI
 * writes the local log, and it goes exclusively through buildVelarEvent() —
 * there is no code path here that could append a full path, a command
 * string, prompt text, file content, or a secret value.
 */
export function appendVelarEvent(
  velarDir: string,
  params: {
    projectName: string
    agentName: string
    operation: NormalizedOperation
    matchedRuleId: string
    riskLevel: RiskLevel
    decision: Decision
    approvalMethod: ApprovalMethod
    /** The rule that an exception in velar.yaml took out. */
    exception?: string
  },
): void {
  // With a link to the line before (record-chain.ts), and nothing else added than the name of that rule.
  appendRecord(path.join(velarDir, 'events.jsonl'), { ...buildVelarEvent(params), ...(params.exception ? { exception: params.exception } : {}) })
}
