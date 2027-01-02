import fs from 'node:fs'
import path from 'node:path'
import { notFromHere } from './hook-trust'
import { proveReceipt, readInstallReceipt } from './install-receipt'
import { VENDORED_CLI_ENTRY_RE } from './package-name'
import type { HookSelfTestTarget } from './hook-selftest'
import { isVelarHookCommand, isVelarPostHookCommand, VELAR_POST_HOOK_EVENTS } from './settings-merge'
import { isRunnableFile, parseHookCommandPaths } from './hook-launch'
import { atLeast, CLAUDE_CODE_MIN_ON_FAILURE, CLAUDE_CODE_MIN_POWERSHELL_HOOK_BLOCKS } from './claude-code-version'

export interface HookTargetCheck {
  id: string
  level: 'pass' | 'warn' | 'fail'
  message: string
}

export interface ResolvedHookTarget {
  checks: HookTargetCheck[]
  /** null when the hook isn't registered, or its receipt is not one that `velar init` wrote on this computer (hook-trust.ts). */
  target: HookSelfTestTarget | null
  command: string | null
  /** The registered PreToolUse handler object (for the launch-protection report in doctor). */
  handler?: Record<string, unknown>
}

// Either package name (package-name.ts): a hook from @velar-dev/cli ≤ 0.4.7 is still a self-contained command.
const VENDORED_COMMAND_PATTERN = VENDORED_CLI_ENTRY_RE

/** A matcher that covers every tool — `.*` explicitly, or the field omitted entirely (Claude Code's own "match everything" default). Anything else means the hook has been narrowed to a subset of tools. */
function matcherCoversEverything(matcher: unknown): boolean {
  return matcher === undefined || matcher === '.*'
}

interface ExtractedHookEntry {
  command: string
  matcher: unknown
  handler: Record<string, unknown>
}

function extractVelarHookEntry(settings: unknown): ExtractedHookEntry | undefined {
  if (!settings || typeof settings !== 'object') return undefined
  const hooks = (settings as Record<string, unknown>).hooks
  if (!hooks || typeof hooks !== 'object') return undefined
  const preToolUse = (hooks as Record<string, unknown>).PreToolUse
  if (!Array.isArray(preToolUse)) return undefined

  for (const group of preToolUse) {
    if (!group || typeof group !== 'object') continue
    const hookList = (group as Record<string, unknown>).hooks
    if (!Array.isArray(hookList)) continue
    for (const h of hookList) {
      if (!h || typeof h !== 'object') continue
      const command = (h as Record<string, unknown>).command
      if (isVelarHookCommand(command)) {
        return { command, matcher: (group as Record<string, unknown>).matcher, handler: h as Record<string, unknown> }
      }
    }
  }
  return undefined
}

function extractVelarPostHookCommands(settings: unknown): string[] {
  const hooks = settings && typeof settings === 'object' ? (settings as Record<string, unknown>).hooks : undefined
  if (!hooks || typeof hooks !== 'object') return []
  const out: string[] = []
  for (const ev of VELAR_POST_HOOK_EVENTS) {
    const groups = (hooks as Record<string, unknown>)[ev]
    if (!Array.isArray(groups)) continue
    for (const g of groups) {
      const list = g && typeof g === 'object' ? (g as Record<string, unknown>).hooks : undefined
      if (!Array.isArray(list)) continue
      for (const h of list) {
        const c = h && typeof h === 'object' ? (h as Record<string, unknown>).command : undefined
        if (isVelarPostHookCommand(c) && !out.includes(c)) out.push(c)
      }
    }
  }
  return out
}

/**
 * Do the node and CLI paths written in a hook command exist and run here?
 * They are absolute paths from the machine and environment that ran
 * `velar init`; nvm switching versions, or the same settings file being read
 * from another environment (Windows <-> WSL), leaves them pointing nowhere and
 * the hook cannot start (SECURITY_HARDENING #17).
 */
export function checkHookLaunchPaths(command: string, platform: NodeJS.Platform = process.platform): string | null {
  const paths = parseHookCommandPaths(command)
  if (!paths) return null
  const missing: string[] = []
  if (!isRunnableFile(paths.executable, platform)) missing.push(`node ${paths.executable}`)
  if (!fs.existsSync(paths.entryPath)) missing.push(`Velar CLI ${paths.entryPath}`)
  return missing.length ? missing.join(', ') : null
}

/**
 * Which launch protections the registered PreToolUse hook has, against the
 * installed Claude Code version (SECURITY_HARDENING #17). `version` is
 * `claude --version`, null when it could not be read.
 */
export function launchProtectionChecks(handler: Record<string, unknown>, command: string, version: string | null): HookTargetCheck[] {
  const checks: HookTargetCheck[] = []
  const exitGuard = /exit 2/.test(command)
  const onFailure = handler.onFailure === 'block'
  const rawShell = handler.shell
  const shellName = typeof rawShell === 'string' ? rawShell : null
  const powershellForm = shellName === 'powershell' || command.trimStart().startsWith('& ')
  const cc = version ? `Claude Code ${version}` : 'Claude Code (version unknown)'
  const supportsOnFailure = atLeast(version, CLAUDE_CODE_MIN_ON_FAILURE)

  checks.push(
    version === null
      ? {
          id: 'claude-code-version',
          level: 'warn',
          message:
            'Could not read the Claude Code version (`claude --version`). `velar init` writes onFailure: "block" only when ' +
            `it can confirm ${CLAUDE_CODE_MIN_ON_FAILURE} or later; the exit 2 guard in the command works on every version.`,
        }
      : supportsOnFailure
        ? { id: 'claude-code-version', level: 'pass', message: `${cc}: supports onFailure: "block" (${CLAUDE_CODE_MIN_ON_FAILURE}+).` }
        : {
            id: 'claude-code-version',
            level: 'warn',
            message:
              `${cc} is older than ${CLAUDE_CODE_MIN_ON_FAILURE}: onFailure: "block" is not available, so only the exit 2 guard ` +
              'blocks when the hook cannot start (not when the shell itself cannot start). Update Claude Code, then run `velar init` again.',
          },
  )

  const state =
    `exit 2 guard: ${exitGuard ? 'on' : 'off'}; onFailure: "block": ${onFailure ? 'on' : 'off'}` + (shellName ? `; runs in ${shellName}` : '')
  let guard: HookTargetCheck
  if (!exitGuard) {
    guard = {
      id: 'hook-launch-guard',
      level: 'warn',
      message:
        `Launch protection (${state}). If this hook cannot start (e.g. its node path is gone), Claude Code lets the operation run. ` +
        'Run `velar init` again to add the launch guard.',
    }
  } else if (onFailure && version !== null && !supportsOnFailure) {
    guard = {
      id: 'hook-launch-guard',
      level: 'warn',
      message: `Launch protection (${state}). onFailure is written but ${cc} does not support it. Run \`velar init\` again to remove it.`,
    }
  } else if (!onFailure && supportsOnFailure) {
    guard = {
      id: 'hook-launch-guard',
      level: 'warn',
      message: `Launch protection (${state}). ${cc} supports onFailure: "block"; run \`velar init\` again to add it.`,
    }
  } else {
    guard = {
      id: 'hook-launch-guard',
      level: 'pass',
      message: onFailure
        ? `Launch protection (${state}): if the hook cannot start, the operation is blocked.`
        : `Launch protection (${state}): the exit 2 guard blocks when Velar cannot start; onFailure is not written for ${cc}.`,
    }
  }
  checks.push(guard)

  if (powershellForm && !atLeast(version, CLAUDE_CODE_MIN_POWERSHELL_HOOK_BLOCKS)) {
    checks.push({
      id: 'powershell-hook-blocks',
      level: version === null ? 'warn' : 'fail',
      message:
        `The hook runs in PowerShell. Before ${CLAUDE_CODE_MIN_POWERSHELL_HOOK_BLOCKS}, Claude Code let PreToolUse hooks with "shell": "powershell" ` +
        `fail open when Git for Windows isn't installed (changelog ${CLAUDE_CODE_MIN_POWERSHELL_HOOK_BLOCKS}), so Velar may not block anything here (${cc}). ` +
        'Update Claude Code, or install Git for Windows, then run `velar init` again.',
    })
  }
  return checks
}

function extractVelarHookCommand(settings: unknown): string | undefined {
  return extractVelarHookEntry(settings)?.command
}

function readJsonIfExists(filePath: string): unknown {
  if (!fs.existsSync(filePath)) return undefined
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch {
    return undefined
  }
}

/**
 * Shared resolution logic for `velar doctor` and `velar test`: find the
 * registered hook command (settings.local.json, falling back to the legacy
 * settings.json location), match it against the install receipt, and
 * produce a HookSelfTestTarget that's safe to execute (fingerprint-verified,
 * contained within the recorded vendor root) — or null with an explanation
 * if that's not currently possible.
 */
export function resolveHookTarget(cwd: string): ResolvedHookTarget {
  const checks: HookTargetCheck[] = []
  const claudeDir = path.join(cwd, '.claude')
  const localSettingsPath = path.join(claudeDir, 'settings.local.json')
  const legacySettingsPath = path.join(claudeDir, 'settings.json')

  const localSettings = readJsonIfExists(localSettingsPath)
  const legacySettings = readJsonIfExists(legacySettingsPath)

  let settingsPath: string | undefined
  let entry = extractVelarHookEntry(localSettings)
  if (entry) {
    settingsPath = localSettingsPath
    checks.push({ id: 'settings-exists', level: 'pass', message: `${localSettingsPath} exists.` })
  } else {
    const legacyEntry = extractVelarHookEntry(legacySettings)
    if (legacyEntry) {
      entry = legacyEntry
      settingsPath = legacySettingsPath
      checks.push({
        id: 'settings-exists',
        level: 'warn',
        message:
          `Velar hook found in the legacy ${legacySettingsPath} location, not settings.local.json. ` +
          `Run \`velar init\` again to migrate.`,
      })
    }
  }

  if (!settingsPath || !entry) {
    checks.push({
      id: 'hook-registered',
      level: 'fail',
      message: `No Velar PreToolUse hook entry found in ${localSettingsPath} (or the legacy settings.json). Run \`velar init\`.`,
    })
    return { checks, target: null, command: null }
  }
  const command = entry.command
  checks.push({ id: 'hook-registered', level: 'pass', message: `Velar hook registered: ${command}` })

  const brokenPre = checkHookLaunchPaths(command)
  checks.push(
    brokenPre
      ? {
          id: 'hook-launch-paths',
          level: 'fail',
          message:
            `The PreToolUse hook cannot start in this environment: ${brokenPre} does not exist or cannot run. ` +
            'Run `velar init` again in this environment (a node version change, e.g. with nvm, or opening this folder from another environment such as Windows <-> WSL, causes this).',
        }
      : { id: 'hook-launch-paths', level: 'pass', message: 'The node and Velar CLI paths in the hook command exist and can run.' },
  )
  const settingsForPost = settingsPath === localSettingsPath ? localSettings : legacySettings
  for (const postCommand of extractVelarPostHookCommands(settingsForPost)) {
    const brokenPost = checkHookLaunchPaths(postCommand)
    if (brokenPost) {
      checks.push({
        id: 'post-hook-launch-paths',
        level: 'fail',
        message:
          `The PostToolUse (record-only) hook cannot start in this environment: ${brokenPost} does not exist or cannot run. ` +
          'It does not stop work when it fails, but asked commands are no longer recorded. Run `velar init` again in this environment.',
      })
      break
    }
  }

  // Drift check: the hook entry can still be found (so 'hook-registered'
  // passes) while its `matcher` has been narrowed from `.*` to a subset of
  // tools — e.g. only `Bash` — silently dropping coverage for Read/Write/
  // WebFetch/etc. `velar doctor`'s self-test below only proves the resolved
  // COMMAND still runs; it never exercises Claude Code's own matcher logic,
  // so this is the only place that can catch a narrowed matcher at all.
  if (matcherCoversEverything(entry.matcher)) {
    checks.push({ id: 'hook-matcher-coverage', level: 'pass', message: 'Hook matcher covers every tool call (`.*`).' })
  } else {
    checks.push({
      id: 'hook-matcher-coverage',
      level: 'warn',
      message:
        `Hook matcher is "${String(entry.matcher)}", not \`.*\` — Velar is only watching a subset of tools. ` +
        'Run `velar init` again to restore full coverage.',
    })
  }

  if (VENDORED_COMMAND_PATTERN.test(command)) {
    checks.push({
      id: 'hook-command-form',
      level: 'pass',
      message: 'Hook command is a self-contained absolute path (not PATH-dependent).',
    })
  } else {
    checks.push({
      id: 'hook-command-form',
      level: 'warn',
      message: 'Hook command looks like a pre-0.2.0 install (a bare `velar` command). Run `velar init` again to upgrade it.',
    })
  }

  const velarDir = path.join(cwd, '.velar')
  const receipt = readInstallReceipt(velarDir)

  if (!receipt || receipt.hookCommand !== command) {
    checks.push({
      id: 'install-receipt',
      level: 'warn',
      message: !receipt
        ? 'No install receipt found (.velar/install-receipt.json) — cannot cryptographically verify the hook ' +
          'target before executing it. Run `velar init` again to get a verified receipt.'
        : 'Install receipt does not match the currently registered hook command. Run `velar init` again to refresh it.',
    })
    return { checks, target: null, command, handler: entry.handler }
  }

  // Both files lie in the project, so that they fit each other says nothing about where they come from.
  const proof = proveReceipt(velarDir, receipt)
  if (!proof.ok) {
    checks.push({ id: 'install-receipt', level: 'fail', message: notFromHere(proof.why, 'velar init') })
    return { checks, target: null, command, handler: entry.handler }
  }
  checks.push({ id: 'install-receipt', level: 'pass', message: 'Install receipt matches the registered hook command.' })
  return { checks, target: proof.target, command, handler: entry.handler }
}
