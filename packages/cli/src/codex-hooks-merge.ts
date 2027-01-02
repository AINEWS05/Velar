import fs from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { vendorCli, buildHookInvocation } from './vendor'
import { ensureObservingHook, ensureTurnEndHook, removeMatchingHooks } from './settings-merge'
import { notFromHere, type FoundHook } from './hook-trust'
import { proveReceipt, readInstallReceipt, writeInstallReceipt, type InstallReceipt, CODEX_RECEIPT_FILE_NAME } from './install-receipt'
import { ownCliVersion } from './cli-version'
import { buildCodexGuardedHookCommand, buildPlainHookCommand, buildQuietHookCommand } from './hook-launch'
import { codexSupportsOnFailure, detectCodexVersion } from './codex-version'
import { summaryIsOn } from './turn-setting'

const VELAR_CODEX_HOOK_SUFFIX = 'hook codex-pre-tool-use'
/** The launch-guarded form (fix/codex-deny-protocol) has `|| { … }` after the subcommand, the one for PowerShell `; …`. */
const VELAR_CODEX_HOOK_PATTERN = /(^|[\s"])hook codex-pre-tool-use(\s*$|\s*\|\||\s*;)/

function isVelarCodexCommand(command: string): boolean {
  return command.trim().endsWith(VELAR_CODEX_HOOK_SUFFIX) || VELAR_CODEX_HOOK_PATTERN.test(command)
}

export function isVelarCodexHookHandler(handler: unknown): boolean {
  if (!handler || typeof handler !== 'object') return false
  const h = handler as Record<string, unknown>
  const command = typeof h.command === 'string' ? h.command : ''
  const commandWindows = typeof h.commandWindows === 'string' ? h.commandWindows : ''
  return isVelarCodexCommand(command) || isVelarCodexCommand(commandWindows)
}

/** The hook after a command, for keys and passwords in its output (0.7.0, output-hiding.ts). It stops nothing. Codex asks for the trust of each hook, so this one can be trusted or not by itself. */
const VELAR_CODEX_POST_HOOK_SUFFIX = 'hook codex-post-tool-use'
const CODEX_POST_EVENT = 'PostToolUse'
const isVelarCodexPostCommand = (command: unknown): boolean => typeof command === 'string' && command.trim().endsWith(VELAR_CODEX_POST_HOOK_SUFFIX)
export function isVelarCodexPostHookHandler(handler: unknown): boolean {
  const h = handler as Record<string, unknown> | null
  return !!h && typeof h === 'object' && (isVelarCodexPostCommand(h.command) || isVelarCodexPostCommand(h.commandWindows))
}

/** The hook at the end of a reply (0.8.0, commands/hook-turn-end.ts). It can be trusted or not by itself, like the one above. */
const VELAR_CODEX_TURN_END_RE = /\bhook codex-turn-end(?: 2>(?:\/dev\/null|\$null))?(?: \|\| exit 0|; exit 0)?$/
const isVelarCodexTurnEndCommand = (command: unknown): boolean => typeof command === 'string' && VELAR_CODEX_TURN_END_RE.test(command.trim())
export function isVelarCodexTurnEndHookHandler(handler: unknown): boolean {
  const h = handler as Record<string, unknown> | null
  return !!h && typeof h === 'object' && (isVelarCodexTurnEndCommand(h.command) || isVelarCodexTurnEndCommand(h.commandWindows))
}

/** Velar's handlers before an operation in this project's hooks.json. Empty too when the file cannot be read. */
function velarCodexHandlers(cwd: string): Array<Record<string, unknown>> {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(cwd, '.codex', 'hooks.json'), 'utf8')) as { hooks?: { PreToolUse?: unknown } } | null
    const groups = parsed?.hooks?.PreToolUse
    return (Array.isArray(groups) ? groups : []).flatMap((g): unknown[] => (Array.isArray(g?.hooks) ? g.hooks : [])).filter(isVelarCodexHookHandler) as Array<Record<string, unknown>>
  } catch {
    return []
  }
}
export const hasCodexHook = (cwd: string): boolean => velarCodexHandlers(cwd).length > 0

/** What to run to test Codex's hook; nothing without a receipt, or when hooks.json does not run the command of the receipt. */
export function codexTarget(cwd: string): FoundHook {
  const velarDir = path.join(cwd, '.velar')
  const receipt = readInstallReceipt(velarDir, CODEX_RECEIPT_FILE_NAME)
  if (!receipt || !velarCodexHandlers(cwd).some((h) => h.command === receipt.hookCommand)) return { target: null, why: null }
  const proof = proveReceipt(velarDir, receipt, CODEX_RECEIPT_FILE_NAME)
  return proof.ok ? { target: proof.target, why: null } : { target: null, why: notFromHere(proof.why, 'velar init --target codex') }
}

/** Removes every handler of Velar from a Codex hooks.json object — shared by runCodexInit's exact-match check style and runUninstall. */
export function removeVelarCodexHooks(settings: Record<string, unknown>): { settings: Record<string, unknown>; removed: boolean } {
  return removeMatchingHooks(settings, (h) => isVelarCodexHookHandler(h) || isVelarCodexPostHookHandler(h) || isVelarCodexTurnEndHookHandler(h))
}

function timestampForFilename(): string {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

function readJsonObjectIfValid(filePath: string): { raw: string; parsed: Record<string, unknown> } | null {
  if (!fs.existsSync(filePath)) return null
  const raw = fs.readFileSync(filePath, 'utf8')
  let parsed: unknown
  try {
    parsed = raw.trim() === '' ? {} : JSON.parse(raw)
  } catch {
    throw new Error(
      `既存の ${filePath} が有効なJSONではありません。破壊を避けるため変更していません。` +
        `手動で修正してから再度 velar codex-init を実行してください。`,
    )
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`既存の ${filePath} はJSONオブジェクトではありません。変更していません。`)
  }
  return { raw, parsed: parsed as Record<string, unknown> }
}

export interface CodexInitResult {
  /** .codex/hooks.json — where the hook is written. Project-local; requires Codex's own hook-trust review (or `--dangerously-bypass-hook-trust`) before it actually runs — velar codex-init cannot grant that trust itself. */
  hooksPath: string
  velarDir: string
  created: boolean
  alreadyInstalled: boolean
  upgraded: boolean
  backupPath?: string
  hookCommand: string
  vendorEntryPath: string
  receiptPath: string
  /** The installed Codex; null = could not be read. */
  codexVersion: string | null
  /** `onFailure: "block"` was written (Codex 0.173.0 or later). */
  onFailure: boolean
  /** The hook before an operation is as it was, so Codex goes on running it, whatever was done to the others. */
  gateUnchanged: boolean
}

/**
 * Seconds. Written only together with `onFailure: "block"`: without it Codex
 * runs the operation when the time is up, so an older Codex keeps its default
 * of 600. The field is `timeout`; `timeoutSec`, which Velar wrote until
 * 2026-12-25, is ignored.
 */
export const CODEX_HOOK_TIMEOUT = 15

/**
 * Installs (or verifies/upgrades) the Velar PreToolUse hook in a project's
 * `.codex/hooks.json`.
 *
 * Capability scope: Codex 0.179.0 enforced this hook's deny for Bash,
 * apply_patch and MCP calls on Linux (2026-12-25); Codex 0.144.6 ran Bash
 * anyway on Windows — see docs/design/codex-hook-verification.md. Both lines,
 * `command` for macOS and Linux and `commandWindows` for PowerShell, carry a
 * launch guard (hook-launch.ts), so a hook that cannot start still denies.
 * `onFailure: "block"` (Codex 0.173.0+, codex-version.ts) also covers a hook
 * that takes too long.
 *
 * Guarantees mirror settings-merge.ts's runInit: never touches unrelated
 * hook events or handlers in hooks.json, idempotent, self-healing across
 * versions, always backs up before modifying an existing file, refuses to
 * touch invalid JSON, writes its own receipt
 * (.velar/codex-install-receipt.json) separate from Claude's.
 */
export function runCodexInit(cwd: string, options: { vendorBaseDir?: string; vendorCliRoot?: string; codexVersion?: string | null } = {}): CodexInitResult {
  const codexDir = path.join(cwd, '.codex')
  const hooksPath = path.join(codexDir, 'hooks.json')
  const velarDir = path.join(cwd, '.velar')

  fs.mkdirSync(codexDir, { recursive: true })
  fs.mkdirSync(velarDir, { recursive: true })

  const vendorResult = vendorCli({ vendorBaseDir: options.vendorBaseDir, cliRoot: options.vendorCliRoot })
  const { entryPath: vendorEntryPath, entryFingerprint } = vendorResult
  const invocation = buildHookInvocation(vendorEntryPath, 'codex-pre-tool-use')
  // `command` is run by sh on macOS and Linux, `commandWindows` by PowerShell (hook-launch.ts).
  const hookCommand = buildCodexGuardedHookCommand(invocation.executable, vendorEntryPath)
  const hookCommandWindows = buildCodexGuardedHookCommand(invocation.executable, vendorEntryPath, 'powershell')

  function writeReceipt(changed: boolean, backupPath?: string): string {
    const receipt: InstallReceipt = {
      schemaVersion: 1,
      cliVersion: ownCliVersion(),
      installedAt: new Date().toISOString(),
      vendorRoot: vendorResult.vendorRoot,
      vendorEntryPath,
      vendorEntryFingerprint: entryFingerprint,
      hookExecutable: invocation.executable,
      hookArgs: invocation.args,
      hookCommand,
      settingsPath: hooksPath,
      backupPath,
      // Codex asks for its trust again after any change of the entry, not only of the command.
      ...(changed ? { hookSince: new Date().toISOString() } : {}),
    }
    return writeInstallReceipt(velarDir, receipt, CODEX_RECEIPT_FILE_NAME)
  }

  const codexVersion = options.codexVersion !== undefined ? options.codexVersion : detectCodexVersion()
  // Version not known (`codex` is not on PATH here): what was written for a version that was known stays.
  const onFailure = codexVersion === null ? velarCodexHandlers(cwd).some((h) => h.onFailure === 'block') : codexSupportsOnFailure(codexVersion)
  const common = { hooksPath, velarDir, hookCommand, vendorEntryPath, codexVersion, onFailure }

  const existing = readJsonObjectIfValid(hooksPath)
  const fileExisted = existing !== null
  const settings: Record<string, unknown> = existing?.parsed ?? {}

  const existingHooks =
    settings.hooks && typeof settings.hooks === 'object' && !Array.isArray(settings.hooks) ? (settings.hooks as Record<string, unknown>) : {}
  const hooks: Record<string, unknown> = { ...existingHooks }
  const after = (form: 'bash' | 'powershell') => buildPlainHookCommand(invocation.executable, vendorEntryPath, 'codex-post-tool-use', form)
  const postChanged = ensureObservingHook(hooks, CODEX_POST_EVENT, 'Bash', { type: 'command', command: after('bash'), commandWindows: after('powershell'), timeout: CODEX_HOOK_TIMEOUT }, isVelarCodexPostCommand)
  const atEnd = (form: 'bash' | 'powershell') => buildQuietHookCommand(invocation.executable, vendorEntryPath, 'codex-turn-end', form)
  const turnEnd = { type: 'command', command: atEnd('bash'), commandWindows: atEnd('powershell') }
  const endChanged = ensureTurnEndHook(hooks, summaryIsOn(cwd) ? turnEnd : null, isVelarCodexTurnEndCommand)
  const preToolUse = Array.isArray(hooks.PreToolUse) ? [...(hooks.PreToolUse as unknown[])] : []

  const existingGroupIndex = preToolUse.findIndex((group) => {
    if (!group || typeof group !== 'object') return false
    const handlerList = (group as Record<string, unknown>).hooks
    if (!Array.isArray(handlerList)) return false
    return handlerList.some(isVelarCodexHookHandler)
  })

  const handlerEntry = { type: 'command', command: hookCommand, commandWindows: hookCommandWindows, ...(onFailure ? { timeout: CODEX_HOOK_TIMEOUT, onFailure: 'block' } : {}) }

  if (existingGroupIndex !== -1) {
    const group = preToolUse[existingGroupIndex] as Record<string, unknown>
    const handlerList = group.hooks as Array<Record<string, unknown>>
    const alreadyExact = handlerList.some((h) => isDeepStrictEqual(h, handlerEntry))

    if (alreadyExact && !postChanged && !endChanged) {
      const receiptPath = writeReceipt(false)
      return { ...common, gateUnchanged: true, created: !fileExisted, alreadyInstalled: true, upgraded: false, receiptPath }
    }

    let backupPath: string | undefined
    if (fileExisted && existing) {
      backupPath = path.join(codexDir, `hooks.json.velar-backup-${timestampForFilename()}`)
      fs.writeFileSync(backupPath, existing.raw, 'utf8')
    }

    const updatedGroup = {
      ...group,
      hooks: handlerList.map((h) => (isVelarCodexHookHandler(h) ? handlerEntry : h)),
    }
    preToolUse[existingGroupIndex] = updatedGroup
    hooks.PreToolUse = preToolUse
    settings.hooks = hooks
    fs.writeFileSync(hooksPath, JSON.stringify(settings, null, 2) + '\n', 'utf8')
    // Codex asks for its trust hook by hook: only a change of this one takes it out of effect.
    const receiptPath = writeReceipt(!alreadyExact, backupPath)

    return { ...common, gateUnchanged: alreadyExact, created: !fileExisted, alreadyInstalled: false, upgraded: true, backupPath, receiptPath }
  }

  let backupPath: string | undefined
  if (fileExisted && existing) {
    backupPath = path.join(codexDir, `hooks.json.velar-backup-${timestampForFilename()}`)
    fs.writeFileSync(backupPath, existing.raw, 'utf8')
  }

  preToolUse.push({ matcher: '*', hooks: [handlerEntry] })
  hooks.PreToolUse = preToolUse
  settings.hooks = hooks
  fs.writeFileSync(hooksPath, JSON.stringify(settings, null, 2) + '\n', 'utf8')
  const receiptPath = writeReceipt(true, backupPath)

  return { ...common, gateUnchanged: false, created: !fileExisted, alreadyInstalled: false, upgraded: false, backupPath, receiptPath }
}
