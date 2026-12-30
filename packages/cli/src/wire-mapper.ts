import { randomUUID, createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { computeActor } from './actor-key'
import { keyedDigest } from './param-digest'
import { RULES } from '@usevelar/rules'
// Not from the package as a whole: see log.ts.
import { WIRE_SCHEMA_VERSION, ACTION_ENVELOPE_VERSION } from '@usevelar/shared/dist/versions'
import type {
  ApprovalMethod,
  Decision,
  NormalizedOperation,
  RiskLevel,
  VelarWireEvent,
  ActionEnvelope,
} from '@usevelar/shared'
import { ownCliVersion } from './cli-version'

/** @deprecated read ownCliVersion() instead — this constant used to be hand-maintained separately from package.json and drifted. Kept only so existing imports don't break; always resolves dynamically now. */
export const CLI_VERSION = ownCliVersion()

/**
 * A stable-per-org pseudonym for the project directory name — never the
 * name itself. Salted with tenantId so the same project name in two
 * different orgs doesn't produce a linkable/colliding pseudonym.
 */
export function computeProjectPseudonym(tenantId: string, projectName: string): string {
  return createHash('sha256').update(`${tenantId}:${projectName}`).digest('hex').slice(0, 32)
}

/**
 * A stable-per-org hash of a subagent's `agent_type` (e.g. `general-purpose`,
 * or a user-defined subagent name like `acme-billing-reviewer`) — never the
 * raw string. Same rationale and shape as computeProjectPseudonym: an
 * org-defined subagent name can embed internal naming, exactly the concern
 * that kept MCP server/tool names off the wire entirely (see
 * classify.ts/mcpToolName) — this field exists specifically so that concern
 * doesn't also block reporting subagent-vs-parent at all.
 */
export function computeSubagentTypeHash(tenantId: string, agentType: string): string {
  return createHash('sha256').update(`${tenantId}:${agentType}`).digest('hex').slice(0, 32)
}

/**
 * A keyed digest of the operation's raw path/command — NEVER the raw value
 * itself. Lets the dashboard notice "the same target was hit repeatedly"
 * without learning what that target was.
 *
 * Since 0.5.0: HMAC-SHA256 with the project's local secret key
 * (param-digest.ts), 64 hex chars. Before 0.5.0 it was an unsalted
 * SHA-256 of the lowercased value, truncated to 32 hex chars — reversible
 * for common commands by hashing guesses. The two formats are told apart by
 * length and never compared. If the key cannot be read or created, the
 * digest is null: an unkeyed digest is never sent as a fallback.
 */
export function computeCanonicalizedParameterDigest(operation: NormalizedOperation, velarDir: string): string | null {
  const raw = operation.path ?? operation.command
  if (!raw) return null
  try {
    return keyedDigest(velarDir, raw)
  } catch {
    return null
  }
}

let cachedPolicyVersion: string | null = null

/** @usevelar/rules' own package version — resolved the same safe way vendor.ts resolves runtime deps (walk up from the real resolved entry file; never `require('pkg/package.json')` directly, which breaks on packages with a restrictive "exports" map). */
export function resolvePolicyVersion(): string {
  if (cachedPolicyVersion) return cachedPolicyVersion
  try {
    const req = createRequire(__filename)
    let dir = path.dirname(req.resolve('@usevelar/rules'))
    for (let i = 0; i < 10; i++) {
      const pkgPath = path.join(dir, 'package.json')
      if (fs.existsSync(pkgPath)) {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
        if (pkg.name === '@usevelar/rules' && typeof pkg.version === 'string') {
          cachedPolicyVersion = pkg.version
          return pkg.version
        }
      }
      const parent = path.dirname(dir)
      if (parent === dir) break
      dir = parent
    }
  } catch {
    // fall through to unknown
  }
  cachedPolicyVersion = 'unknown'
  return cachedPolicyVersion
}

const CATEGORY_TO_TARGET_CLASS: Record<string, ActionEnvelope['targetClass']> = {
  secrets: 'secrets',
  production_db: 'production_database',
  destructive_command: 'destructive_command',
  deploy: 'deploy_target',
  exfiltration: 'exfiltration_target',
  package_ci_config: 'package_ci_config',
}

/** Looks up the matched rule's category (from @usevelar/rules' catalog) and maps it to a coarse, safe-to-send target class. 'generic' when the rule has no category (the allow/default-allow rules) or isn't found. */
export function classifyTargetClass(ruleId: string): ActionEnvelope['targetClass'] {
  const rule = RULES.find((r) => r.id === ruleId)
  if (!rule) return 'generic'
  return CATEGORY_TO_TARGET_CLASS[rule.category] ?? 'generic'
}

/** Same category lookup, as a list — currently always 0 or 1 entries (one matched rule has one category), kept as a list since a future multi-signal rule engine shouldn't need a schema change. */
export function deriveRiskFactors(ruleId: string): string[] {
  const rule = RULES.find((r) => r.id === ruleId)
  return rule ? [rule.category] : []
}

/**
 * Conservative, never-guessed: 'production' only when the matched rule's
 * own id signals a production marker (e.g. prod-db-drop,
 * kubernetes-apply-prod) — never asserted as 'development', since there's
 * no reliable local signal for that.
 */
export function classifyEnvironment(ruleId: string): ActionEnvelope['environment'] {
  return ruleId.includes('prod') ? 'production' : 'unknown'
}

function mapDecisionForWire(decision: Decision): VelarWireEvent['decision'] {
  // 'asked' is local-only (the outcome is the human's, in the host's prompt);
  // callers never report it. Refuse rather than invent a wire value.
  if (decision === 'asked') throw new Error('decision "asked" has no wire representation and must not be reported')
  return decision === 'warned' ? 'allowed' : decision
}

function mapApprovalMethodToDecisionSource(
  approvalMethod: ApprovalMethod,
  riskLevel: RiskLevel,
): ActionEnvelope['decisionSource'] {
  if (riskLevel !== 'critical') return 'local_rule_engine'
  switch (approvalMethod) {
    case 'slack':
      return 'slack_approval'
    case 'terminal':
      return 'terminal_prompt'
    case 'timeout':
      return 'timeout_fail_closed'
    case 'none': // stopped by the rules, nobody was asked
    default:
      return 'local_rule_engine'
  }
}

/** @deprecated Phase 2 skeleton shape — superseded by buildActionEnvelope(). Still exported/valid so nothing that already sends/validates this shape breaks. */
export function buildWireEvent(params: {
  orgId: string
  projectName: string
  agentName: string
  operation: NormalizedOperation
  matchedRuleId: string
  riskLevel: RiskLevel
  decision: Decision
  approvalMethod: ApprovalMethod
  approverId?: string | null
  approvalLatencyMs?: number | null
}): VelarWireEvent {
  return {
    schemaVersion: WIRE_SCHEMA_VERSION,
    eventId: randomUUID(),
    timestamp: new Date().toISOString(),
    orgId: params.orgId,
    userIdHash: computeActor(),
    projectName: params.projectName,
    agentName: params.agentName,
    operationType: params.operation.operationType,
    ruleId: params.matchedRuleId,
    riskLevel: params.riskLevel,
    decision: mapDecisionForWire(params.decision),
    approverId: params.approverId ?? null,
    approvalMethod: params.approvalMethod,
    approvalLatencyMs: params.approvalLatencyMs ?? null,
    cliVersion: CLI_VERSION,
  }
}

export interface BuildActionEnvelopeParams {
  tenantId: string
  projectName: string
  agentName: string
  /** Host agent version when the hook payload states one (Cursor's cursor_version). Claude Code / Codex leave it unset → null. */
  agentVersion?: string | null
  operation: NormalizedOperation
  /** The project's .velar directory — holds the local key for canonicalizedParameterDigest (never sent). */
  velarDir: string
  matchedRuleId: string
  riskLevel: RiskLevel
  decision: Decision
  approvalMethod: ApprovalMethod
  approverId?: string | null
  requestedAt: number
  /** Deadline of a Slack approval, ms since epoch. Only 0.4.x and earlier set it: nobody is asked any more. */
  expiryMs?: number | null
  durationMs: number
  resultStatus: ActionEnvelope['resultStatus']
  errorClass?: string | null
}

/** A rule from velar.yaml has a name that a person gave it, perhaps after a customer. It stays here. */
const ruleIdForWire = (id: string): string => (id.startsWith('user-') ? 'user-rule' : id)

/** Builds a Phase 4a-2 Action Envelope. See action-envelope.ts for the full field-by-field rationale. */
export function buildActionEnvelope(params: BuildActionEnvelopeParams): ActionEnvelope {
  const matchedRuleId = ruleIdForWire(params.matchedRuleId)
  return {
    envelopeVersion: ACTION_ENVELOPE_VERSION,
    actionId: randomUUID(),
    tenantId: params.tenantId,
    projectPseudonym: computeProjectPseudonym(params.tenantId, params.projectName),
    actor: computeActor(),
    agent: params.agentName,
    // Claude Code does not currently expose its own version to a
    // PreToolUse hook payload — reported as null rather than guessed.
    // Cursor does (cursor_version), validated by the Cursor classifier.
    agentVersion: params.agentVersion ?? null,
    actionType: params.operation.operationType,
    // Safe by construction: 'unclassified' is never used for an MCP tool
    // call (those keep their own dedicated mcp_tool_call/mcpToolName
    // branch in classify.ts), so a tool name reported here is always one
    // of Claude Code's own built-in tool names, never an MCP/user string.
    unclassifiedToolName:
      params.operation.operationType === 'unclassified' ? (params.operation.originalToolName ?? null) : null,
    targetClass: classifyTargetClass(matchedRuleId),
    environment: classifyEnvironment(matchedRuleId),
    canonicalizedParameterDigest: computeCanonicalizedParameterDigest(params.operation, params.velarDir),
    riskFactors: deriveRiskFactors(matchedRuleId),
    riskLevel: params.riskLevel,
    matchedRuleIds: [matchedRuleId],
    policyVersion: resolvePolicyVersion(),
    requestedAt: new Date(params.requestedAt).toISOString(),
    expiry: params.expiryMs ? new Date(params.expiryMs).toISOString() : null,
    nonce: randomUUID(),
    decision: mapDecisionForWire(params.decision),
    decisionSource: mapApprovalMethodToDecisionSource(params.approvalMethod, params.riskLevel),
    approver: params.approverId ?? null,
    isSubagent: params.operation.isSubagent ?? false,
    subagentTypeHash:
      params.operation.isSubagent && params.operation.agentType
        ? computeSubagentTypeHash(params.tenantId, params.operation.agentType)
        : null,
    resultStatus: params.resultStatus,
    durationMs: params.durationMs,
    errorClass: params.errorClass ?? null,
    cliVersion: CLI_VERSION,
  }
}
