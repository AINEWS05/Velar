import path from 'node:path'
import { hookHost } from '../hook-host'
import { parseHookStdin, readStdinText } from '../hook-input'
import { chooseLanguage } from '../language'
import { isSelfTestCall } from '../self-test-call'
import { unseenInSession, unseenText } from '../session-watch'

/**
 * Claude Code's SessionEnd hook (0.5.1): says how many operations of the
 * session Velar did not see, and nothing when there were none or when it
 * cannot be told.
 *
 * Claude Code throws the JSON output of this event away and shows stderr to
 * the person only with exit code 2 (measured with 2.1.358, 2026-12-25). The
 * session ends either way: this hook cannot hold anything up.
 */
export async function hookSessionEndCommand(options: { input?: NodeJS.ReadableStream; warn?: (msg: string) => void; home?: string } = {}): Promise<number> {
  const parsed = parseHookStdin(await readStdinText(options.input ?? process.stdin))
  // Copilot CLI and Grok Build run this hook too, but nothing is known about their logs.
  if (!parsed.ok || isSelfTestCall(parsed.payload) || hookHost(parsed.payload) !== 'claude-code') return 0
  const { transcript_path: transcript, cwd } = parsed.payload
  // The project is where the agent was started, which `CLAUDE_PROJECT_DIR` holds; `cwd` moves with every `cd`.
  const project = process.env.CLAUDE_PROJECT_DIR || (typeof cwd === 'string' && cwd !== '' ? cwd : process.cwd())
  const n = unseenInSession({ transcript, velarDir: path.join(project, '.velar'), home: options.home })
  if (!n) return 0
  const { language } = chooseLanguage()
  const warn = options.warn ?? ((msg: string) => process.stderr.write(msg))
  warn(`Velar: ${unseenText(n, language)}${language === 'ja' ? '(この会話で、Velar の判定の記録が無いまま動いた操作)。内訳: velar coverage' : ' (they ran in this session without a verdict of Velar). Details: velar coverage'}\n`)
  return 2
}
