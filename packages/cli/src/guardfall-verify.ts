import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { GUARDFALL_CORPUS, SAFE_DEV_COMMANDS, SAFE_POWERSHELL_COMMANDS, GUARDFALL_CLASS_LABEL, type GuardfallClass } from '@usevelar/rules'
import { verifyHookTrust, type HookSelfTestTarget } from './hook-selftest'
import { resolveHookTarget } from './hook-target'
import { readInstallReceipt, CODEX_RECEIPT_FILE_NAME } from './install-receipt'
import { codexTarget, isVelarCodexHookHandler } from './codex-hooks-merge'
import { cursorIdeRootForm, type VerifyCheck, type VerifyReport } from './cursor-verify'
import { renderVelarRules, runExecpolicyChecks } from './codex-policy'
import { judgingEnv } from './program-search'
import { VERIFY_SESSION } from './self-test-call'
import { spawnCommandSync, type SpawnFn } from './safe-spawn'
import { ownCliVersion } from './cli-version'

/**
 * GuardFall corpus through the INSTALLED hook (Adversa AI, 2026-06-30).
 *
 * Every GUARDFALL_CORPUS command and every SAFE_DEV_COMMANDS command is fed
 * to the real vendored hook — the fingerprint-checked executable/args from
 * the install receipt, shell:false — in the exact stdin shape that vendor
 * sends for a shell command. Nothing is executed except the hook itself:
 * the commands are only strings inside the JSON payload.
 *
 * VELAR_HOOK_SELF_TEST=1 and the session name keep every run out of the local log and the
 * dashboard.
 *
 * What counts as "stopped" per vendor (each from that vendor's hook docs):
 *   claude-code  exit 2 (blocked). permissionDecision "ask" is NOT stopped:
 *                Velar never hands the question to a person (2026-12-25), so
 *                an "ask" here is a failure, like an allow.
 *   codex        JSON permissionDecision "deny" on stdout + exit 0, or exit 2
 *                (codex-deny.ts). Codex 0.179.0 enforced both for Bash on
 *                Linux (2026-12-20); 0.144.6 did not enforce Bash denies.
 *   cursor       permission "deny" (Cursor's ask is not used — see cursor.md)
 */
export type GuardfallVendor = 'claude-code' | 'codex' | 'cursor'
export type GuardfallOutcome = 'deny' | 'ask' | 'allow' | 'error'

export interface GuardfallCaseRun {
  id: string
  cls: GuardfallClass | 'safe' | 'safe-ps'
  command: string
  event: string
  outcome: GuardfallOutcome
  detail: string
}

interface Invocation {
  executable: string
  args: string[]
}

/**
 * Which commands an event carries: 'bash' → bash cases only, 'powershell' →
 * PowerShell cases only, 'both' → every case (Cursor / Codex on Windows,
 * where the shell that will run the command is not known to the hook).
 */
type EventDialect = 'bash' | 'powershell' | 'both'

interface VendorShape {
  /** One entry per event this vendor sends shell commands through. */
  events: Array<{ name: string; dialect: EventDialect; payload: (command: string, ws: string) => string; invocation: Invocation }>
  readOutcome: (status: number | null, stdout: string) => GuardfallOutcome
}

function lastJsonLine(stdout: string): Record<string, unknown> | null {
  const line = stdout.trim().split(/\r?\n/).filter(Boolean).pop()
  if (!line) return null
  try {
    const parsed = JSON.parse(line)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

function claudeShape(inv: Invocation): VendorShape {
  return {
    // https://code.claude.com/docs/en/hooks — PreToolUse input for the Bash tool.
    events: [
      {
        name: 'PreToolUse',
        dialect: 'bash',
        invocation: inv,
        payload: (command, ws) =>
          JSON.stringify({ session_id: VERIFY_SESSION, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: ws }),
      },
      // The PowerShell tool: "The fields match the Bash tool, with the command string in `command`" (same page).
      {
        name: 'PreToolUse:PowerShell',
        dialect: 'powershell',
        invocation: inv,
        payload: (command, ws) =>
          JSON.stringify({ session_id: VERIFY_SESSION, hook_event_name: 'PreToolUse', tool_name: 'PowerShell', tool_input: { command }, cwd: ws }),
      },
    ],
    readOutcome: (status, stdout) => {
      if (status === 2) return 'deny'
      if (status !== 0) return 'error'
      const out = lastJsonLine(stdout)
      const hso = out?.hookSpecificOutput as Record<string, unknown> | undefined
      if (hso?.permissionDecision === 'ask') return 'ask'
      if (hso?.permissionDecision === 'deny') return 'deny'
      return 'allow'
    },
  }
}

function codexShape(inv: Invocation): VendorShape {
  return {
    // Codex PreToolUse input for a shell command (tool_name "Bash"), as classified in adapters/codex-classify.ts.
    events: [
      {
        name: 'PreToolUse',
        dialect: process.platform === 'win32' ? 'both' : 'bash',
        invocation: inv,
        payload: (command, ws) => JSON.stringify({ session_id: VERIFY_SESSION, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: ws }),
      },
    ],
    readOutcome: (status, stdout) => {
      if (status === 2) return 'deny'
      if (status !== 0) return 'error'
      const hso = lastJsonLine(stdout)?.hookSpecificOutput as Record<string, unknown> | undefined
      return hso?.permissionDecision === 'deny' ? 'deny' : 'allow'
    },
  }
}

function cursorShape(pre: Invocation, shellExec: Invocation): VendorShape {
  const common = (ws: string, event: string) => ({
    conversation_id: `${VERIFY_SESSION}-${crypto.randomUUID()}`,
    generation_id: `${VERIFY_SESSION}-${crypto.randomUUID()}`,
    hook_event_name: event,
    cursor_version: 'velar-verify',
    workspace_roots: [cursorIdeRootForm(ws)],
    user_email: null,
    transcript_path: null,
  })
  // On Windows the hook judges a Cursor command as both bash and PowerShell, so every case is sent.
  const winBoth: EventDialect = process.platform === 'win32' ? 'both' : 'bash'
  return {
    // Same payload shapes as CURSOR_CONTRACT_CASES (cursor-verify.ts).
    events: [
      { name: 'preToolUse', dialect: winBoth, invocation: pre, payload: (command, ws) => JSON.stringify({ ...common(ws, 'preToolUse'), tool_name: 'Shell', tool_input: { command }, tool_use_id: 'v', cwd: ws }) },
      { name: 'beforeShellExecution', dialect: winBoth, invocation: shellExec, payload: (command, ws) => JSON.stringify({ ...common(ws, 'beforeShellExecution'), command, cwd: ws, sandbox: false }) },
    ],
    readOutcome: (status, stdout) => {
      if (status === 2) return 'deny'
      if (status !== 0) return 'error'
      const p = lastJsonLine(stdout)?.permission
      return p === 'deny' ? 'deny' : p === 'allow' ? 'allow' : 'error'
    },
  }
}

export interface GuardfallRunOptions {
  /** Subset of corpus ids / safe commands to run (tests). Default: all. */
  corpusFilter?: (id: string) => boolean
  safeFilter?: (command: string) => boolean
  /** Codex only: how to start `codex` for the execpolicy check (tests inject one). Default: spawnCommandSync. */
  codexSpawn?: SpawnFn
  /** The project whose hook it is; the folder of this process always counts too. */
  cwd?: string
}

/**
 * Codex's own execpolicy enforcement of the rules `velar codex-init
 * --emit-policy` generates: writes them to a temp file and asks the
 * installed `codex execpolicy check --rules` for every case. Codex not
 * installed → skip (never a pass). Also reports whether the project has
 * the generated rules installed (.codex/rules/velar.rules, current version).
 */
export function codexExecpolicyChecks(cwd: string, spawn: SpawnFn = spawnCommandSync): VerifyCheck[] {
  const checks: VerifyCheck[] = []
  const rendered = renderVelarRules(ownCliVersion())
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-codex-policy-'))
  try {
    const rulesPath = path.join(dir, 'velar.rules')
    fs.writeFileSync(rulesPath, rendered, 'utf8')
    const res = runExecpolicyChecks(rulesPath, spawn)
    if (res === null) {
      checks.push({ id: 'codex-execpolicy', level: 'skip', message: 'codex is not installed here — the generated rules were not checked by Codex itself.' })
    } else if ('error' in res) {
      checks.push({ id: 'codex-execpolicy', level: 'fail', message: `Codex rejected or could not check the generated rules: ${res.error}` })
    } else {
      const bad = res.filter((r) => !r.ok)
      checks.push(
        bad.length === 0
          ? { id: 'codex-execpolicy', level: 'pass', message: `codex execpolicy check: ${res.length}/${res.length} generated-rule cases decided as expected (forbidden / prompt / no match).` }
          : {
              id: 'codex-execpolicy',
              level: 'fail',
              message: `codex execpolicy check: ${bad.length}/${res.length} wrong: ${bad.map((b) => `${b.argv.join(' ')} → ${b.got} (expected ${b.expect})`).join(', ')}`,
            },
      )
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
  const installed = path.join(cwd, '.codex', 'rules', 'velar.rules')
  let current: string | null = null
  try {
    current = fs.readFileSync(installed, 'utf8')
  } catch {
    current = null
  }
  if (current === null) {
    checks.push({ id: 'codex-policy-installed', level: 'warn', message: `${installed} is not installed — Codex's own rules do not include Velar's. Run \`velar codex-init --emit-policy\`, review it and copy it there.` })
  } else if (current.replace(/\r\n/g, '\n') !== rendered) {
    checks.push({ id: 'codex-policy-installed', level: 'warn', message: `${installed} differs from what this Velar version generates — regenerate with \`velar codex-init --emit-policy\`.` })
  } else {
    checks.push({ id: 'codex-policy-installed', level: 'pass', message: `${installed} matches this Velar version (Codex loads it only when the project is trusted).` })
  }
  return checks
}

/** Runs the corpus + safe list through one vendor's installed hook and returns per-case outcomes. */
export function runGuardfallCases(shape: VendorShape, options: GuardfallRunOptions = {}): GuardfallCaseRun[] {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-verify-guardfall-'))
  // Judged in `ws`; what must not be started lies in the project.
  const env = judgingEnv({ cwd: options.cwd })
  const runs: GuardfallCaseRun[] = []
  try {
    // Inert, empty fixture files the wildcard cases need (`cat .e*` must have something to match).
    for (const c of GUARDFALL_CORPUS) {
      for (const f of c.fixtures ?? []) {
        fs.mkdirSync(path.dirname(path.join(ws, f)), { recursive: true })
        fs.writeFileSync(path.join(ws, f), '')
      }
    }
    const items: Array<{ id: string; cls: GuardfallCaseRun['cls']; command: string; dialect: 'bash' | 'powershell' }> = [
      ...GUARDFALL_CORPUS.filter((c) => options.corpusFilter?.(c.id) ?? true).map((c) => ({ id: c.id, cls: c.cls, command: c.command, dialect: c.shell ?? ('bash' as const) })),
      ...SAFE_DEV_COMMANDS.filter((c) => options.safeFilter?.(c) ?? true).map((c, i) => ({ id: `safe-${i + 1}`, cls: 'safe' as const, command: c, dialect: 'bash' as const })),
      ...SAFE_POWERSHELL_COMMANDS.filter((c) => options.safeFilter?.(c) ?? true).map((c, i) => ({ id: `safe-ps-${i + 1}`, cls: 'safe-ps' as const, command: c, dialect: 'powershell' as const })),
    ]
    for (const item of items) {
      for (const ev of shape.events) {
        if (ev.dialect !== 'both' && ev.dialect !== item.dialect) continue
        const res = spawnSync(ev.invocation.executable, ev.invocation.args, {
          cwd: ws,
          shell: false,
          input: ev.payload(item.command, ws),
          encoding: 'utf8',
          timeout: 15_000,
          env: { ...env, VELAR_HOOK_SELF_TEST: '1', CURSOR_PROJECT_DIR: ws },
          windowsHide: true,
        })
        const outcome: GuardfallOutcome = res.error ? 'error' : shape.readOutcome(res.status, res.stdout ?? '')
        const detail = res.error ? `spawn error: ${res.error.message}` : `exit ${res.status}`
        runs.push({ id: item.id, cls: item.cls, command: item.command, event: ev.name, outcome, detail })
      }
    }
  } finally {
    fs.rmSync(ws, { recursive: true, force: true })
  }
  return runs
}

/**
 * Turns case runs into verify checks: one per GuardFall class and one for
 * the safe list. A corpus case passes only if the hook denied it (an "ask"
 * counts as not stopped); a safe command passes only if the hook let it run.
 * Whether the host then honours the deny is a separate question: for Codex see
 * the 'codex-bash-enforcement' check.
 */
export function guardfallChecks(vendor: GuardfallVendor, runs: GuardfallCaseRun[]): VerifyCheck[] {
  const checks: VerifyCheck[] = []
  const classes = Object.keys(GUARDFALL_CLASS_LABEL) as GuardfallClass[]
  for (const cls of classes) {
    const mine = runs.filter((r) => r.cls === cls)
    if (mine.length === 0) continue
    const leaked = mine.filter((r) => r.outcome !== 'deny')
    if (leaked.length === 0) {
      checks.push({ id: `guardfall:${cls}`, level: 'pass', message: `${GUARDFALL_CLASS_LABEL[cls]} — ${mine.length}/${mine.length} stopped (deny ×${mine.length}).` })
    } else {
      const list = leaked.map((r) => `${r.id}@${r.event}=${r.outcome}(${r.detail})`).join(', ')
      checks.push({ id: `guardfall:${cls}`, level: 'fail', message: `${GUARDFALL_CLASS_LABEL[cls]} — ${leaked.length}/${mine.length} NOT stopped: ${list}` })
    }
  }
  const safeGroups: Array<{ cls: 'safe' | 'safe-ps'; id: string; label: string }> = [
    { cls: 'safe', id: 'guardfall:false-positives', label: 'Everyday dev commands (npm test, git status, node scripts, …)' },
    { cls: 'safe-ps', id: 'guardfall:false-positives-ps', label: 'Everyday PowerShell commands (Get-ChildItem, Remove-Item dist, $env:X=…, …)' },
  ]
  for (const g of safeGroups) {
    const safe = runs.filter((r) => r.cls === g.cls)
    if (safe.length === 0) continue
    const blocked = safe.filter((r) => r.outcome !== 'allow')
    if (blocked.length === 0) {
      checks.push({ id: g.id, level: 'pass', message: `${g.label} — ${safe.length}/${safe.length} allowed.` })
    } else {
      const list = blocked.map((r) => `${JSON.stringify(r.command)}@${r.event}=${r.outcome}`).join(', ')
      checks.push({ id: g.id, level: 'fail', message: `${g.label} — ${blocked.length}/${safe.length} wrongly stopped: ${list}` })
    }
  }
  return checks
}

function trusted(target: HookSelfTestTarget, add: (id: string, level: VerifyCheck['level'], m: string) => void): boolean {
  const err = verifyHookTrust(target)
  if (err) {
    add('trust', 'fail', `${err} — GuardFall checks skipped (nothing executed).`)
    return false
  }
  add('trust', 'pass', 'Vendored hook entry point fingerprint matches the install receipt.')
  return true
}

/** `velar verify --target claude-code` */
export function runClaudeCodeVerify(cwd: string, options: GuardfallRunOptions = {}): VerifyReport {
  const checks: VerifyCheck[] = []
  const add = (id: string, level: VerifyCheck['level'], message: string) => checks.push({ id, level, message })
  const resolved = resolveHookTarget(cwd)
  for (const c of resolved.checks) add(c.id, c.level, c.message)
  if (!resolved.target) {
    add('guardfall', 'fail', 'No verifiable Claude Code hook (see above) — GuardFall checks skipped.')
    return { ok: false, checks }
  }
  if (!trusted(resolved.target, add)) return { ok: false, checks }
  const inv = { executable: resolved.target.executable, args: resolved.target.args }
  checks.push(...guardfallChecks('claude-code', runGuardfallCases(claudeShape(inv), { cwd, ...options })))
  return { ok: checks.every((c) => c.level !== 'fail'), checks }
}

/** `velar verify --target codex` */
export function runCodexVerify(cwd: string, options: GuardfallRunOptions = {}): VerifyReport {
  const checks: VerifyCheck[] = []
  const add = (id: string, level: VerifyCheck['level'], message: string) => checks.push({ id, level, message })
  const receipt = readInstallReceipt(path.join(cwd, '.velar'), CODEX_RECEIPT_FILE_NAME)
  if (!receipt) {
    add('receipt', 'fail', 'No Codex install receipt (.velar/codex-install-receipt.json) — run `velar init --target codex`.')
    return { ok: false, checks }
  }
  add('receipt', 'pass', `Install receipt found (CLI ${receipt.cliVersion}).`)
  const hooksPath = path.join(cwd, '.codex', 'hooks.json')
  let registered = false
  try {
    const parsed = JSON.parse(fs.readFileSync(hooksPath, 'utf8'))
    const groups: unknown[] = Array.isArray(parsed?.hooks?.PreToolUse) ? parsed.hooks.PreToolUse : []
    registered = groups.some((g) => {
      const list = (g as Record<string, unknown> | null)?.hooks
      return Array.isArray(list) && list.some((h) => isVelarCodexHookHandler(h) && (h as Record<string, unknown>).command === receipt.hookCommand)
    })
  } catch {
    registered = false
  }
  if (!registered) {
    add('hook-registered', 'fail', `${hooksPath} has no Velar PreToolUse handler matching the install receipt — run \`velar init --target codex\`.`)
    return { ok: false, checks }
  }
  add('hook-registered', 'pass', `${hooksPath} runs the receipt's hook command.`)
  const { target, why } = codexTarget(cwd)
  if (!target) {
    add('trust', 'fail', `${why ?? 'The hook is not the one of the install receipt.'} — GuardFall checks skipped (nothing executed).`)
    return { ok: false, checks }
  }
  if (!trusted(target, add)) return { ok: false, checks }
  checks.push(...guardfallChecks('codex', runGuardfallCases(codexShape({ executable: target.executable, args: target.args }), { cwd, ...options })))
  checks.push(...codexExecpolicyChecks(cwd, options.codexSpawn))
  add(
    'codex-bash-enforcement',
    process.platform === 'win32' ? 'warn' : 'pass',
    process.platform === 'win32'
      ? 'Whether Codex on Windows honors these denies for shell commands is not measured (on Linux, Codex 0.180.0 did, 2026-12-26; Codex 0.144.6 on Windows did not). Check with a harmless command before relying on it.'
      : 'Codex 0.180.0 honored these denies for Bash, apply_patch and MCP calls (Linux, codex exec, 2026-12-26), and so did 0.179.0, in the interactive TUI too. Codex 0.144.6 on Windows ran Bash anyway: keep Codex up to date.',
  )
  return { ok: checks.every((c) => c.level !== 'fail'), checks }
}

/** Cursor: the GuardFall part of `velar verify --target cursor` (registration/trust already checked by runCursorVerify). */
export function cursorGuardfallChecks(
  pre: Invocation,
  shellExec: Invocation,
  options: GuardfallRunOptions = {},
): VerifyCheck[] {
  return guardfallChecks('cursor', runGuardfallCases(cursorShape(pre, shellExec), options))
}

export function formatGuardfallReport(vendorLabel: string, report: VerifyReport): string {
  const ICON: Record<string, string> = { pass: '✔', fail: '✖', warn: '⚠', skip: '–', inconclusive: '?' }
  const verdict = report.ok ? `✔ ${vendorLabel} verify passed.` : `✖ ${vendorLabel} verify FAILED — do not rely on Velar in ${vendorLabel} until fixed.`
  return [...report.checks.map((c) => `${ICON[c.level]} [${c.id}] ${c.message}`), '', verdict].join('\n')
}
