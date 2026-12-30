import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { chooseLanguage, type Language } from './language'
import type { Policy } from './policy'

/**
 * Tells the person, from a hook, what is wrong with velar.yaml (0.8.0): that it
 * cannot be read and is not used, or that it holds something that waits for
 * `velar policy trust`. Once a day for each state of the file: a hook runs for
 * every operation.
 *
 * On stderr, and for Claude Code and Codex also as `systemMessage`, the field of
 * their hooks for a line that the person sees. It decides nothing. After a stop
 * stdout belongs to the refusal, and the line waits for the next operation.
 */
const NOTE = 'policy-told'

export interface NoticeOptions {
  host: string
  stopped: boolean
  /** Where the hook keeps its records; what was said is noted there. */
  velarDir: string
  warn: (msg: string) => void
  out?: (text: string) => void
  language?: () => Language
  now?: number
}

export function tellNotice(policy: Policy, o: NoticeOptions): void {
  // Which language is found out last: that takes longer than all the rest.
  const what = policy.notice('en')
  if (what === null) return
  const say = (): string => {
    const text = policy.notice(o.language?.() ?? chooseLanguage().language)!
    o.warn(`⚠ Velar: ${text}\n`)
    return text
  }
  // With every stop, for the agent: the reason can lie here.
  if (o.stopped) return void say()
  const state = crypto.createHash('sha256').update(JSON.stringify([new Date(o.now ?? Date.now()).toISOString().slice(0, 10), policy.hash, what])).digest('hex')
  const file = path.join(o.velarDir, NOTE)
  try {
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === state) return
    fs.mkdirSync(o.velarDir, { recursive: true })
    fs.writeFileSync(file, state, 'utf8')
  } catch {
    // Said again next time.
  }
  const text = say()
  if (o.host !== 'claude-code' && o.host !== 'codex') return
  const write = o.out ?? ((json: string) => fs.writeSync(1, json))
  try {
    write(`${JSON.stringify({ systemMessage: `Velar: ${text}` })}\n`)
  } catch {
    // The verdict stands without it.
  }
}
