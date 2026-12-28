import fs from 'node:fs'
import path from 'node:path'
import { agentReceipt, copilotHooksOff, findAgentHook, findClaudeHookFile, type HookAgent } from './agent-hooks'
import { AGENTS, findAgents, readVersion, type Agent, type AgentId } from './agents'
import { hasCodexHook } from './codex-hooks-merge'
import type { CodexHookTrust } from './codex-version'
import { agentName } from './init-agents'
import { CODEX_RECEIPT_FILE_NAME, readInstallReceipt } from './install-receipt'
import type { Language } from './language'

/**
 * One line for each agent in `velar doctor` (0.7.0): is the hook there, is it
 * in effect, which version, and when it last ran.
 *
 * "In effect" is only said when the hook has judged a real operation of this
 * agent in this project (`.velar/events.jsonl`). That a file names the hook
 * proves nothing: all four skip the hooks of a project until a person trusts
 * the folder or the hook, and none of them says so to Velar.
 */
export type AgentState =
  /** Not on this machine. There may still be a hook that it would read: Copilot CLI and Grok Build read the one of Claude Code. */
  | 'absent'
  | 'not-installed'
  /** Installed, and nothing shows that the agent runs it. */
  | 'not-yet'
  /** Installed, and the agent is known not to run it. */
  | 'skipped'
  | 'works'

export interface AgentStatus {
  id: AgentId
  state: AgentState
  version: string | null
  /** When the hook last judged an operation of this agent here (ISO 8601). */
  last: string | null
  line: string
}

/** The newest time per agent in the local log. `since`: only what came after it counts, per agent. */
export function lastRuns(velarDir: string): Map<string, number> {
  const out = new Map<string, number>()
  let raw: string
  try {
    raw = fs.readFileSync(path.join(velarDir, 'events.jsonl'), 'utf8')
  } catch {
    return out
  }
  for (const line of raw.split('\n')) {
    if (line === '') continue
    try {
      const e = JSON.parse(line) as { timestamp?: unknown; agentName?: unknown } | null
      const at = typeof e?.timestamp === 'string' ? Date.parse(e.timestamp) : NaN
      if (typeof e?.agentName === 'string' && !Number.isNaN(at) && at > (out.get(e.agentName) ?? 0)) out.set(e.agentName, at)
    } catch {
      // A line that is cut off says nothing.
    }
  }
  return out
}

const two = (n: number) => String(n).padStart(2, '0')
/** In the time of this machine. */
export function shownTime(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`
}

const HOOK_AGENT: Partial<Record<AgentId, HookAgent>> = { copilot: 'copilot', 'grok-build': 'grok' }

/** Is a hook of Velar here that this agent reads? */
function hasHook(cwd: string, id: AgentId): boolean {
  if (id === 'codex') return hasCodexHook(cwd) || fs.existsSync(path.join(cwd, '.velar', CODEX_RECEIPT_FILE_NAME))
  if (findClaudeHookFile(cwd) !== null) return true
  const own = HOOK_AGENT[id]
  if (own) return findAgentHook(cwd, own) !== null || agentReceipt(cwd, own) !== null
  return fs.existsSync(path.join(cwd, '.velar', 'install-receipt.json'))
}

const TRUST: Record<Language, { codex: string; ask: (a: Agent) => string; init: string; hooksOff: string; notRegistered: string }> = {
  ja: {
    codex: 'このフォルダで codex を起動し、「Trust and continue」「Trust all and continue」を選ぶ(出ない時は /hooks を開いて信頼する)',
    ask: (a) => `このフォルダで ${a.command} を起動してフォルダを信頼し${a.id === 'copilot' ? '(「Yes, and remember」の方。「Yes」だけだと、その回しか効かない)' : ''}、何か1つ頼んでから、もう一度 velar doctor`,
    init: 'velar init',
    hooksOff: 'プロジェクトの設定の "disableAllHooks" を消す',
    notRegistered: 'フックが設定から消えています',
  },
  en: {
    codex: 'start codex in this folder and choose "Trust and continue" and "Trust all and continue" (if it does not ask: open /hooks and trust the hook)',
    ask: (a) => `start ${a.command} in this folder, trust the folder${a.id === 'copilot' ? ' ("Yes, and remember"; a plain "Yes" is for that one start)' : ''}, ask it for anything, then run velar doctor again`,
    init: 'velar init',
    hooksOff: 'take "disableAllHooks" out of the settings of this project',
    notRegistered: 'the hook is gone from the settings',
  },
}

const WHY_SKIPPED: Record<Language, Partial<Record<CodexHookTrust, string>>> = {
  ja: { untrusted: 'フックがまだ信頼されていません', modified: 'フックが新しくなり、もう一度信頼が要ります', disabled: 'Codex でフックが切られています', 'not-loaded': 'フォルダがまだ信頼されていないか、Codex のフックが切られています' },
  en: { untrusted: 'the hook is not trusted yet', modified: 'the hook has changed and has to be trusted again', disabled: 'the hook is turned off in Codex', 'not-loaded': 'the folder is not trusted yet, or hooks are turned off in Codex' },
}

export interface AgentStatusOptions {
  language: Language
  found?: readonly AgentId[]
  /** Omitted = ask each program. */
  versions?: Partial<Record<AgentId, string | null>>
  /** What Codex says about the hook; null = it could not be asked. */
  codexTrust?: CodexHookTrust | null
}

export async function agentStatuses(cwd: string, options: AgentStatusOptions): Promise<AgentStatus[]> {
  const { language } = options
  const found = options.found ?? findAgents()
  const velarDir = path.join(cwd, '.velar')
  const runs = lastRuns(velarDir)
  const text = TRUST[language]
  const ja = language === 'ja'
  return Promise.all(
    AGENTS.map(async (agent): Promise<AgentStatus> => {
      const { id } = agent
      const installed = hasHook(cwd, id)
      const version = options.versions ? options.versions[id] ?? null : found.includes(id) ? await readVersion(agent) : null
      const ran = runs.get(agent.logName)
      const last = ran === undefined ? null : new Date(ran).toISOString()
      const name = `${agentName(id, language)} ${version ?? (ja ? '(版は不明)' : '(version unknown)')}`
      const when = ran === undefined ? (ja ? '動いた記録なし' : 'no record of it running') : ja ? `最後に動いた時刻 ${shownTime(ran)}` : `last ran ${shownTime(ran)}`
      const status = (state: AgentState, line: string): AgentStatus => ({ id, state, version, last, line })
      const notYet = (state: 'not-yet' | 'skipped', why: string, fix: string) => {
        // Without a record, that is what `why` says already for "not-yet".
        const said = state === 'not-yet' && ran === undefined
        return status(state, ja ? `${name}: 入っていますが、まだ効いていません(${why})。${said ? '' : `${when}。`}直し方: ${fix}` : `${name}: installed, but NOT in effect yet (${why})${said ? '' : `; ${when}`}. To fix: ${fix}`)
      }

      // Asked first, with the same search as `velar init`: a hook that an agent would read says nothing about whether that agent is here.
      if (!found.includes(id)) return status('absent', `${agentName(id, language)}: ${ja ? 'このパソコンに見つかりません' : 'not found on this computer'}${ran === undefined ? '' : ja ? `。${when}` : `; ${when}`}`)
      if (!installed) {
        return status('not-installed', ja ? `${name}: 入っていません。効いていません。直し方: ${text.init}` : `${name}: NOT installed here, so nothing is checked. To fix: ${text.init}`)
      }
      if (id === 'codex') {
        const trust = options.codexTrust
        if (!hasCodexHook(cwd)) return notYet('skipped', text.notRegistered, text.init)
        const why = trust ? WHY_SKIPPED[language][trust] : undefined
        if (why) return notYet('skipped', why, text.codex)
        const receipt = readInstallReceipt(velarDir, CODEX_RECEIPT_FILE_NAME)
        const since = Date.parse(receipt?.hookSince ?? receipt?.installedAt ?? '')
        // What ran before the hook was changed does not show that this one runs.
        if (ran === undefined || ran < since) return notYet('not-yet', ja ? 'このプロジェクトで動いた記録がありません' : 'it has never run in this project', trust === 'trusted' || trust === 'managed' ? text.ask(agent) : text.codex)
      } else {
        const own = HOOK_AGENT[id]
        const gone = findClaudeHookFile(cwd) === null && (own === undefined || findAgentHook(cwd, own) === null)
        if (gone) return notYet('skipped', text.notRegistered, text.init)
        if (id === 'copilot' && copilotHooksOff(cwd)) return notYet('skipped', ja ? 'フックが切られています' : 'hooks are switched off', text.hooksOff)
        if (ran === undefined) return notYet('not-yet', ja ? 'このプロジェクトで動いた記録がありません' : 'it has never run in this project', text.ask(agent))
      }
      return status('works', ja ? `${name}: 入っています。効いています。${when}` : `${name}: installed and in effect; ${when}`)
    }),
  )
}

/** For the exit code of doctor: only what is known not to run fails. A new install has not run yet, and that is no fault. */
export const statusLevel = (s: AgentStatus): 'pass' | 'warn' | 'fail' => (s.state === 'skipped' ? 'fail' : s.state === 'works' || s.state === 'absent' ? 'pass' : 'warn')
