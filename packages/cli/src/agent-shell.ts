import { chooseLanguage, type Language } from './language'

/**
 * Whether this command was started by an AI agent (2026-12-27). The rules stop
 * `velar uninstall` on the line that runs it. What they cannot see is a script
 * written earlier, an entry of package.json, a Makefile. So the command looks
 * itself.
 *
 * Every agent gives the commands it runs a variable of its own. Measured with
 * Claude Code 2.1.358, Codex 0.180.0, Copilot CLI 1.0.129 and Grok Build 1.0.116
 * (docs/adapters/starts.md); all four set `AI_AGENT` as well. A terminal that a
 * person opened has none of them.
 */
const SET_BY_AGENTS = ['AI_AGENT', 'CLAUDECODE', 'CODEX_THREAD_ID', 'COPILOT_CLI', 'COPILOT_AGENT_SESSION_ID', 'GROK_AGENT']

export const startedByAgent = (env: NodeJS.ProcessEnv = process.env): boolean => SET_BY_AGENTS.some((name) => (env[name] ?? '') !== '')

const TEXT: Record<Language, string> = {
  ja: '✖ 取り外しは人がターミナルで行います。AI エージェントの中から動かされたので、何も変えていません。\n  外す時は、ご自身のターミナルを開いて、同じコマンドを実行してください。',
  en: '✖ Removing Velar is done by a person, in a terminal. This was started from inside an AI agent, so nothing was changed.\n  To remove it, open a terminal of your own and run the same command there.',
}

export const removalIsForPeople = (language: Language = chooseLanguage().language): string => TEXT[language]
