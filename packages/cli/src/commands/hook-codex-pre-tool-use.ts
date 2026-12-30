import path from 'node:path'
import { evaluate } from '@usevelar/rules'
import type { Decision, RuleMatch } from '@usevelar/shared'
import { classifyCodexPayload } from '../adapters/codex-classify'
import { whenTimeIsUp } from '../hook-fail-closed'
import { NO_ANSWER_RULE_ID, startJudging } from '../judged-log'
import { isSelfTestCall } from '../self-test-call'
import { appendVelarEvent } from '../log'
import { loadConfig, resolveUnclassifiedToolRisk, type VelarConfig } from '../config'
import { reportEvent } from '../report-sender'
import { buildActionEnvelope } from '../wire-mapper'
import { recordLifecycleMilestone } from '../lifecycle'
import { emitCodexDeny } from '../codex-deny'
import { denyMessage } from '../deny-message'
import { policyFor } from '../policy-find'
import { tellNotice } from '../policy-notice'
import { parseHookStdin, checkToolPayload, readStdinText, HOOK_INPUT_UNREADABLE_RULE_ID, hookInputUnreadableMessage } from '../hook-input'
import type { NormalizedOperation } from '@usevelar/shared'

export interface CodexHookOptions {
  /** Defaults to process.stdin — override in tests. */
  input?: NodeJS.ReadableStream
  /** Defaults to the payload's `cwd`, then process.cwd(). */
  cwd?: string
  /** Defaults to console.error / process.stderr.write — override in tests to silence output. */
  warn?: (msg: string) => void
  /** Defaults to loadConfig() (reads ~/.velar/config.json) — override in tests. */
  config?: VelarConfig | null
  /** What is started once a record was written for the dashboard — override in tests. */
  startSender?: (velarDir: string) => void
  /** Writes Codex's JSON deny to stdout (codex-deny.ts); returns false when it could not. Override in tests. */
  emitDeny?: (reason: string) => boolean
  /** Defaults to stdout. Only what a person should know of velar.yaml is written there. */
  out?: (text: string) => void
}

/**
 * Codex CLI PreToolUse hook entry point.
 *
 * The same verdicts as the Claude Code hook (hook-pre-tool-use.ts): a
 * critical operation is denied for every tool; warn and allow proceed.
 *
 * Output contract (codex-deny.ts, measured 2026-12-20 on Codex 0.179.0):
 *   allow / warn -> exit 0, nothing on stdout
 *   deny         -> JSON `permissionDecision: "deny"` on stdout, exit 0
 *                   (exit 2 only if stdout could not be written)
 * On Linux, Codex 0.179.0 enforced this for Bash, apply_patch and MCP calls
 * in `codex exec` and the interactive TUI; on Windows, 0.144.6, 0.173.0 and
 * 0.180.0 did for shell commands in `codex exec` (2026-12-29). See
 * packages/cli/docs/design/codex-hook-verification.md.
 */
export async function hookCodexPreToolUseCommand(options: CodexHookOptions = {}): Promise<number> {
  const hookStartedAt = Date.now()
  const warn = options.warn ?? ((msg: string) => process.stderr.write(msg))
  const emitDeny = options.emitDeny ?? ((reason: string) => emitCodexDeny(reason))

  // Unreadable input (hook-input.ts) is denied, never judged, and logged without any detail of it.
  const parsed = parseHookStdin(await readStdinText(options.input ?? process.stdin))
  const inputProblem = parsed.ok ? checkToolPayload('codex', parsed.payload) : parsed.problem
  const payload = parsed.ok ? parsed.payload : {}
  const judged = startJudging('codex', payload)
  whenTimeIsUp(() => judged('critical', NO_ANSWER_RULE_ID))
  const classified = classifyCodexPayload(payload)
  const operation: NormalizedOperation = inputProblem ? { operationType: 'unclassified' } : classified.operation
  /** What the log records: for a multi-file patch, the file whose verdict was used. */
  let loggedOperation: NormalizedOperation = operation
  /** The rule that an exception in velar.yaml took out. */
  let exception: string | undefined
  const payloadCwd = classified.cwd
  const projectCwd = options.cwd ?? payloadCwd ?? process.cwd()
  const projectName = path.basename(projectCwd) || 'unknown-project'
  const agentName = 'codex'
  const velarDir = path.join(projectCwd, '.velar')
  const isSelfTest = isSelfTestCall(payload)

  const config = options.config !== undefined ? options.config : loadConfig()

  async function finalize(params: { decision: Decision; ruleId: string; riskLevel: 'allow' | 'warn' | 'critical' }): Promise<void> {
    if (isSelfTest) return

    appendVelarEvent(velarDir, {
      projectName,
      agentName,
      operation: loggedOperation,
      matchedRuleId: params.ruleId,
      riskLevel: params.riskLevel,
      decision: params.decision,
      approvalMethod: 'none',
      exception,
    })

    await recordLifecycleMilestone(velarDir, 'first_real_decision', { tenantId: config?.orgId, projectName })
    if (params.riskLevel === 'critical' && params.decision === 'blocked') {
      await recordLifecycleMilestone(velarDir, 'first_real_critical_block', { tenantId: config?.orgId, projectName })
    }

    if (config) {
      const envelope = buildActionEnvelope({
        tenantId: config.orgId,
        velarDir,
        projectName,
        agentName,
        operation: loggedOperation,
        matchedRuleId: params.ruleId,
        riskLevel: params.riskLevel,
        decision: params.decision,
        approvalMethod: 'none',
        requestedAt: hookStartedAt,
        durationMs: Date.now() - hookStartedAt,
        resultStatus: 'decided',
      })
      reportEvent(velarDir, envelope, { warn, startSender: options.startSender })
    }
  }

  if (inputProblem) {
    judged('critical', HOOK_INPUT_UNREADABLE_RULE_ID)
    const reason = hookInputUnreadableMessage()
    warn(`✖ ${reason} (${HOOK_INPUT_UNREADABLE_RULE_ID}: ${inputProblem})\n`)
    await finalize({ decision: 'blocked', ruleId: HOOK_INPUT_UNREADABLE_RULE_ID, riskLevel: 'critical' })
    return emitDeny(reason) ? 0 : 2
  }

  // apply_patch: every file the patch touches is judged; the strictest verdict wins (2026-12-20).
  const RANK = { allow: 0, warn: 1, critical: 2 } as const
  // The organization's setting for tools Velar does not know, as in the other two hooks.
  const unknownIsCritical = resolveUnclassifiedToolRisk(config) === 'critical'
  // The velar.yaml of the project. Velar's own test calls are about Velar's rules.
  const policy = isSelfTest ? null : await policyFor(projectCwd)
  const judge = (op: NormalizedOperation): RuleMatch & { exception?: string } => {
    const r = policy ? policy.judge(op) : evaluate(op)
    return unknownIsCritical && (r.ruleId === 'mcp-unknown-tool-default' || r.ruleId === 'unclassified-tool-default') ? { ...r, riskLevel: 'critical' as const } : r
  }
  let decided = { op: operation, ...judge(operation) }
  for (const op of [...classified.patchOperations.slice(1), ...(classified.alsoJudged ?? [])]) {
    const r = judge(op)
    if (RANK[r.riskLevel] > RANK[decided.riskLevel]) decided = { op, ...r }
  }
  loggedOperation = decided.op
  exception = decided.exception
  const { ruleId, riskLevel } = decided
  judged(riskLevel, ruleId)
  if (policy) tellNotice(policy, { host: 'codex', stopped: riskLevel === 'critical', velarDir, warn, out: options.out })

  if (riskLevel === 'allow') {
    await finalize({ decision: 'allowed', ruleId, riskLevel })
    return 0
  }

  if (riskLevel === 'warn') {
    warn(`⚠ Velar: operation flagged as warn (${ruleId}) — not blocked.\n`)
    await finalize({ decision: 'warned', ruleId, riskLevel })
    return 0
  }

  // riskLevel === 'critical': denied for every tool (Bash, apply_patch, MCP, …).
  const reason = policy ? policy.stopMessage(ruleId, loggedOperation) : denyMessage(ruleId)
  warn(`✖ ${reason}\n`)
  await finalize({ decision: 'blocked', ruleId, riskLevel })
  // Written last, after logging and reporting, so nothing else reaches stdout after it.
  return emitDeny(reason) ? 0 : 2
}
