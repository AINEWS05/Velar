import fs from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { ownCliVersion } from './cli-version'
import { denyOutput } from './hook-host'
import { buildGuardedHookCommand, buildPlainHookCommand, buildQuietHookCommand } from './hook-launch'
import { notFromHere, type FoundHook } from './hook-trust'
import { proveReceipt, readInstallReceipt, removeInstallReceipt, writeInstallReceipt, type InstallReceipt } from './install-receipt'
import { restoreOriginal, withoutEmptyHooks, type Clean } from './restore-file'
import { isVelarHookCommand, isVelarPostHookCommand, isVelarTurnEndCommand, readJsonObjectIfValid, TURN_END_TIMEOUT, VELAR_TURN_END_EVENT } from './settings-merge'
import { summaryIsOn } from './turn-setting'
import { buildHookInvocation, vendorCli } from './vendor'

/**
 * Velar's hook in the own files of GitHub Copilot CLI and Grok Build, for
 * people who do not use Claude Code (0.6.0). Formats and measurements:
 * docs/adapters/copilot.md and grok.md.
 *
 * Both agents also read the hook that `velar init` writes for Claude Code.
 *   - Copilot CLI runs every hook it finds. So a project has one or the other.
 *   - Grok Build runs a command once, however many files name it, and blocks
 *     when it fails if one of them says `failClosed`. So the same command
 *     stands in both.
 *
 * Only for a project, not for the whole machine: a hook in the home folder
 * would run next to the one of a project.
 */
export type HookAgent = 'copilot' | 'grok'

interface AgentFile {
  label: string
  /** From the project's root. */
  file: string
  event: string
  /** After a command: keys and passwords in its output (output-hiding.ts). Grok Build has one of its own for a command that failed, and takes another text there too. */
  postEvents: string[]
  /** At the end of a reply: what Velar stopped and hid (commands/hook-turn-end.ts). */
  endEvent: string
  receipt: string
}

export const AGENT_FILES: Record<HookAgent, AgentFile> = {
  copilot: { label: 'GitHub Copilot CLI', file: '.github/copilot/settings.local.json', event: 'preToolUse', postEvents: ['postToolUse'], endEvent: 'agentStop', receipt: 'copilot-install-receipt.json' },
  grok: { label: 'Grok Build', file: '.grok/hooks/velar.json', event: 'PreToolUse', postEvents: ['PostToolUse', 'PostToolUseFailure'], endEvent: VELAR_TURN_END_EVENT, receipt: 'grok-install-receipt.json' },
}
export const HOOK_AGENTS = Object.keys(AGENT_FILES) as HookAgent[]
export const isHookAgent = (v: string | undefined): v is HookAgent => v !== undefined && (HOOK_AGENTS as string[]).includes(v)

/** Seconds. Copilot CLI runs the operation when the time is up, and nothing changes that, so it gets more than its default of 30. */
export const COPILOT_HOOK_TIMEOUT = 60
/** Its default. It counts for the hook of Claude Code, where Velar writes no limit: Claude Code would follow a shorter one too. */
export const COPILOT_DEFAULT_TIMEOUT = 30
/** Seconds. The default is 5, which a slow start can miss. With `failClosed`, running out of time blocks. */
export const GROK_HOOK_TIMEOUT = 30
/** The shells of Copilot CLI, and what reads on from one that is running. */
const COPILOT_SHELL_TOOLS = '(?:(?:read|write)_)?(?:bash|powershell)'

type Json = Record<string, unknown>
const isRecord = (v: unknown): v is Json => v !== null && typeof v === 'object' && !Array.isArray(v)

export const agentFile = (cwd: string, agent: HookAgent): string => path.join(cwd, ...AGENT_FILES[agent].file.split('/'))

/** Copilot CLI takes one command for bash and one for PowerShell, straight under the event. */
const commandOf = (h: unknown): unknown => (isRecord(h) ? (h.bash ?? h.command ?? h.powershell) : undefined)
const isOurs = (h: unknown): boolean => [isVelarHookCommand, isVelarPostHookCommand, isVelarTurnEndCommand].some((is) => is(commandOf(h)))
/** An entry of an event: a handler itself, or a group that holds handlers. */
const handlersOf = (entry: unknown): unknown[] => (isRecord(entry) && Array.isArray(entry.hooks) ? entry.hooks : [entry])

function entriesOf(settings: Json, event: string): unknown[] {
  const list = isRecord(settings.hooks) ? settings.hooks[event] : undefined
  return Array.isArray(list) ? list : []
}

/** Velar's handler in the agent's own file; null when there is none or the file cannot be read. */
export function findAgentHook(cwd: string, agent: HookAgent): { command: string; handler: Json } | null {
  try {
    const settings = readJsonObjectIfValid(agentFile(cwd, agent))?.parsed
    const handler = settings && entriesOf(settings, AGENT_FILES[agent].event).flatMap(handlersOf).find(isOurs)
    return handler ? { command: commandOf(handler) as string, handler: handler as Json } : null
  } catch {
    return null
  }
}

/** The hook that `velar init` wrote for Claude Code in this project: both agents read these files too. */
export function findClaudeHookFile(cwd: string): string | null {
  for (const name of ['settings.local.json', 'settings.json']) {
    const file = path.join(cwd, '.claude', name)
    try {
      const settings = readJsonObjectIfValid(file)?.parsed
      if (settings && entriesOf(settings, 'PreToolUse').flatMap(handlersOf).some(isOurs)) return file
    } catch {
      // Not readable: the agents cannot read it either.
    }
  }
  return null
}

function entryFor(agent: HookAgent, entryPath: string, platform: NodeJS.Platform): { command: string; entry: Json; postEntry: Json; endEntry: Json } {
  const node = process.execPath
  if (agent === 'grok') {
    // On Windows Grok Build chooses the shell itself (PowerShell or Git Bash), so there is no guard in the syntax of one of them; `failClosed` blocks there.
    const command = platform === 'win32' ? buildHookInvocation(entryPath).command : buildGuardedHookCommand(node, entryPath, 'pre-tool-use', 'bash')
    // After a command there is nothing left to block. The same words as in `.claude`, so that Grok Build runs it once.
    const after = platform === 'win32' ? buildHookInvocation(entryPath, 'post-tool-use').command : buildPlainHookCommand(node, entryPath, 'post-tool-use', 'bash')
    const atEnd = platform === 'win32' ? buildHookInvocation(entryPath, 'turn-end').command : buildQuietHookCommand(node, entryPath, 'turn-end', 'bash')
    return {
      command,
      entry: { hooks: [{ type: 'command', command, timeout: GROK_HOOK_TIMEOUT, failClosed: true }] },
      postEntry: { matcher: 'Bash', hooks: [{ type: 'command', command: after, timeout: GROK_HOOK_TIMEOUT }] },
      endEntry: { hooks: [{ type: 'command', command: atEnd, timeout: TURN_END_TIMEOUT }] },
    }
  }
  const deny = (reason: string) => denyOutput('copilot-cli', reason) as string
  const bash = buildGuardedHookCommand(node, entryPath, 'pre-tool-use', 'bash', deny, platform)
  return {
    command: bash,
    entry: { type: 'command', bash, powershell: buildGuardedHookCommand(node, entryPath, 'pre-tool-use', 'powershell', deny, 'win32'), timeoutSec: COPILOT_HOOK_TIMEOUT },
    postEntry: {
      type: 'command',
      matcher: COPILOT_SHELL_TOOLS,
      bash: buildPlainHookCommand(node, entryPath, 'post-tool-use', 'bash'),
      powershell: buildPlainHookCommand(node, entryPath, 'post-tool-use', 'powershell'),
      timeoutSec: COPILOT_HOOK_TIMEOUT,
    },
    endEntry: {
      type: 'command',
      bash: buildQuietHookCommand(node, entryPath, 'turn-end', 'bash'),
      powershell: buildQuietHookCommand(node, entryPath, 'turn-end', 'powershell'),
      timeoutSec: TURN_END_TIMEOUT,
    },
  }
}

export interface AgentInitResult {
  file: string
  state: 'installed' | 'upgraded' | 'already'
  receiptPath: string
  backupPath?: string
}

export interface AgentInitOptions {
  vendorBaseDir?: string
  vendorCliRoot?: string
  platform?: NodeJS.Platform
}

const backupName = (file: string) => `${file}.velar-backup-${new Date().toISOString().replace(/[:.]/g, '-')}`

/** Adds Velar's hook to the agent's file, or brings it up to date. Everything else in the file stays. Throws for a file that is not a JSON object. */
export function runAgentInit(cwd: string, agent: HookAgent, options: AgentInitOptions = {}): AgentInitResult {
  const { event, postEvents, endEvent, receipt } = AGENT_FILES[agent]
  const file = agentFile(cwd, agent)
  const existing = readJsonObjectIfValid(file)
  const settings: Json = existing?.parsed ?? {}
  const { hooks: written } = settings
  if (written !== undefined && (!isRecord(written) || [event, ...postEvents, endEvent].some((e) => written[e] !== undefined && !Array.isArray(written[e])))) {
    throw new Error(`既存の ${file} の hooks が読めない形です。変更していません。 / The hooks in ${file} have an unexpected form. Nothing was changed.`)
  }
  const vendor = vendorCli({ vendorBaseDir: options.vendorBaseDir, cliRoot: options.vendorCliRoot })
  const { command, entry, postEntry, endEntry } = entryFor(agent, vendor.entryPath, options.platform ?? process.platform)
  const before = entriesOf(settings, event)
  const had = before.some((e) => handlersOf(e).some(isOurs))
  const hooks: Json = { ...written, [event]: [...withoutOurs(before), entry], ...Object.fromEntries(postEvents.map((e) => [e, [...withoutOurs(entriesOf(settings, e)), postEntry]])) }
  const atEnd = [...withoutOurs(entriesOf(settings, endEvent)), ...(summaryIsOn(cwd) ? [endEntry] : [])]
  if (atEnd.length > 0) hooks[endEvent] = atEnd
  else delete hooks[endEvent]
  const next = { ...settings, hooks }
  const state = existing && isDeepStrictEqual(next, settings) ? 'already' : had ? 'upgraded' : 'installed'

  let backupPath: string | undefined
  if (state !== 'already') {
    if (existing) {
      backupPath = backupName(file)
      fs.writeFileSync(backupPath, existing.raw, 'utf8')
    }
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(next, null, 2) + '\n', 'utf8')
  }
  const { executable, args } = buildHookInvocation(vendor.entryPath)
  const receiptPath = writeInstallReceipt(
    path.join(cwd, '.velar'),
    {
      schemaVersion: 1,
      cliVersion: ownCliVersion(),
      installedAt: new Date().toISOString(),
      vendorRoot: vendor.vendorRoot,
      vendorEntryPath: vendor.entryPath,
      vendorEntryFingerprint: vendor.entryFingerprint,
      hookExecutable: executable,
      hookArgs: args,
      hookCommand: command,
      settingsPath: file,
      backupPath,
    },
    receipt,
  )
  return { file, state, receiptPath, backupPath }
}

/** The entries of an event without Velar's handlers, and without a group that then holds nothing. */
function withoutOurs(entries: unknown[]): unknown[] {
  return entries.flatMap((e): unknown[] => {
    if (!isRecord(e) || !Array.isArray(e.hooks)) return isOurs(e) ? [] : [e]
    const kept = e.hooks.filter((h) => !isOurs(h))
    return kept.length === e.hooks.length ? [e] : kept.length === 0 ? [] : [{ ...e, hooks: kept }]
  })
}

export interface AgentUninstallResult {
  removed: boolean
  file: string
  deletedFile: boolean
  backupPath?: string
}

/** Takes Velar's hook out again: the file goes when nothing else is in it, and so do folders that are then empty. */
export function runAgentUninstall(cwd: string, agent: HookAgent): AgentUninstallResult {
  const { event, postEvents, endEvent, receipt, file: relative } = AGENT_FILES[agent]
  const file = agentFile(cwd, agent)
  const result: AgentUninstallResult = { removed: false, file, deletedFile: false }
  const existing = readJsonObjectIfValid(file)
  const clean: Clean = (settings) => {
    const events = [event, ...postEvents, endEvent]
    const changed = events.flatMap((e): Array<[string, unknown[]]> => {
      const before = entriesOf(settings, e)
      const kept = withoutOurs(before)
      return isDeepStrictEqual(kept, before) ? [] : [[e, kept]]
    })
    const next = changed.length === 0 ? settings : { ...settings, hooks: { ...(settings.hooks as Json), ...Object.fromEntries(changed) } }
    return { settings: withoutEmptyHooks(next, events), removed: changed.length > 0 }
  }
  const cleaned = existing && clean(existing.parsed)
  if (existing && cleaned?.removed) {
    result.removed = true
    if (Object.keys(cleaned.settings).length === 0) {
      fs.rmSync(file)
      result.deletedFile = true
    } else {
      result.backupPath = backupName(file)
      fs.writeFileSync(result.backupPath, existing.raw, 'utf8')
      fs.writeFileSync(file, JSON.stringify(cleaned.settings, null, 2) + '\n', 'utf8')
    }
    const { restored, copies } = restoreOriginal(file, clean, result.backupPath ? [result.backupPath] : [])
    if (restored) result.deletedFile = false
    result.backupPath = copies[0]
  }
  if (result.deletedFile) {
    for (let dir = path.dirname(relative); dir !== '.'; dir = path.dirname(dir)) {
      const full = path.join(cwd, dir)
      if (fs.readdirSync(full).length > 0) break
      fs.rmdirSync(full)
    }
  }
  removeInstallReceipt(path.join(cwd, '.velar'), receipt)
  return result
}

export const agentReceipt = (cwd: string, agent: HookAgent): InstallReceipt | null => readInstallReceipt(path.join(cwd, '.velar'), AGENT_FILES[agent].receipt)

/** What to run to test this agent's hook; nothing without a receipt, or when the command in the agent's file is not the one of the receipt. */
export function agentTarget(cwd: string, agent: HookAgent): FoundHook {
  const r = agentReceipt(cwd, agent)
  if (!r || findAgentHook(cwd, agent)?.command !== r.hookCommand) return { target: null, why: null }
  const proof = proveReceipt(path.join(cwd, '.velar'), r, AGENT_FILES[agent].receipt)
  return proof.ok ? { target: proof.target, why: null } : { target: null, why: notFromHere(proof.why, `velar init --target ${agent}`) }
}

/** The settings file of this project that switches every hook of Copilot CLI off; null when none does. */
export function copilotHooksOff(cwd: string): string | null {
  for (const name of ['settings.local.json', 'settings.json']) {
    const file = path.join(cwd, '.github', 'copilot', name)
    try {
      if (readJsonObjectIfValid(file)?.parsed.disableAllHooks === true) return file
    } catch {
      // Not readable: nothing to say about it.
    }
  }
  return null
}

/**
 * After `velar init` has written Claude Code's hook: one call per operation.
 * Copilot CLI's own entry goes, since it reads the new one; Grok Build's gets
 * the same command again. Returns what to tell the person.
 */
export function settleAgentHooks(cwd: string, options: AgentInitOptions = {}): string[] {
  const out: string[] = []
  if (findAgentHook(cwd, 'copilot')) {
    runAgentUninstall(cwd, 'copilot')
    out.push(`Removed the hook from ${AGENT_FILES.copilot.file}: Copilot CLI also reads the one just written, and would have run both.`)
  }
  if (findAgentHook(cwd, 'grok') && runAgentInit(cwd, 'grok', options).state !== 'already') out.push(`Brought the hook in ${AGENT_FILES.grok.file} up to date.`)
  return out
}
