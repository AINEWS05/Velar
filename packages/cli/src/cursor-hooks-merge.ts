import { VELAR_SCOPE_SRC } from './package-name'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { addMark, notFromHere, proveLaunch, signLaunch, type LaunchClaim } from './hook-trust'
import { vendorCli, buildCursorHookInvocation, type HookInvocation } from './vendor'
import { ownCliVersion } from './cli-version'
import { CURSOR_GATED_EVENTS, type CursorGatedEvent } from './adapters/cursor-classify'

/**
 * `velar init --target cursor` — writes Velar's entries into Cursor's
 * hooks.json (format: https://cursor.com/docs/agent/hooks — `version: 1`,
 * `hooks: { <event>: [{ command, timeout, failClosed, matcher? }] }`).
 *
 * Guarantees:
 *  - never overwrites: other tools' entries (same event or other events)
 *    and any other top-level keys are preserved; only Velar's own entries
 *    are added/replaced.
 *  - refuses to touch invalid JSON, a non-object, or a `version` other than 1.
 *  - backs up the pre-Velar file once (the FIRST install's original is kept
 *    across re-installs/upgrades) and records it in a receipt, so
 *    `velar uninstall` can restore it byte-for-byte.
 *  - every Velar entry has `failClosed: true` + an explicit `timeout`:
 *    Velar crashing, hanging, or being uninstalled out from under Cursor
 *    denies instead of silently allowing (Cursor's default is fail-open).
 */

export type CursorScope = 'project' | 'user'

/** Seconds. Cursor's own default is unstated ("platform default"); Velar sets it explicitly. Must stay well above CURSOR_REPORT_BUDGET_MS. */
export const CURSOR_HOOK_TIMEOUT_SEC = 10

export interface CursorInstallReceipt {
  schemaVersion: 1
  adapter: 'cursor'
  scope: CursorScope
  cliVersion: string
  installedAt: string
  hooksPath: string
  vendorRoot: string
  vendorEntryPath: string
  vendorEntryFingerprint: string
  /** sha256 over every vendored file at install time (absent in receipts written before 2026-11-29). */
  vendorContentHash?: string
  hookExecutable: string
  /** Exact command string written for each event — `velar verify` only executes a hooks.json command that matches this byte-for-byte. */
  events: Record<CursorGatedEvent, { command: string; args: string[] }>
  /** false → hooks.json did not exist before Velar; uninstall deletes it if nothing else was added since. */
  originalExisted: boolean
  /** Byte-exact copy of the pre-Velar hooks.json, when one existed. */
  originalBackupPath?: string
  /** true → Velar created the .cursor/ directory; uninstall removes it again if left empty. */
  createdCursorDir: boolean
  /** Signature of what the hooks start, with a key of this computer (hook-trust.ts, 0.8.1+). */
  mark?: string
}

const claimOf = (r: CursorInstallReceipt): LaunchClaim => ({
  executable: r.hookExecutable,
  entryPath: r.vendorEntryPath,
  fingerprint: r.vendorEntryFingerprint,
  commands: CURSOR_GATED_EVENTS.map((e) => r.events[e]?.command ?? null),
  mark: r.mark,
})

export interface CursorHooks {
  executable: string
  vendorRoot: string
  /** For each event: the line and the arguments, made here. Nothing of the receipt is started. */
  events: Record<CursorGatedEvent, HookInvocation>
}

/** Is this a receipt that `velar init` wrote on this computer? Then with what its hooks start; otherwise what to tell the person. */
export function cursorHooks(receipt: CursorInstallReceipt, scope: CursorScope, opts: CursorPathOptions & { platform?: NodeJS.Platform } = {}): { hooks: CursorHooks | null; why: string | null } {
  const file = cursorReceiptPath(scope, opts)
  const linesFor = (entryPath: string, executable: string) =>
    Object.fromEntries(CURSOR_GATED_EVENTS.map((e) => [e, buildCursorHookInvocation(entryPath, e, opts.platform, executable)])) as CursorHooks['events']
  const proof = proveLaunch(path.basename(file), claimOf(receipt), {
    project: scope === 'project' ? (opts.cwd ?? process.cwd()) : null,
    hook: ['cursor', 'preToolUse'],
    isOwnLine: (line, executable, entryPath) => Object.values(linesFor(entryPath, executable)).some((i) => i.command === line),
    sign: (mark) => addMark(file, mark),
  })
  if (!proof.ok) return { hooks: null, why: notFromHere(proof.why, `velar init --target cursor${scope === 'user' ? ' --scope user' : ''}`) }
  const { executable, entryPath } = proof.target
  return { hooks: { executable, vendorRoot: proof.vendorRoot, events: linesFor(entryPath, executable) }, why: null }
}

/** The copy of hooks.json that `velar init` made. It lies next to it, with the name that Velar gives; of what the receipt says, only the name counts. */
function originalOf(receipt: CursorInstallReceipt | null, cursorDir: string): string | null {
  const name = typeof receipt?.originalBackupPath === 'string' ? path.basename(receipt.originalBackupPath) : ''
  const file = path.join(cursorDir, name)
  return /^hooks\.json\.velar-backup-[0-9TZ-]+$/.test(name) && fs.existsSync(file) ? file : null
}

export interface CursorPathOptions {
  cwd?: string
  homeDir?: string
}

export function cursorHooksPath(scope: CursorScope, opts: CursorPathOptions = {}): string {
  const base = scope === 'user' ? (opts.homeDir ?? os.homedir()) : (opts.cwd ?? process.cwd())
  return path.join(base, '.cursor', 'hooks.json')
}

export function cursorReceiptPath(scope: CursorScope, opts: CursorPathOptions = {}): string {
  return scope === 'user'
    ? path.join(opts.homeDir ?? os.homedir(), '.velar', 'cursor-user-install-receipt.json')
    : path.join(opts.cwd ?? process.cwd(), '.velar', 'cursor-install-receipt.json')
}

export function readCursorReceipt(scope: CursorScope, opts: CursorPathOptions = {}): CursorInstallReceipt | null {
  const file = cursorReceiptPath(scope, opts)
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (parsed && parsed.schemaVersion === 1 && parsed.adapter === 'cursor' && typeof parsed.vendorEntryPath === 'string' && parsed.events) {
      return parsed as CursorInstallReceipt
    }
    return null
  } catch {
    return null
  }
}

// Either package name: projects set up with @velar-dev/cli (≤ 0.4.7) keep the old path until init runs again (package-name.ts).
const VELAR_CURSOR_COMMAND_RE = new RegExp(String.raw`node_modules[\\/]` + VELAR_SCOPE_SRC + String.raw`[\\/]cli[\\/]dist[\\/]index\.js"? hook cursor [A-Za-z]+(?:; exit \$LASTEXITCODE)?$`)

export function isVelarCursorEntry(entry: unknown): boolean {
  if (!entry || typeof entry !== 'object') return false
  const command = (entry as Record<string, unknown>).command
  return typeof command === 'string' && VELAR_CURSOR_COMMAND_RE.test(command.trim())
}

function timestampForFilename(): string {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

interface ParsedHooksFile {
  raw: string
  parsed: Record<string, unknown>
}

function readHooksFile(filePath: string): ParsedHooksFile | null {
  if (!fs.existsSync(filePath)) return null
  const raw = fs.readFileSync(filePath, 'utf8')
  let parsed: unknown
  try {
    parsed = raw.trim() === '' ? {} : JSON.parse(raw)
  } catch {
    throw new Error(`既存の ${filePath} が有効なJSONではありません。破壊を避けるため変更していません。手動で修正してから再実行してください。`)
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`既存の ${filePath} はJSONオブジェクトではありません。変更していません。`)
  }
  const obj = parsed as Record<string, unknown>
  if (obj.version !== undefined && obj.version !== 1) {
    throw new Error(`既存の ${filePath} の version が ${JSON.stringify(obj.version)} です。Velarが確認済みなのは version 1 のみのため変更していません。`)
  }
  if (obj.hooks !== undefined && (typeof obj.hooks !== 'object' || obj.hooks === null || Array.isArray(obj.hooks))) {
    throw new Error(`既存の ${filePath} の hooks がオブジェクトではありません。変更していません。`)
  }
  return { raw, parsed: obj }
}

/** Removes Velar entries from every event list. Keeps now-empty arrays (so a byte-identical restore comparison stays exact); see dropEmptyEventLists. */
export function stripVelarCursorEntries(settings: Record<string, unknown>): { settings: Record<string, unknown>; removed: boolean } {
  const hooks = settings.hooks
  if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) return { settings, removed: false }
  let removed = false
  const nextHooks: Record<string, unknown> = {}
  for (const [event, list] of Object.entries(hooks as Record<string, unknown>)) {
    if (!Array.isArray(list)) {
      nextHooks[event] = list
      continue
    }
    const filtered = list.filter((entry) => {
      const match = isVelarCursorEntry(entry)
      if (match) removed = true
      return !match
    })
    nextHooks[event] = filtered
  }
  return { settings: removed ? { ...settings, hooks: nextHooks } : settings, removed }
}

function dropEmptyEventLists(settings: Record<string, unknown>, onlyEvents: readonly string[]): Record<string, unknown> {
  const hooks = settings.hooks as Record<string, unknown> | undefined
  if (!hooks) return settings
  const next = Object.fromEntries(Object.entries(hooks).filter(([event, list]) => !(onlyEvents.includes(event) && Array.isArray(list) && list.length === 0)))
  return { ...settings, hooks: next }
}

export interface CursorInitResult {
  scope: CursorScope
  hooksPath: string
  receiptPath: string
  alreadyInstalled: boolean
  upgraded: boolean
  originalBackupPath?: string
  commands: Record<CursorGatedEvent, string>
}

export interface CursorInitOptions extends CursorPathOptions {
  vendorBaseDir?: string
  vendorCliRoot?: string
  platform?: NodeJS.Platform
}

export function runCursorInit(scope: CursorScope, options: CursorInitOptions = {}): CursorInitResult {
  const hooksPath = cursorHooksPath(scope, options)
  const cursorDir = path.dirname(hooksPath)
  const receiptFile = cursorReceiptPath(scope, options)
  const priorReceipt = readCursorReceipt(scope, options)

  // Parse BEFORE creating anything, so a refusal leaves zero residue.
  const existing = readHooksFile(hooksPath)

  const vendor = vendorCli({ vendorBaseDir: options.vendorBaseDir, cliRoot: options.vendorCliRoot })
  const invocations = Object.fromEntries(
    CURSOR_GATED_EVENTS.map((event) => [event, buildCursorHookInvocation(vendor.entryPath, event, options.platform)]),
  ) as Record<CursorGatedEvent, ReturnType<typeof buildCursorHookInvocation>>

  const settings: Record<string, unknown> = existing ? { ...existing.parsed } : {}
  const hooks: Record<string, unknown> = { ...((settings.hooks as Record<string, unknown> | undefined) ?? {}) }
  let hadVelarEntry = false
  for (const event of CURSOR_GATED_EVENTS) {
    const entry = { command: invocations[event].command, timeout: CURSOR_HOOK_TIMEOUT_SEC, failClosed: true }
    const list = Array.isArray(hooks[event]) ? [...(hooks[event] as unknown[])] : []
    const idx = list.findIndex(isVelarCursorEntry)
    if (idx !== -1) {
      hadVelarEntry = true
      list[idx] = entry
      // Any further (duplicate) Velar entries for this event are dropped.
      hooks[event] = list.filter((e, i) => i === idx || !isVelarCursorEntry(e))
    } else {
      hooks[event] = [...list, entry]
    }
  }
  const next = { ...settings, version: settings.version ?? 1, hooks }
  const alreadyInstalled = existing !== null && isDeepStrictEqual(next, existing.parsed)

  let originalExisted = priorReceipt ? priorReceipt.originalExisted : existing !== null
  let originalBackupPath = priorReceipt?.originalBackupPath
  const createdCursorDir = priorReceipt ? priorReceipt.createdCursorDir : !fs.existsSync(cursorDir)

  if (!priorReceipt && existing) {
    if (hadVelarEntry) {
      // A Velar entry with no receipt (receipt deleted, or an older install):
      // the true pre-Velar original is unknown. Never pretend otherwise.
      originalExisted = true
    }
    originalBackupPath = path.join(cursorDir, `hooks.json.velar-backup-${timestampForFilename()}`)
    fs.writeFileSync(originalBackupPath, existing.raw, 'utf8')
  }

  if (!alreadyInstalled) {
    fs.mkdirSync(cursorDir, { recursive: true })
    fs.writeFileSync(hooksPath, JSON.stringify(next, null, 2) + '\n', 'utf8')
  }

  const receipt: CursorInstallReceipt = {
    schemaVersion: 1,
    adapter: 'cursor',
    scope,
    cliVersion: ownCliVersion(),
    installedAt: new Date().toISOString(),
    hooksPath,
    vendorRoot: vendor.vendorRoot,
    vendorEntryPath: vendor.entryPath,
    vendorEntryFingerprint: vendor.entryFingerprint,
    vendorContentHash: vendor.contentHash,
    hookExecutable: process.execPath,
    events: Object.fromEntries(
      CURSOR_GATED_EVENTS.map((e) => [e, { command: invocations[e].command, args: invocations[e].args }]),
    ) as CursorInstallReceipt['events'],
    originalExisted,
    originalBackupPath,
    createdCursorDir,
  }
  fs.mkdirSync(path.dirname(receiptFile), { recursive: true })
  fs.writeFileSync(receiptFile, JSON.stringify({ ...receipt, mark: signLaunch(path.basename(receiptFile), claimOf(receipt)) }, null, 2) + '\n', 'utf8')

  return {
    scope,
    hooksPath,
    receiptPath: receiptFile,
    alreadyInstalled,
    upgraded: hadVelarEntry && !alreadyInstalled,
    originalBackupPath,
    commands: Object.fromEntries(CURSOR_GATED_EVENTS.map((e) => [e, invocations[e].command])) as Record<CursorGatedEvent, string>,
  }
}

export interface CursorUninstallResult {
  removed: boolean
  /** hooks.json restored byte-for-byte from the pre-Velar original. */
  restoredOriginal: boolean
  deletedHooksFile: boolean
  removedCursorDir: boolean
  /** Set when hooks.json was left in place with Velar's entries stripped but could not be proven identical to the original (something else changed it since install). */
  rewrittenPath?: string
  /** Set when the file could not be parsed — nothing was touched. */
  refusedReason?: string
}

export function runCursorUninstall(scope: CursorScope, options: CursorPathOptions = {}): CursorUninstallResult {
  const hooksPath = cursorHooksPath(scope, options)
  const cursorDir = path.dirname(hooksPath)
  const receipt = readCursorReceipt(scope, options)
  const receiptFile = cursorReceiptPath(scope, options)
  const result: CursorUninstallResult = { removed: false, restoredOriginal: false, deletedHooksFile: false, removedCursorDir: false }

  let existing: ParsedHooksFile | null
  try {
    existing = readHooksFile(hooksPath)
  } catch (err) {
    return { ...result, refusedReason: err instanceof Error ? err.message : String(err) }
  }

  if (existing) {
    const { settings: stripped, removed } = stripVelarCursorEntries(existing.parsed)
    result.removed = removed
    if (removed) {
      const originalFile = originalOf(receipt, cursorDir)
      const original = originalFile === null ? null : fs.readFileSync(originalFile, 'utf8')
      let originalParsed: unknown = undefined
      try {
        originalParsed = original !== null ? (original.trim() === '' ? {} : JSON.parse(original)) : undefined
      } catch {
        originalParsed = undefined
      }
      const cleaned = dropEmptyEventLists(stripped, CURSOR_GATED_EVENTS)
      const cleanedHooks = (cleaned.hooks as Record<string, unknown> | undefined) ?? {}
      const onlyVelarShape =
        Object.keys(cleanedHooks).length === 0 && Object.keys(cleaned).every((k) => k === 'version' || k === 'hooks')

      if (original !== null && originalParsed !== undefined && (isDeepStrictEqual(stripped, originalParsed) || isDeepStrictEqual(cleaned, originalParsed))) {
        fs.writeFileSync(hooksPath, original, 'utf8')
        fs.rmSync(originalFile!)
        result.restoredOriginal = true
      } else if (receipt && !receipt.originalExisted && onlyVelarShape) {
        fs.rmSync(hooksPath)
        result.deletedHooksFile = true
      } else {
        fs.writeFileSync(hooksPath, JSON.stringify(cleaned, null, 2) + '\n', 'utf8')
        result.rewrittenPath = hooksPath
      }
    }
  }

  if (receipt?.createdCursorDir && fs.existsSync(cursorDir) && fs.readdirSync(cursorDir).length === 0) {
    fs.rmdirSync(cursorDir)
    result.removedCursorDir = true
  }
  if (fs.existsSync(receiptFile)) {
    fs.rmSync(receiptFile)
    // User scope: ~/.velar/ is shared with other Velar state (vendor/, config.json) — never removed here.
  }
  return result
}
