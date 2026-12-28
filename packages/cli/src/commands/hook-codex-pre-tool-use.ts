import path from 'node:path'
import { evaluate } from '@usevelar/rules'
import type { Decision } from '@usevelar/shared'
import { classifyCodexPayload } from '../adapters/codex-classify'
import { startJudging } from '../judged-log'
import { isSelfTestCall } from '../self-test-call'
import { appendVelarEvent } from '../log'
import { loadConfig, resolveApiBaseUrl, resolveUnclassifiedToolRisk, type VelarConfig } from '../config'
import { reportEvent, REPORT_BUDGET_MS, type FetchFn } from '../reporter'
import { buildActionEnvelope } from '../wire-mapper'
import { recordLifecycleMilestone } from '../lifecycle'
import { emitCodexDeny } from '../codex-deny'
import { denyMessage } from '../deny-message'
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
  /** Defaults to global fetch — override in tests to avoid real network calls. */
  fetchImpl?: FetchFn
  /** Writes Codex's JSON deny to stdout (codex-deny.ts); returns false when it could not. Override in tests. */
  emitDeny?: (reason: string) => boolean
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
 * in `codex exec` and the interactive TUI. Codex 0.144.6 (Windows) did not enforce Bash
 * denies (2026-07/08 notes); Windows is not measured. See
 * packages/cli/docs/design/codex-hook-verification.md.
 */
export async function hookCodexPreToolUseCommand(options: CodexHookOptions = {}): Promise<number> {
  const hookStartedAt = Date.now()
  const warn = options.warn ?? ((msg: string) => process.stderr.write(msg))
  const emitDeny = options.emitDeny ?? ((reason: string) => emitCodexDeny(reason))
  const fetchImpl = options.fetchImpl ?? fetch

  // Unreadable input (hook-input.ts) is denied, never judged, and logged without any detail of it.
  const parsed = parseHookStdin(await readStdinText(options.input ?? process.stdin))
  const inputProblem = parsed.ok ? checkToolPayload('codex', parsed.payload) : parsed.problem
  const payload = parsed.ok ? parsed.payload : {}
  const judged = startJudging('codex', payload)
  const classified = classifyCodexPayload(payload)
  const operation: NormalizedOperation = inputProblem ? { operationType: 'unclassified' } : classified.operation
  /** What the log records: for a multi-file patch, the file whose verdict was used. */
  let loggedOperation: NormalizedOperation = operation
  const payloadCwd = classified.cwd
  const projectCwd = options.cwd ?? payloadCwd ?? process.cwd()
  const projectName = path.basename(projectCwd) || 'unknown-project'
  const agentName = 'codex'
  const velarDir = path.join(projectCwd, '.velar')
  const isSelfTest = isSelfTestCall(payload)

  const config = options.config !== undefined ? options.config : loadConfig()
  const reporterConfig = config ? { apiBaseUrl: resolveApiBaseUrl(config), token: config.token, orgId: config.orgId } : null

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
    })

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
        operation: loggedOperation,
        matchedRuleId: params.ruleId,
        riskLevel: params.riskLevel,
        decision: params.decision,
        approvalMethod: 'none',
        requestedAt: hookStartedAt,
        durationMs: Date.now() - hookStartedAt,
        resultStatus: 'decided',
      })
      await reportEvent(velarDir, reporterConfig, envelope, fetchImpl, warn, Date.now() + REPORT_BUDGET_MS)
    }
  }

  if (inputProblem) {
    judged('critical')
    const reason = hookInputUnreadableMessage()
    warn(`✖ ${reason} (${HOOK_INPUT_UNREADABLE_RULE_ID}: ${inputProblem})\n`)
    await finalize({ decision: 'blocked', ruleId: HOOK_INPUT_UNREADABLE_RULE_ID, riskLevel: 'critical' })
    return emitDeny(reason) ? 0 : 2
  }

  // apply_patch: every file the patch touches is judged; the strictest verdict wins (2026-12-20).
  const RANK = { allow: 0, warn: 1, critical: 2 } as const
  // The organization's setting for tools Velar does not know, as in the other two hooks.
  const unknownIsCritical = resolveUnclassifiedToolRisk(config) === 'critical'
  const judge = (op: NormalizedOperation) => {
    const r = evaluate(op)
    return unknownIsCritical && (r.ruleId === 'mcp-unknown-tool-default' || r.ruleId === 'unclassified-tool-default') ? { ...r, riskLevel: 'critical' as const } : r
  }
  let decided = { op: operation, ...judge(operation) }
  for (const op of [...classified.patchOperations.slice(1), ...(classified.alsoJudged ?? [])]) {
    const r = judge(op)
    if (RANK[r.riskLevel] > RANK[decided.riskLevel]) decided = { op, ...r }
  }
  loggedOperation = decided.op
  const { ruleId, riskLevel } = decided
  judged(riskLevel)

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
  const reason = denyMessage(ruleId)
  warn(`✖ ${reason}\n`)
  await finalize({ decision: 'blocked', ruleId, riskLevel })
  // Written last, after logging and reporting, so nothing else reaches stdout after it.
  return emitDeny(reason) ? 0 : 2
}
