import fs from 'node:fs'
import path from 'node:path'
import { evaluate } from '@usevelar/rules'
import type { Decision, NormalizedOperation, RiskLevel, RuleMatch } from '@usevelar/shared'
import { classifyCursorPayload, type CursorGatedEvent } from '../adapters/cursor-classify'
import { appendVelarEvent } from '../log'
import { loadConfig, resolveUnclassifiedToolRisk, type VelarConfig } from '../config'
import { reportEvent } from '../report-sender'
import { buildActionEnvelope } from '../wire-mapper'
import { denyMessage } from '../deny-message'
import { policyFor } from '../policy-find'
import { tellNotice } from '../policy-notice'
import { isSelfTestCall } from '../self-test-call'
import { chooseLanguage } from '../language'
import { recordLifecycleMilestone } from '../lifecycle'
import { recordCursorShape } from '../cursor-debug'
import { parseHookStdin, HOOK_INPUT_UNREADABLE_RULE_ID, hookInputUnreadableMessage } from '../hook-input'

function isDirectory(p: string | undefined): p is string {
  if (!p) return false
  try {
    return fs.statSync(p).isDirectory()
  } catch {
    return false
  }
}

export interface CursorHookOptions {
  input?: NodeJS.ReadableStream
  /** Where the hook's JSON response is written. Defaults to process.stdout. */
  output?: (text: string) => void
  warn?: (msg: string) => void
  config?: VelarConfig | null
  /** What is started once a record was written for the dashboard — override in tests. */
  startSender?: (velarDir: string) => void
  env?: NodeJS.ProcessEnv
  /** Overrides the project directory resolved from the payload (tests). */
  cwd?: string
  now?: () => number
}

const DEDUPE_TTL_MS = 60_000
const DEDUPE_FILE = 'cursor-dedupe.json'

function readAllStdin(stream: NodeJS.ReadableStream): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    stream.on('data', (chunk: Buffer | string) => {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk)
    })
    stream.on('end', () => resolve(Buffer.concat(chunks)))
    stream.on('error', reject)
  })
}

export interface StdinMeta {
  bytes: number
  bom: 'utf8' | 'utf16le' | 'utf16be' | 'none'
  encoding: 'utf8' | 'utf16le'
}

/**
 * Decodes hook stdin. When a Windows shell sits between Cursor and node, the
 * JSON can arrive with a BOM or re-encoded as UTF-16LE (PowerShell's
 * native-pipe default). Same JSON, different bytes: decode it instead of
 * failing closed on a valid payload.
 */
export function decodeHookStdin(buf: Buffer): { text: string; meta: StdinMeta } {
  const bytes = buf.length
  if (bytes >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return { text: buf.subarray(3).toString('utf8'), meta: { bytes, bom: 'utf8', encoding: 'utf8' } }
  if (bytes >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return { text: buf.subarray(2).toString('utf16le'), meta: { bytes, bom: 'utf16le', encoding: 'utf16le' } }
  if (bytes >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const swapped = Buffer.from(buf.subarray(2))
    swapped.swap16()
    return { text: swapped.toString('utf16le'), meta: { bytes, bom: 'utf16be', encoding: 'utf16le' } }
  }
  // BOM-less UTF-16LE JSON: every other byte of ASCII JSON is 0x00.
  if (bytes >= 4 && bytes % 2 === 0 && buf[1] === 0 && buf[3] === 0 && buf[0] !== 0) return { text: buf.toString('utf16le'), meta: { bytes, bom: 'none', encoding: 'utf16le' } }
  return { text: buf.toString('utf8'), meta: { bytes, bom: 'none', encoding: 'utf8' } }
}

const RISK_RANK: Record<RiskLevel, number> = { allow: 0, warn: 1, critical: 2 }

/**
 * Returns true if this logical action was already logged within the TTL by
 * another Cursor event (e.g. preToolUse Shell, then beforeShellExecution for
 * the same command). Only suppresses duplicate LOG/REPORT entries — every
 * event is still evaluated and enforced independently.
 */
function seenRecently(velarDir: string, key: string, now: number): boolean {
  const file = path.join(velarDir, DEDUPE_FILE)
  let map: Record<string, number> = {}
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) map = parsed as Record<string, number>
  } catch {
    map = {}
  }
  for (const [k, expiry] of Object.entries(map)) if (typeof expiry !== 'number' || expiry <= now) delete map[k]
  const hit = map[key] !== undefined
  if (!hit) map[key] = now + DEDUPE_TTL_MS
  fs.mkdirSync(velarDir, { recursive: true })
  fs.writeFileSync(file, JSON.stringify(map), 'utf8')
  return hit
}

/** Cursor's documented response shape per event (https://cursor.com/docs/agent/hooks). `ask` is never emitted: preToolUse does not enforce it and subagentStart treats it as deny. */
export function buildCursorResponse(event: CursorGatedEvent | null, allow: boolean, message?: string): Record<string, unknown> {
  const permission = allow ? 'allow' : 'deny'
  if (allow || !message) return { permission }
  switch (event) {
    case 'beforeShellExecution':
    case 'beforeMCPExecution':
    case 'preToolUse':
      return { permission, user_message: message, agent_message: message }
    default:
      // beforeReadFile / subagentStart document only user_message.
      return { permission, user_message: message }
  }
}

/**
 * `velar hook cursor <event>` — Cursor hook entry point for
 * beforeShellExecution / beforeMCPExecution / beforeReadFile / preToolUse /
 * subagentStart.
 *
 * Contract (Cursor docs): exit 0 → Cursor reads the stdout JSON; exit 2 →
 * deny regardless of stdout. Velar prints the JSON AND exits 2 on deny, so a
 * deny holds even if Cursor ignores stdout on exit 2 (未確認 whether
 * user_message is still shown in that case). Every hooks.json entry Velar
 * writes carries `failClosed: true`, so a crash / timeout / non-zero exit of
 * this process also denies.
 *
 * Critical operations are denied outright — no prompt, no Slack
 * wait, no temporary permission.
 */
export async function hookCursorCommand(eventArg: string | undefined, options: CursorHookOptions = {}): Promise<number> {
  const now = options.now ?? Date.now
  const hookStartedAt = now()
  const warn = options.warn ?? ((msg: string) => process.stderr.write(msg))
  const output = options.output ?? ((text: string) => process.stdout.write(text))
  const env = options.env ?? process.env

  let rawBuf: Buffer | null = Buffer.alloc(0)
  try {
    rawBuf = await readAllStdin(options.input ?? process.stdin)
  } catch {
    rawBuf = null
  }
  const { text: raw, meta: stdinMeta } = decodeHookStdin(rawBuf ?? Buffer.alloc(0))
  // Unreadable input (hook-input.ts): denied below, before any classification — e.g. subagentStart would otherwise allow `{}`.
  const input = parseHookStdin(rawBuf === null ? null : raw)
  const payload: unknown = input.ok ? input.payload : {}
  const parsed = input.ok

  const classified = classifyCursorPayload(eventArg, payload, env)
  const { event, operation, extraOperations, preVerdict } = classified
  // First candidate that is a real directory. workspace_roots are already
  // normalized (Cursor IDE sends /c:/... on Windows); the hook's own cwd is
  // the last resort.
  const projectDir =
    options.cwd ?? [...classified.workspaceRoots, env.CURSOR_PROJECT_DIR, process.cwd()].find(isDirectory) ?? process.cwd()
  const projectName = path.basename(projectDir) || 'unknown-project'
  const velarDir = path.join(projectDir, '.velar')
  const agentName = 'cursor'
  const isSelfTest = isSelfTestCall(payload, env)
  // The throwaway folder of `velar verify` carries .velar/verify-run (markVerifyRun
  // in cursor-verify.ts). Not a variable: an agent can be started with one.
  const isVerifyRun = fs.existsSync(path.join(velarDir, 'verify-run'))
  if (!isSelfTest) recordCursorShape(velarDir, event ?? String(eventArg ?? ''), payload, now(), { ...stdinMeta, parsed })

  const config = options.config !== undefined ? options.config : loadConfig()

  const language = () => chooseLanguage({ env }).language

  let ruleId: string
  let riskLevel: RiskLevel
  let decision: Decision
  let denyReason: string | undefined
  /** The full text for a deny that comes from a catalog rule. */
  let ruleMessage: string | undefined
  let decidedOperation: NormalizedOperation = operation
  /** The rule that an exception in velar.yaml took out. */
  let exception: string | undefined

  if (!input.ok) {
    ruleId = HOOK_INPUT_UNREADABLE_RULE_ID
    riskLevel = 'critical'
    decision = 'blocked'
    denyReason = `${hookInputUnreadableMessage(language())} (${input.problem})`
    decidedOperation = { operationType: 'unclassified' }
  } else if (preVerdict.kind === 'deny') {
    ruleId = preVerdict.ruleId
    // Unknown Cursor tools: denied unless the org EXPLICITLY opted down to
    // warn via unclassifiedToolRisk — the opposite default from Claude Code,
    // where the same knob only ever escalates.
    if (ruleId === 'cursor-unknown-tool' && config?.unclassifiedToolRisk === 'warn') {
      riskLevel = 'warn'
      decision = 'warned'
    } else {
      riskLevel = 'critical'
      decision = 'blocked'
      denyReason = preVerdict.reason[language()]
    }
  } else if (preVerdict.kind === 'allow') {
    ruleId = preVerdict.ruleId
    riskLevel = 'allow'
    decision = 'allowed'
  } else {
    // The velar.yaml of the project. Velar's own test calls are about Velar's rules.
    const policy = isSelfTest || isVerifyRun ? null : await policyFor(projectDir)
    const judge = (op: NormalizedOperation): RuleMatch & { exception?: string } => (policy ? policy.judge(op) : evaluate(op))
    let best = { op: operation, ...judge(operation) }
    for (const op of extraOperations) {
      const r = judge(op)
      if (RISK_RANK[r.riskLevel] > RISK_RANK[best.riskLevel]) best = { op, ...r }
    }
    decidedOperation = best.op
    ruleId = best.ruleId
    exception = best.exception
    riskLevel = best.riskLevel
    if (
      (ruleId === 'mcp-unknown-tool-default' || ruleId === 'unclassified-tool-default') &&
      resolveUnclassifiedToolRisk(config) === 'critical'
    ) {
      riskLevel = 'critical'
    }
    if (riskLevel === 'critical') {
      decision = 'blocked'
      ruleMessage = policy ? policy.stopMessage(ruleId, decidedOperation, language()) : denyMessage(ruleId, language())
    } else {
      decision = riskLevel === 'warn' ? 'warned' : 'allowed'
    }
    if (policy) tellNotice(policy, { host: 'cursor', stopped: riskLevel === 'critical', velarDir, warn, language })
  }

  let allow = decision !== 'blocked'

  // Write the audit log BEFORE answering Cursor, so stdout and the exit code
  // always agree. Previously the "allow" JSON was printed first and a log
  // failure afterwards crashed the process into exit 2: Cursor saw a deny
  // with no explanation, for every action.
  let logged = false
  if (!isSelfTest) {
    try {
      const duplicate = classified.dedupeKey ? seenRecently(velarDir, classified.dedupeKey, now()) : false
      if (!duplicate) {
        appendVelarEvent(velarDir, {
          projectName,
          agentName,
          operation: decidedOperation,
          matchedRuleId: ruleId,
          riskLevel,
          decision,
          approvalMethod: 'none',
          exception,
        })
        logged = true
      }
    } catch (err) {
      // No audit trail → no allow (fail-closed), but say why.
      const code = (err as NodeJS.ErrnoException).code ?? (err as Error).message
      if (allow) {
        allow = false
        ruleId = 'cursor-audit-log-unwritable'
        denyReason =
          language() === 'ja'
            ? `Velar が監査ログを ${velarDir} に書けませんでした(${code})。記録できない操作は通さず、止めます。フォルダがあり、書き込めることを確かめてから、もう一度実行してください。`
            : `Velar could not write its audit log in ${velarDir} (${code}), so it denies rather than allow an unrecorded action. Check that the folder exists and is writable, then retry.`
      }
    }
  }

  const message = allow ? undefined : ruleMessage ?? `Velar blocked this operation (${ruleId}): ${denyReason ?? ruleId}`
  output(JSON.stringify(buildCursorResponse(event, allow, message)) + '\n')
  if (!allow) warn(`✖ ${message}\n`)
  else if (decision === 'warned') warn(`⚠ Velar: operation flagged as warn (${ruleId}) — not blocked.\n`)

  // Dashboard reporting happens after the answer and can never change it.
  // `velar verify` runs stay local: their log IS the
  // evidence, and a throwaway workspace must not reach the dashboard.
  if (logged && !isVerifyRun) {
    try {
      await recordLifecycleMilestone(velarDir, 'first_real_decision', { tenantId: config?.orgId, projectName })
      if (config) {
        const envelope = buildActionEnvelope({
          tenantId: config.orgId,
          velarDir,
          projectName,
          agentName,
          agentVersion: classified.cursorVersion ?? null,
          operation: decidedOperation,
          matchedRuleId: ruleId,
          riskLevel,
          decision,
          approvalMethod: 'none',
          requestedAt: hookStartedAt,
          durationMs: now() - hookStartedAt,
          resultStatus: 'decided',
        })
        reportEvent(velarDir, envelope, { warn, startSender: options.startSender })
      }
    } catch {
      // Reporting is best effort; the local log already holds the record.
    }
  }

  return allow ? 0 : 2
}
