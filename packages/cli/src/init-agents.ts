import path from 'node:path'
import { AGENT_FILES, findAgentHook, findClaudeHookFile, runAgentInit, runAgentUninstall, type AgentInitOptions, type HookAgent } from './agent-hooks'
import { AGENTS, agentById, statusOf, type AgentId } from './agents'
import { hasCodexHook, runCodexInit, type CodexInitResult } from './codex-hooks-merge'
import type { Language } from './language'
import { claudeHookBlocksOnFailure } from './settings-merge'

/**
 * `velar init` for every agent of this machine (0.7.0). Each one gets its hook
 * where it reads it, and each operation is checked once:
 *
 *   - Copilot CLI and Grok Build also read the hook of Claude Code. Copilot
 *     CLI runs every hook it finds, so it gets none of its own next to that one.
 *   - Grok Build runs the same command once, however many files name it
 *     (measured). Its own file is still written: it holds `failClosed`.
 *   - On Windows the two commands are not the same words, and Grok Build would
 *     run both. There the hook of Claude Code is enough, when it says itself
 *     that a failure blocks. (Not measured on Windows.)
 *   - Codex CLI reads only its own.
 *
 * An agent that is not here is left alone, unless the project already has its
 * hook: that one is brought up to date with the others.
 */
export type SetUpState = 'installed' | 'upgraded' | 'already' | 'through-claude' | 'not-found' | 'failed'

export interface SetUp {
  id: AgentId
  state: SetUpState
  /** From the root of the project. */
  file?: string
  backupPath?: string
  error?: string
  codex?: CodexInitResult
}

const HOOK_AGENT_OF: Partial<Record<AgentId, HookAgent>> = { copilot: 'copilot', 'grok-build': 'grok' }

export interface SetUpOptions extends AgentInitOptions {
  /** Omitted = ask Codex. */
  codexVersion?: string | null
}

function setUpOne(cwd: string, id: AgentId, found: boolean, options: SetUpOptions): SetUp {
  if (id === 'codex') {
    if (!found && !hasCodexHook(cwd)) return { id, state: 'not-found' }
    const r = runCodexInit(cwd, options)
    return { id, state: r.alreadyInstalled ? 'already' : r.upgraded ? 'upgraded' : 'installed', file: '.codex/hooks.json', backupPath: r.backupPath, codex: r }
  }
  const agent = HOOK_AGENT_OF[id] as HookAgent
  if (!found && !findAgentHook(cwd, agent)) return { id, state: 'not-found' }
  const claudeFile = findClaudeHookFile(cwd)
  const windows = (options.platform ?? process.platform) === 'win32'
  if (claudeFile && (agent === 'copilot' || (windows && claudeHookBlocksOnFailure(claudeFile)))) {
    const taken = runAgentUninstall(cwd, agent)
    return { id, state: 'through-claude', file: path.relative(cwd, claudeFile).split(path.sep).join('/'), backupPath: taken.backupPath }
  }
  const r = runAgentInit(cwd, agent, options)
  return { id, state: r.state, file: AGENT_FILES[agent].file, backupPath: r.backupPath }
}

/** After Claude Code's hook, if there is to be one. A file that one agent has and Velar cannot read does not stop the others. */
export function setUpOthers(cwd: string, found: readonly AgentId[], options: SetUpOptions = {}): SetUp[] {
  return AGENTS.filter((a) => a.id !== 'claude-code').map(({ id }): SetUp => {
    try {
      return setUpOne(cwd, id, found.includes(id), options)
    } catch (err) {
      return { id, state: 'failed', error: err instanceof Error ? err.message : String(err) }
    }
  })
}

const PREVIEW: Record<Language, string> = { ja: '(プレビュー)', en: ' (preview)' }
export const agentName = (id: AgentId, language: Language): string => agentById(id).label + (statusOf(id) === 'GA' ? '' : PREVIEW[language])

/** Both run no hook of a folder that nobody has trusted, and say nothing about it (measured 2026-12-27). For Codex the box at the end says it. */
const AFTER_TRUST: Record<Language, string> = { ja: '(このフォルダを信頼した後で効きます)', en: ' (in effect once you trust this folder)' }

/** One line for each agent: what was done for it, and in which file. */
export function setUpLine(s: SetUp, language: Language): string {
  const trust = s.state !== 'not-found' && s.state !== 'failed' && (s.id === 'copilot' || s.id === 'grok-build') ? AFTER_TRUST[language] : ''
  const name = agentName(s.id, language)
  const ja: Record<SetUpState, string> = {
    installed: `✔ ${name}: 入れました → ${s.file}`,
    upgraded: `✔ ${name}: 新しくしました → ${s.file}`,
    already: `✔ ${name}: もう入っています → ${s.file}`,
    'through-claude': `✔ ${name}: ${s.file} も読むので、それで効きます。同じ操作で2回動かないように、ほかには入れていません`,
    'not-found': `－ ${name}: このパソコンに見つからないので、入れていません`,
    failed: `✖ ${name}: 入れられませんでした。${s.error}`,
  }
  const en: Record<SetUpState, string> = {
    installed: `✔ ${name}: installed → ${s.file}`,
    upgraded: `✔ ${name}: brought up to date → ${s.file}`,
    already: `✔ ${name}: already installed → ${s.file}`,
    'through-claude': `✔ ${name}: reads ${s.file} too, so that hook is the one it runs. Nothing else was added, so that no operation is checked twice`,
    'not-found': `－ ${name}: not found on this computer, so nothing was installed`,
    failed: `✖ ${name}: could not be installed. ${s.error}`,
  }
  return (language === 'ja' ? ja : en)[s.state] + trust
}

/** Files that hold a path of this machine and lie where a team might commit them. `.claude/settings.local.json` is ignored by git by custom. */
export function notToCommit(setUps: readonly SetUp[]): string[] {
  return setUps.flatMap((s) => (s.file && s.state !== 'through-claude' && s.id !== 'claude-code' ? [s.file] : []))
}
