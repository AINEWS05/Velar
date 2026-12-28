import path from 'node:path'
import type { ApprovalMethod, Decision } from '@usevelar/shared'
import { readOperations } from '../hook-payload'
import { hookHost, noteCaller, writeDeny } from '../hook-host'
import { strictest } from '../judge-call'
import { startJudging } from '../judged-log'
import { isSelfTestCall } from '../self-test-call'
import { appendVelarEvent } from '../log'
import { loadConfig, resolveApiBaseUrl, resolveUnclassifiedToolRisk, type VelarConfig } from '../config'
import { denyMessage } from '../deny-message'
import { reportEvent, REPORT_BUDGET_MS, type FetchFn } from '../reporter'
import { buildActionEnvelope } from '../wire-mapper'
import { recordLifecycleMilestone } from '../lifecycle'
import { parseHookStdin, readStdinText, HOOK_INPUT_UNREADABLE_RULE_ID, hookInputUnreadableMessage } from '../hook-input'
import type { NormalizedOperation } from '@usevelar/shared'

export interface HookOptions {
  /** Defaults to process.stdin — override in tests. */
  input?: NodeJS.ReadableStream
  /** Defaults to the payload's `cwd`, then process.cwd(). */
  cwd?: string
  /** Defaults to console.error / process.stderr.write — override in tests to silence output. */
  warn?: (msg: string) => void
  /** Defaults to stdout. Only a refusal for Copilot CLI or Grok Build is written there (hook-host.ts). */
  out?: (text: string) => void
  /** Defaults to loadConfig() (reads ~/.velar/config.json) — override in tests. */
  config?: VelarConfig | null
  /** Defaults to global fetch — override in tests to avoid real network calls. */
  fetchImpl?: FetchFn
}

/**
 * Claude Code PreToolUse hook entry point.
 *
 * Exit code contract (Claude Code convention):
 *   0 -> tool call proceeds
 *   2 -> tool call is blocked, stderr is shown back to the model
 *
 * Velar never asks in the middle of the work (2026-12-25): it does not return
 * `permissionDecision: "ask"` and does not prompt on the terminal. What the
 * rules allow runs (and is logged), what they stop is blocked with a reason
 * the agent can act on. That holds for every organization: the hook does not
 * wait for a Slack approval either, and a 10-minute permission granted by an
 * earlier version is not used.
 *
 * Copilot CLI and Grok Build run this hook too, from their own files or from
 * Claude Code's settings. Their inputs are read by hook-payload.ts (0.5.2),
 * and a refusal is also given as their own JSON (hook-host.ts, 0.6.0).
 *
 * Input Velar cannot read (empty / not JSON / not an object, no tool_name,
 * a known tool without its deciding field) is denied with exit 2 and logged
 * as hook-input-unreadable — never judged (hook-input.ts, 2026-12-20). An
 * unknown tool name still goes to the rules (unclassified-tool-default). Cloud
 * reporting failures never affect the local decision, which is
 * always finalized before any network call is attempted.
 */
export async function hookPreToolUseCommand(options: HookOptions = {}): Promise<number> {
  const hookStartedAt = Date.now()
  const warn = options.warn ?? ((msg: string) => process.stderr.write(msg))
  const fetchImpl = options.fetchImpl ?? fetch

  const parsed = parseHookStdin(await readStdinText(options.input ?? process.stdin))
  const read = readOperations(parsed.ok ? parsed.payload : {})
  const inputProblem = parsed.ok ? read.problem : parsed.problem
  const host = hookHost(parsed.ok ? parsed.payload : {})
  if (parsed.ok) noteCaller(host)
  // For `velar coverage`, which compares with the logs of Claude Code and Codex only.
  const judged = host === 'claude-code' ? startJudging(host, read.ids) : () => {}
  // An input can name several files (a patch): the strictest verdict is the verdict of the input.
  const verdict = inputProblem ? null : strictest(read.operations)
  // Unreadable input: log no detail of it — only that it was unreadable.
  const operation: NormalizedOperation = verdict?.operation ?? { operationType: 'unclassified' }
  const projectCwd = options.cwd ?? read.cwd ?? process.cwd()
  const projectName = path.basename(projectCwd) || 'unknown-project'
  const agentName = host
  const velarDir = path.join(projectCwd, '.velar')
  const isSelfTest = isSelfTestCall(parsed.ok ? parsed.payload : null)

  const config = options.config !== undefined ? options.config : loadConfig()
  const reporterConfig = config ? { apiBaseUrl: resolveApiBaseUrl(config), token: config.token, orgId: config.orgId } : null

  async function finalize(params: {
    decision: Decision
    approvalMethod: ApprovalMethod
    ruleId: string
    riskLevel: 'allow' | 'warn' | 'critical'
  }): Promise<void> {
    // `velar init`/`velar doctor`/`velar test` spawn the real, resolved
    // hook command to prove it actually runs (see ../hook-selftest.ts) —
    // this must never write to the real local event log or report to the
    // dashboard.
    if (isSelfTest) return

    appendVelarEvent(velarDir, {
      projectName,
      agentName,
      operation,
      matchedRuleId: params.ruleId,
      riskLevel: params.riskLevel,
      decision: params.decision,
      approvalMethod: params.approvalMethod,
    })

    // Lifecycle milestones (first_real_decision / first_real_critical_block)
    // — a SEPARATE stream from the per-operation Action Envelope below, and
    // only ever fires once per project (see lifecycle.ts). Never derived
    // from a self-test run (already excluded above) — these specifically
    // mean "a real operation was really decided/blocked".
    await recordLifecycleMilestone(velarDir, 'first_real_decision', { tenantId: config?.orgId, projectName })
    if (params.riskLevel === 'critical' && params.decision === 'blocked') {
      await recordLifecycleMilestone(velarDir, 'first_real_critical_block', { tenantId: config?.orgId, projectName })
    }

    if (config && reporterConfig) {
      const envelope = buildActionEnvelope({
        tenantId: config.orgId,
        velarDir,
        projectName,
        agentName,
        operation,
        matchedRuleId: params.ruleId,
        riskLevel: params.riskLevel,
        decision: params.decision,
        approvalMethod: params.approvalMethod,
        requestedAt: hookStartedAt,
        durationMs: Date.now() - hookStartedAt,
        resultStatus: 'decided',
      })
      await reportEvent(velarDir, reporterConfig, envelope, fetchImpl, warn, Date.now() + REPORT_BUDGET_MS)
    }
  }

  if (!verdict) {
    judged('critical')
    const reason = `${hookInputUnreadableMessage()} (${HOOK_INPUT_UNREADABLE_RULE_ID}: ${inputProblem})`
    writeDeny(host, reason, options.out)
    warn(`✖ ${reason}\n`)
    await finalize({ decision: 'blocked', approvalMethod: 'none', ruleId: HOOK_INPUT_UNREADABLE_RULE_ID, riskLevel: 'critical' })
    return 2
  }

  const { ruleId } = verdict
  let riskLevel = verdict.riskLevel

  // packages/rules stays pure/config-agnostic (no I/O, no org policy) — the
  // one place Velar's unclassified-tool severity is actually configurable is
  // here, applied as a post-evaluate() override, never inside the rule
  // engine itself. Both mcp-unknown-tool-default and unclassified-tool-default
  // always evaluate to 'warn' on their own; this can only ever escalate to
  // 'critical', never relax any other rule's outcome. One config knob
  // (unclassifiedToolRisk) covers both ruleIds — an org that wants every
  // unrecognized tool call (MCP or otherwise) stopped sets it
  // once, rather than needing a separate knob for the next unknown-tool rule.
  if (
    (ruleId === 'mcp-unknown-tool-default' || ruleId === 'unclassified-tool-default') &&
    resolveUnclassifiedToolRisk(config) === 'critical'
  ) {
    riskLevel = 'critical'
  }
  judged(riskLevel)

  if (riskLevel === 'allow') {
    await finalize({ decision: 'allowed', approvalMethod: 'none', ruleId, riskLevel })
    return 0
  }

  if (riskLevel === 'warn') {
    warn(`⚠ Velar: operation flagged as warn (${ruleId}) — not blocked.\n`)
    await finalize({ decision: 'warned', approvalMethod: 'none', ruleId, riskLevel })
    return 0
  }

  // riskLevel === 'critical'. finalize() is a no-op for Velar's own test calls.
  const reason = denyMessage(ruleId)
  writeDeny(host, reason, options.out)
  if (!isSelfTest) warn(`✖ ${reason}\n`)
  await finalize({ decision: 'blocked', approvalMethod: 'none', ruleId, riskLevel })
  return 2
}
