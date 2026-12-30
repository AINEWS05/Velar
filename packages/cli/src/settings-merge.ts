import fs from 'node:fs'
import path from 'node:path'
import { vendorCli, buildHookInvocation } from './vendor'
import { buildGuardedHookCommand, buildPlainHookCommand, buildQuietHookCommand, chooseHookShell, detectVersionManagedNode, findGitBash, type HookShell } from './hook-launch'
import { writeInstallReceipt, type InstallReceipt } from './install-receipt'
import { ownCliVersion } from './cli-version'
import { detectClaudeCodeVersion, supportedHookFields } from './claude-code-version'
import { VENDORED_CLI_ENTRY_RE } from './package-name'
import { summaryIsOn } from './turn-setting'

/**
 * The exact command Claude Code invoked for a PreToolUse hook before 0.2.0.
 * Kept only so `runInit` can recognize and upgrade a pre-0.2.0 install (see
 * VELAR_HOOK_COMMAND_SUFFIX below for the general, version-independent check).
 */
export const VELAR_HOOK_COMMAND = 'velar hook pre-tool-use'

/**
 * Every Velar hook command -- the legacy bare form and every vendored
 * absolute-path form -- ends with this. Used to find (and upgrade) an
 * existing Velar entry regardless of which version installed it.
 */
const VELAR_HOOK_COMMAND_SUFFIX = 'hook pre-tool-use'

/**
 * Since 0.5.0 the command carries a launch guard after the subcommand
 * (`|| { …; exit 2; }` in bash, `; $c = $LASTEXITCODE; …` in PowerShell —
 * hook-launch.ts), so "ends with" no longer holds for current installs.
 * `hook pre-tool-use` must be followed by the end, `||` or `;`, which keeps
 * `hook codex-pre-tool-use` and `hook post-tool-use` out.
 */
const VELAR_HOOK_COMMAND_PATTERN = /(^|[\s"])hook pre-tool-use(\s*$|\s*\|\||\s*;)/

export function isVelarHookCommand(command: unknown): command is string {
  return typeof command === 'string' && (command.trim().endsWith(VELAR_HOOK_COMMAND_SUFFIX) || VELAR_HOOK_COMMAND_PATTERN.test(command))
}

/** Claude Code's hook-handler key naming the interpreter for `command` (a settings value, not a child-process option). */
const HANDLER_SHELL_KEY = 'shell'

const HANDLER_ON_FAILURE_KEY = 'onFailure'

/**
 * Handler keys whose support depends on the Claude Code version
 * (claude-code-version.ts). Velar owns them on its own handlers: they are
 * written when supported and removed otherwise, so an older Claude Code never
 * sees a key it does not know.
 */
const VERSION_GATED_HANDLER_KEYS = [HANDLER_SHELL_KEY, HANDLER_ON_FAILURE_KEY] as const

export interface HookFieldSupport {
  onFailure: boolean
  shellField: boolean
}

/** Every field: for tests and callers that know the installed Claude Code is current. */
export const ALL_HOOK_FIELDS: HookFieldSupport = { onFailure: true, shellField: true }

/** On Windows, the interpreter the command is written for, when this Claude Code knows the key; nothing elsewhere (Claude Code uses sh there). */
function shellField(form: HookShell, platform: NodeJS.Platform, fields: HookFieldSupport): Record<string, unknown> {
  return platform === 'win32' && fields.shellField ? { [HANDLER_SHELL_KEY]: form } : {}
}

/** The PreToolUse handler Velar writes: the guarded command, `onFailure: "block"` (Claude Code 2.1.295+), and on Windows the shell the command is written for (2.1.81+). */
export function buildVelarPreToolUseHandler(
  command: string,
  form: HookShell,
  platform: NodeJS.Platform,
  fields: HookFieldSupport = ALL_HOOK_FIELDS,
): Record<string, unknown> {
  return { type: 'command', command, ...(fields.onFailure ? { [HANDLER_ON_FAILURE_KEY]: 'block' } : {}), ...shellField(form, platform, fields) }
}

/** Same values for every expected key, and none of the version-gated keys that are not expected. */
function isExactVelarHandler(h: unknown, expected: Record<string, unknown>): boolean {
  if (!h || typeof h !== 'object') return false
  const o = h as Record<string, unknown>
  return (
    Object.keys(expected).every((k) => o[k] === expected[k]) &&
    VERSION_GATED_HANDLER_KEYS.every((k) => expected[k] !== undefined || o[k] === undefined)
  )
}

/** A Velar handler rewritten to `expected`, keeping any other keys the user added (timeout, statusMessage, …). */
function rewriteVelarHandler(h: Record<string, unknown>, expected: Record<string, unknown>): Record<string, unknown> {
  const rest: Record<string, unknown> = { ...h }
  for (const k of VERSION_GATED_HANDLER_KEYS) delete rest[k]
  return { ...rest, ...expected }
}

/** The version-gated keys that Velar's handler in one of these files has now. */
function writtenHookFields(files: string[]): HookFieldSupport {
  const handlers = files.flatMap((file) => {
    const groups = (readJsonObjectIfValid(file)?.parsed.hooks as Record<string, unknown> | undefined)?.PreToolUse
    return (Array.isArray(groups) ? groups : []).flatMap((g) => (Array.isArray(g?.hooks) ? (g.hooks as Array<Record<string, unknown> | null>) : [])).filter((h) => isVelarHookCommand(h?.command))
  })
  return { onFailure: handlers.some((h) => h?.[HANDLER_ON_FAILURE_KEY] === 'block'), shellField: handlers.some((h) => h?.[HANDLER_SHELL_KEY] !== undefined) }
}

/** The hook of Claude Code in this file says itself that a failure blocks. Grok Build reads that too. */
export function claudeHookBlocksOnFailure(file: string): boolean {
  try {
    return writtenHookFields([file]).onFailure
  } catch {
    return false
  }
}

/** A command of Velar's, and not one of another tool that ends in the same words. */
function ownCommandRe(hook: string): RegExp {
  return new RegExp(`(?:${VENDORED_CLI_ENTRY_RE.source}` + String.raw`|(?:^|[\s"\\/])velar(?:\.cmd|\.exe)?)"? hook ${hook}(?: 2>(?:/dev/null|\$null))?(?: \|\| exit 0|; exit (?:0|\$LASTEXITCODE))?$`)
}

/** The hook after a command: replaces keys and passwords in its output (output-hiding.ts), and records whether a command that an older version asked about ran (ask-evidence.ts). */
const VELAR_POST_HOOK_COMMAND_RE = ownCommandRe('post-tool-use')
export function isVelarPostHookCommand(command: unknown): command is string {
  return typeof command === 'string' && VELAR_POST_HOOK_COMMAND_RE.test(command.trim())
}

/** Events the post hook is registered for, with the shell tools as matcher (https://code.claude.com/docs/en/hooks — PostToolUse "Runs immediately after a tool completes successfully"; PostToolUseFailure for failures). */
export const VELAR_POST_HOOK_EVENTS = ['PostToolUse', 'PostToolUseFailure'] as const
export const VELAR_POST_HOOK_MATCHER = 'Bash|PowerShell'

/** Says at the end of a session how many operations Velar did not see (commands/hook-session-end.ts, 0.5.1). */
const VELAR_SESSION_END_COMMAND_RE = ownCommandRe('session-end')
export const VELAR_SESSION_END_EVENT = 'SessionEnd'
/** Seconds. Claude Code gives the hooks of this event 1.5 together unless one asks for more; a long log takes longer the first time. */
const SESSION_END_TIMEOUT = 5
export function isVelarSessionEndCommand(command: unknown): command is string {
  return typeof command === 'string' && VELAR_SESSION_END_COMMAND_RE.test(command.trim())
}

/** Makes `hooks` contain exactly one Velar group for the end of a session. Other handlers are left alone. Returns true if anything changed. */
export function ensureVelarSessionEndHook(hooks: Record<string, unknown>, handler: Record<string, unknown>): boolean {
  return ensureObservingHook(hooks, VELAR_SESSION_END_EVENT, undefined, { ...handler, timeout: SESSION_END_TIMEOUT }, isVelarSessionEndCommand)
}

/** Says at the end of a reply what Velar stopped and hid (commands/hook-turn-end.ts, 0.8.0). Codex and Grok Build have an event of the same name. */
const VELAR_TURN_END_COMMAND_RE = ownCommandRe('turn-end')
export const VELAR_TURN_END_EVENT = 'Stop'
/** Seconds. Claude Code, Codex and Grok Build would wait up to ten minutes. */
export const TURN_END_TIMEOUT = 5
export function isVelarTurnEndCommand(command: unknown): command is string {
  return typeof command === 'string' && VELAR_TURN_END_COMMAND_RE.test(command.trim())
}

/** Every event that a hook of Velar's can be written for, in the files of Claude Code and Codex. */
export const VELAR_EVENTS = ['PreToolUse', ...VELAR_POST_HOOK_EVENTS, VELAR_SESSION_END_EVENT, VELAR_TURN_END_EVENT] as const

/** The same for the end of a reply. `handler` null: there is to be none. */
export function ensureTurnEndHook(hooks: Record<string, unknown>, handler: Record<string, unknown> | null, isOwn: (command: unknown) => boolean = isVelarTurnEndCommand): boolean {
  if (handler) return ensureObservingHook(hooks, VELAR_TURN_END_EVENT, undefined, { ...handler, timeout: TURN_END_TIMEOUT }, isOwn)
  const groups = hooks[VELAR_TURN_END_EVENT]
  if (!Array.isArray(groups)) return false
  const kept = groupsWithout(groups, isOwn)
  if (kept.length === groups.length && kept.every((g, k) => g === groups[k])) return false
  if (kept.length > 0) hooks[VELAR_TURN_END_EVENT] = kept
  else delete hooks[VELAR_TURN_END_EVENT]
  return true
}

/** The groups of an event without the handlers of Velar's, and without a group that then holds nothing. */
function groupsWithout(groups: unknown[], isOwn: (command: unknown) => boolean): unknown[] {
  return groups
    .map((g) => {
      const o = g as Record<string, unknown> | null
      if (!o || !Array.isArray(o.hooks)) return g
      const kept = (o.hooks as unknown[]).filter((h) => !isOwn((h as Record<string, unknown> | null)?.command))
      return kept.length === (o.hooks as unknown[]).length ? g : kept.length === 0 ? null : { ...o, hooks: kept }
    })
    .filter((g) => g !== null)
}

/**
 * Makes `hooks` contain exactly one Velar post-hook group per event, running
 * `postCommand`. Other handlers are left alone. Returns true if anything changed.
 */
export function ensureVelarPostHooks(hooks: Record<string, unknown>, postCommand: string, postHandler: Record<string, unknown> = { type: 'command', command: postCommand }): boolean {
  return VELAR_POST_HOOK_EVENTS.map((ev) => ensureObservingHook(hooks, ev, VELAR_POST_HOOK_MATCHER, postHandler, isVelarPostHookCommand)).some(Boolean)
}

/** One group of Velar's for a hook that stops nothing. `matcher` undefined: the event has none. */
export function ensureObservingHook(hooks: Record<string, unknown>, ev: string, matcher: string | undefined, handler: Record<string, unknown>, isOwn: (command: unknown) => boolean): boolean {
  const groups = Array.isArray(hooks[ev]) ? [...(hooks[ev] as unknown[])] : []
  const isExact = (g: unknown) => {
    const o = g as Record<string, unknown> | null
    const list = o?.hooks
    return !!o && o.matcher === matcher && Array.isArray(list) && list.length === 1 && isExactVelarHandler(list[0], handler)
  }
  const velarGroups = groups.filter((g) => {
    const list = (g as Record<string, unknown> | null)?.hooks
    return Array.isArray(list) && list.some((h) => isOwn((h as Record<string, unknown> | null)?.command))
  })
  if (velarGroups.length === 1 && isExact(velarGroups[0])) return false
  // No launch guard and no onFailure: the operation has already run, and a
  // failure to start must not stop the user's work.
  hooks[ev] = [...groupsWithout(groups, isOwn), { ...(matcher === undefined ? {} : { matcher }), hooks: [{ ...handler }] }]
  return true
}

function timestampForFilename(): string {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

export function readJsonObjectIfValid(filePath: string): { raw: string; parsed: Record<string, unknown> } | null {
  if (!fs.existsSync(filePath)) return null
  const raw = fs.readFileSync(filePath, 'utf8')
  let parsed: unknown
  try {
    parsed = raw.trim() === '' ? {} : JSON.parse(raw)
  } catch {
    throw new Error(
      `既存の ${filePath} が有効なJSONではありません。破壊を避けるため変更していません。` +
        `手動で修正してから再度 velar init を実行してください。`,
    )
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`既存の ${filePath} はJSONオブジェクトではありません。変更していません。`)
  }
  return { raw, parsed: parsed as Record<string, unknown> }
}

/**
 * Removes every PreToolUse hook handler matching `isMatch` from a settings
 * object, in place structurally (returns a new object; input is
 * untouched). Groups that only contained matching handlers are dropped
 * entirely; groups with other, unrelated handlers keep those and lose only
 * the matched ones. Shape-generic so it works for both Claude Code's
 * settings.local.json and Codex's hooks.json, which nest handlers under
 * `hooks.PreToolUse[].hooks[]` identically.
 */
export function removeMatchingHooks(
  settings: Record<string, unknown>,
  isMatch: (handler: unknown) => boolean,
): { settings: Record<string, unknown>; removed: boolean } {
  const hooks = settings.hooks
  if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) return { settings, removed: false }
  const hooksObj = hooks as Record<string, unknown>
  let removedAny = false
  const nextHooks: Record<string, unknown> = { ...hooksObj }
  // PreToolUse (both vendors) plus Claude Code's hooks that only look on.
  for (const ev of VELAR_EVENTS) {
    const groups = hooksObj[ev]
    if (!Array.isArray(groups)) continue
    let removed = false
    const next = groups
      .map((group) => {
        if (!group || typeof group !== 'object') return group
        const groupObj = group as Record<string, unknown>
        const hookList = groupObj.hooks
        if (!Array.isArray(hookList)) return group
        const filtered = hookList.filter((h) => {
          const isMatched = isMatch(h)
          if (isMatched) removed = true
          return !isMatched
        })
        if (filtered.length === hookList.length) return group
        return { ...groupObj, hooks: filtered }
      })
      .filter((group) => {
        if (!group || typeof group !== 'object') return true
        const hookList = (group as Record<string, unknown>).hooks
        return !Array.isArray(hookList) || hookList.length > 0
      })
    if (removed) {
      nextHooks[ev] = next
      removedAny = true
    }
  }
  if (!removedAny) return { settings, removed: false }
  return { settings: { ...settings, hooks: nextHooks }, removed: true }
}

/** Claude Code-specific wrapper around removeMatchingHooks — matches by the bare `command` string. Shared by runInit's cross-file migration and runUninstall. */
export function removeVelarHooks(settings: Record<string, unknown>): { settings: Record<string, unknown>; removed: boolean } {
  return removeMatchingHooks(settings, (h) => {
    const c = !!h && typeof h === 'object' ? (h as Record<string, unknown>).command : undefined
    return isVelarHookCommand(c) || isVelarPostHookCommand(c) || isVelarSessionEndCommand(c) || isVelarTurnEndCommand(c)
  })
}

export interface InitResult {
  /** .claude/settings.local.json — where the hook is actually written. Never commit this file's Velar entry as-is to a shared settings.json; the vendored path is machine-specific. */
  settingsPath: string
  velarDir: string
  /** true when settings.local.json did not exist before this run */
  created: boolean
  /** true when the current Velar hook command was already present verbatim — this run was a no-op */
  alreadyInstalled: boolean
  /** true when a pre-existing (older-version, legacy-location, or legacy-command) Velar entry was rewritten/migrated in place */
  upgraded: boolean
  /** true when a stale entry was found and removed from the old .claude/settings.json location as part of migrating to settings.local.json */
  migratedFromSharedSettings: boolean
  /** path to the pre-change backup, only set when an existing settings.local.json was modified */
  backupPath?: string
  /** the exact hook command written (or already present) in settings.local.json */
  hookCommand: string
  /** absolute path to the vendored CLI entry point the hook command invokes */
  vendorEntryPath: string
  /** path to .velar/install-receipt.json */
  receiptPath: string
  /** The shell the hook command is written for (Windows: Git Bash when found, else PowerShell). */
  hookShell: HookShell
  /** Set when the node running `velar init` lives under a version manager (nvm, fnm, volta, …): its path goes away when the version changes. */
  versionManager: string | null
  /** `claude --version` at init time; null when it could not be read. */
  claudeCodeVersion: string | null
  /** Which version-gated handler fields were written (claude-code-version.ts). */
  hookFields: HookFieldSupport
}

/**
 * Installs (or verifies/upgrades) the Velar PreToolUse hook in a project's
 * .claude/settings.local.json.
 *
 * Why settings.local.json, not settings.json: the hook command embeds an
 * absolute, machine-specific path into this user's vendored CLI copy
 * (~/.velar/vendor/<version>/...). Writing that into settings.json — which
 * teammates pull via git — would ship a hook command pointing at a path
 * that only exists on the machine that ran `velar init`, silently broken
 * for everyone else who clones the repo. settings.local.json is Claude
 * Code's own per-machine, git-ignored-by-convention override file, which is
 * exactly the right place for a value this project-independent.
 *
 * Guarantees:
 *  - Never removes or rewrites any existing hooks, matchers, or top-level
 *    settings keys — the Velar hook is appended as its own PreToolUse group
 *    (or, if a Velar entry already exists, only that entry is touched).
 *  - Idempotent: running this twice with the same installed CLI version
 *    does not duplicate or rewrite the hook entry.
 *  - Self-healing across versions: if an older/legacy Velar hook entry is
 *    found (bare `velar hook pre-tool-use`, or a vendored path from an
 *    earlier version, in settings.local.json OR the legacy settings.json
 *    location from before this migration), it is replaced/removed and
 *    re-written in the current location rather than duplicated.
 *  - Always backs up the pre-existing file (byte-for-byte) before the first
 *    modification, as .claude/settings.local.json.velar-backup-<timestamp>.
 *  - Refuses to touch a settings file that isn't valid JSON, rather than
 *    guessing and risking data loss.
 *  - Writes .velar/install-receipt.json recording exactly what was done, so
 *    `velar doctor`/`velar test`/`velar uninstall` never have to re-derive
 *    it by re-parsing settings files.
 */
export function runInit(
  cwd: string,
  options: {
    vendorBaseDir?: string
    vendorCliRoot?: string
    platform?: NodeJS.Platform
    gitBashPath?: string | null
    /** The installed Claude Code version; omitted = run `claude --version`, null = unknown. */
    claudeCodeVersion?: string | null
  } = {},
): InitResult {
  const platform = options.platform ?? process.platform
  const claudeCodeVersion = options.claudeCodeVersion !== undefined ? options.claudeCodeVersion : detectClaudeCodeVersion()
  const hookShell = chooseHookShell(platform, options.gitBashPath !== undefined ? options.gitBashPath : platform === 'win32' ? findGitBash() : null)
  const versionManager = detectVersionManagedNode(process.execPath)
  const claudeDir = path.join(cwd, '.claude')
  const settingsPath = path.join(claudeDir, 'settings.local.json')
  const legacySettingsPath = path.join(claudeDir, 'settings.json')
  const velarDir = path.join(cwd, '.velar')

  fs.mkdirSync(claudeDir, { recursive: true })
  fs.mkdirSync(velarDir, { recursive: true })

  const vendorResult = vendorCli({ vendorBaseDir: options.vendorBaseDir, cliRoot: options.vendorCliRoot })
  const { entryPath: vendorEntryPath, entryFingerprint } = vendorResult
  const invocation = buildHookInvocation(vendorEntryPath)
  const hookCommand = buildGuardedHookCommand(invocation.executable, vendorEntryPath, 'pre-tool-use', hookShell)
  // Version not known (`claude` is not on PATH here): what an earlier init wrote for a version it did know stays.
  const hookFields = claudeCodeVersion === null ? writtenHookFields([settingsPath, legacySettingsPath]) : supportedHookFields(claudeCodeVersion)
  const hookHandler = buildVelarPreToolUseHandler(hookCommand, hookShell, platform, hookFields)
  const postHookCommand = buildPlainHookCommand(invocation.executable, vendorEntryPath, 'post-tool-use', hookShell)
  const postHookHandler: Record<string, unknown> = { type: 'command', command: postHookCommand, ...shellField(hookShell, platform, hookFields) }
  // PowerShell turns every exit code but 0 into 1, and only 2 shows what this hook says.
  const endHookCommand = buildPlainHookCommand(invocation.executable, vendorEntryPath, 'session-end', hookShell) + (hookShell === 'powershell' ? '; exit $LASTEXITCODE' : '')
  const endHookHandler: Record<string, unknown> = { ...postHookHandler, command: endHookCommand }
  const turnEndHandler = summaryIsOn(cwd) ? { ...postHookHandler, command: buildQuietHookCommand(invocation.executable, vendorEntryPath, 'turn-end', hookShell) } : null
  const ensureObserving = (h: Record<string, unknown>) =>
    [ensureVelarPostHooks(h, postHookCommand, postHookHandler), ensureVelarSessionEndHook(h, endHookHandler), ensureTurnEndHook(h, turnEndHandler)].some(Boolean)

  // Migrate away a stale Velar entry from the pre-4a shared-settings.json
  // location, if one exists — never leave a duplicate hook installed in
  // both files.
  let migratedFromSharedSettings = false
  const legacyFile = readJsonObjectIfValid(legacySettingsPath)
  if (legacyFile) {
    const { settings: cleanedLegacy, removed } = removeVelarHooks(legacyFile.parsed)
    if (removed) {
      const legacyBackupPath = path.join(claudeDir, `settings.json.velar-backup-${timestampForFilename()}`)
      fs.writeFileSync(legacyBackupPath, legacyFile.raw, 'utf8')
      fs.writeFileSync(legacySettingsPath, JSON.stringify(cleanedLegacy, null, 2) + '\n', 'utf8')
      migratedFromSharedSettings = true
    }
  }

  const local = readJsonObjectIfValid(settingsPath)
  const fileExisted = local !== null
  let settings: Record<string, unknown> = local?.parsed ?? {}

  const existingHooks =
    settings.hooks && typeof settings.hooks === 'object' && !Array.isArray(settings.hooks)
      ? (settings.hooks as Record<string, unknown>)
      : {}
  const hooks: Record<string, unknown> = { ...existingHooks }
  const preToolUse = Array.isArray(hooks.PreToolUse) ? [...(hooks.PreToolUse as unknown[])] : []

  const existingGroupIndex = preToolUse.findIndex((group) => {
    if (!group || typeof group !== 'object') return false
    const hookList = (group as Record<string, unknown>).hooks
    if (!Array.isArray(hookList)) return false
    return hookList.some((h) => h && typeof h === 'object' && isVelarHookCommand((h as Record<string, unknown>).command))
  })

  function writeReceipt(backupPath?: string): string {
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
      settingsPath,
      backupPath,
    }
    return writeInstallReceipt(velarDir, receipt)
  }

  if (existingGroupIndex !== -1 && !migratedFromSharedSettings) {
    const group = preToolUse[existingGroupIndex] as Record<string, unknown>
    const hookList = group.hooks as Array<Record<string, unknown>>
    const alreadyExact = hookList.some((h) => isExactVelarHandler(h, hookHandler))
    // The post hooks (ask evidence) may be missing on an install from before 2026-12-01, the one for the end of a session before 0.5.1, the one for the end of a reply before 0.8.0.
    const observingExact = !ensureObserving({ ...hooks })

    if (alreadyExact && observingExact) {
      const receiptPath = writeReceipt()
      return {
        settingsPath,
        velarDir,
        created: !fileExisted,
        alreadyInstalled: true,
        upgraded: false,
        migratedFromSharedSettings,
        hookCommand,
        vendorEntryPath,
        receiptPath,
        hookShell,
        versionManager,
        claudeCodeVersion,
        hookFields,
      }
    }

    // A Velar entry exists but points at a different (older/legacy) command
    // — upgrade it in place instead of duplicating.
    let backupPath: string | undefined
    if (fileExisted && local) {
      backupPath = path.join(claudeDir, `settings.local.json.velar-backup-${timestampForFilename()}`)
      fs.writeFileSync(backupPath, local.raw, 'utf8')
    }

    const updatedGroup = {
      ...group,
      hooks: hookList.map((h) => {
        if (!isVelarHookCommand(h.command)) return h
        return rewriteVelarHandler(h, hookHandler)
      }),
    }
    preToolUse[existingGroupIndex] = updatedGroup
    hooks.PreToolUse = preToolUse
    ensureObserving(hooks)
    settings.hooks = hooks
    fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n', 'utf8')
    const receiptPath = writeReceipt(backupPath)

    return {
      settingsPath,
      velarDir,
      created: !fileExisted,
      alreadyInstalled: false,
      upgraded: true,
      migratedFromSharedSettings,
      hookCommand,
      vendorEntryPath,
      backupPath,
      receiptPath,
      hookShell,
      versionManager,
      claudeCodeVersion,
      hookFields,
    }
  }

  let backupPath: string | undefined
  if (fileExisted && local) {
    backupPath = path.join(claudeDir, `settings.local.json.velar-backup-${timestampForFilename()}`)
    fs.writeFileSync(backupPath, local.raw, 'utf8')
  }

  preToolUse.push({
    matcher: '.*',
    hooks: [hookHandler],
  })
  hooks.PreToolUse = preToolUse
  ensureObserving(hooks)
  settings.hooks = hooks

  fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n', 'utf8')
  const receiptPath = writeReceipt(backupPath)

  return {
    settingsPath,
    velarDir,
    created: !fileExisted,
    alreadyInstalled: false,
    upgraded: migratedFromSharedSettings,
    migratedFromSharedSettings,
    hookCommand,
    vendorEntryPath,
    backupPath,
    receiptPath,
    hookShell,
    versionManager,
    claudeCodeVersion,
    hookFields,
  }
}
