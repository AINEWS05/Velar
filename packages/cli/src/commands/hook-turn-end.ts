import fs from 'node:fs'
import { hookHost } from '../hook-host'
import { parseHookStdin, readStdinText } from '../hook-input'
import type { JudgedAgent } from '../judged-log'
import { chooseLanguage } from '../language'
import { isSelfTestCall } from '../self-test-call'
import { summaryIsOn } from '../turn-setting'
import { takeTurn } from '../turn-summary'

export interface TurnEndOptions {
  /** Codex has a command of its own; omitted = told by the input. */
  host?: 'codex'
  input?: NodeJS.ReadableStream
  write?: (text: string) => void
  /** The folder of the record. */
  dir?: string
}

/** The time this hook takes for itself. The agents wait 5 seconds (TURN_END_TIMEOUT). It usually needs 0.1 to 0.2. */
export const TURN_END_WITHIN_MS = 3_000

/**
 * Which agent ended its reply. Copilot CLI and Grok Build run the hook in Claude
 * Code's settings too. Its input differs from the one before an operation
 * (hook-host.ts): here Copilot CLI names a transcript as well, and what only it
 * has is the reason for the end (measured 2026-12-29).
 */
function hostOf(payload: Record<string, unknown>): JudgedAgent {
  const host = hookHost(payload)
  if (host === 'grok-build') return host
  return 'stopReason' in payload || ('stop_reason' in payload && 'timestamp' in payload) ? 'copilot-cli' : host
}

/**
 * What the agent shows to the person and does not give to the model. Claude
 * Code, Codex and Grok Build take `systemMessage`. Copilot CLI has nothing of
 * the kind; it shows each `progress` line as it comes (docs/design/turn-end.md).
 */
const shownBy = (host: JudgedAgent, lines: string[]): string =>
  host === 'copilot-cli' ? lines.map((message) => JSON.stringify({ type: 'progress', message }) + '\n').join('') : JSON.stringify({ systemMessage: lines.join('\n') }) + '\n'

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined)

/**
 * The hook at the end of a reply (0.8.0): tells the person in one to three lines
 * what Velar stopped and hid, and says nothing when there was none.
 *
 * It must not hold the reply up or make it go on. So it always ends with exit
 * code 0 (2 would send the agent back to work), says nothing about its own
 * failures, and uses no network.
 */
export async function hookTurnEndCommand(options: TurnEndOptions = {}): Promise<number> {
  try {
    const parsed = parseHookStdin(await readStdinText(options.input ?? process.stdin))
    if (!parsed.ok || isSelfTestCall(parsed.payload)) return 0
    const { payload } = parsed
    // Hooks that an agent read before the setting was changed can still run.
    if (!summaryIsOn(str(process.env.CLAUDE_PROJECT_DIR) ?? str(payload.workspaceRoot) ?? str(payload.cwd) ?? process.cwd())) return 0
    const host = options.host ?? hostOf(payload)
    const turn = takeTurn(host, payload.session_id ?? payload.sessionId, { dir: options.dir })
    if (!turn || (turn.stopped.size === 0 && turn.late === 0 && turn.hidden === 0)) return 0
    // The words need the rules, which take most of the time to load.
    const { turnLines } = await import('../turn-text')
    const write = options.write ?? ((text: string) => void fs.writeSync(1, text))
    write(shownBy(host, turnLines(turn, chooseLanguage().language)))
  } catch {
    // The reply is there. Nothing about Velar is worth disturbing it.
  }
  return 0
}
