import fs from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { vendorCli, buildHookInvocation } from './vendor'
import { ensureObservingHook, removeMatchingHooks } from './settings-merge'
import { writeInstallReceipt, type InstallReceipt, CODEX_RECEIPT_FILE_NAME } from './install-receipt'
import { ownCliVersion } from './cli-version'
import { buildCodexGuardedHookCommand } from './hook-launch'
import { codexDenyJson } from './codex-deny'
import { codexSupportsOnFailure, detectCodexVersion } from './codex-version'

const VELAR_CODEX_HOOK_SUFFIX = 'hook codex-pre-tool-use'
/** The launch-guarded form (fix/codex-deny-protocol) has `|| { … }` after the subcommand. */
const VELAR_CODEX_HOOK_PATTERN = /(^|[\s"])hook codex-pre-tool-use(\s*$|\s*\|\|)/

function isVelarCodexCommand(command: string): boolean {
  return command.trim().endsWith(VELAR_CODEX_HOOK_SUFFIX) || VELAR_CODEX_HOOK_PATTERN.test(command)
}

/** The deny the launch guard prints when Velar could not start or crashed (same shape as codex-deny.ts). */
export const CODEX_LAUNCH_FAILURE_DENY_JSON = codexDenyJson('Velar hook could not start in this environment, or gave no answer in time, so this operation is blocked. Run velar init --target codex again in this environment.')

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

/** Removes every handler of Velar from a Codex hooks.json object — shared by runCodexInit's exact-match check style and runUninstall. */
export function removeVelarCodexHooks(settings: Record<string, unknown>): { settings: Record<string, unknown>; removed: boolean } {
  return removeMatchingHooks(settings, (h) => isVelarCodexHookHandler(h) || isVelarCodexPostHookHandler(h))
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
 * anyway, and Windows is not measured — see
 * docs/design/codex-hook-verification.md. `command` carries a launch guard
 * (hook-launch.ts) so a hook that cannot start still denies on macOS/Linux;
 * `commandWindows` is the plain call. `onFailure: "block"` (Codex 0.173.0+,
 * codex-version.ts) also covers a hook that takes too long.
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
  // command (macOS/Linux, run by sh): launch-guarded. commandWindows: the plain call — Codex's docs do not
  // say which shell runs hooks on Windows, so no shell syntax is added there (not measured on Windows).
  const hookCommand = buildCodexGuardedHookCommand(invocation.executable, vendorEntryPath, CODEX_LAUNCH_FAILURE_DENY_JSON)
  const hookCommandWindows = invocation.command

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
  const after = buildHookInvocation(vendorEntryPath, 'codex-post-tool-use').command
  const postChanged = ensureObservingHook(hooks, CODEX_POST_EVENT, 'Bash', { type: 'command', command: after, commandWindows: after, timeout: CODEX_HOOK_TIMEOUT }, isVelarCodexPostCommand)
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

    if (alreadyExact && !postChanged) {
      const receiptPath = writeReceipt(false)
      return { ...common, created: !fileExisted, alreadyInstalled: true, upgraded: false, receiptPath }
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
    const receiptPath = writeReceipt(true, backupPath)

    return { ...common, created: !fileExisted, alreadyInstalled: false, upgraded: true, backupPath, receiptPath }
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

  return { ...common, created: !fileExisted, alreadyInstalled: false, upgraded: false, backupPath, receiptPath }
}
