import fs from 'node:fs'
import path from 'node:path'
import { startedByAgent } from './agent-shell'
import { parseFlag } from './argv'
import type { Language } from './language'

/**
 * Whether Velar says at the end of a reply what it stopped and hid (0.8.0). On,
 * unless `velar init --summary off` was run in this project. Then init writes no
 * hook for it, and takes one that is there out again. `velar uninstall` removes
 * the setting with the folder it lies in.
 */
const settingsFile = (cwd: string): string => path.join(cwd, '.velar', 'settings.json')

function readSettings(cwd: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(settingsFile(cwd), 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

export const summaryIsOn = (cwd: string): boolean => readSettings(cwd).summary !== 'off'

function saveSummary(cwd: string, on: boolean): void {
  const { summary: _before, ...rest } = readSettings(cwd)
  const next = on ? rest : { ...rest, summary: 'off' }
  if (Object.keys(next).length === 0) return fs.rmSync(settingsFile(cwd), { force: true })
  fs.mkdirSync(path.dirname(settingsFile(cwd)), { recursive: true })
  fs.writeFileSync(settingsFile(cwd), JSON.stringify(next, null, 2) + '\n', 'utf8')
}

const STATE: Record<Language, Record<'on' | 'off', string>> = {
  ja: {
    on: '✔ 返事の終わりに、Velar が止めたものと隠したものを1〜3行で出します(何も無い時は出ません)。切るには init に --summary off を付けます。',
    off: '✔ 返事の終わりの表示は切ってあります。出すには init に --summary on を付けます。',
  },
  en: {
    on: '✔ At the end of a reply, Velar says in one to three lines what it stopped and hid (nothing when there was none). To switch this off, add --summary off to init.',
    off: '✔ The lines at the end of a reply are switched off. To have them, add --summary on to init.',
  },
}
const FOR_PEOPLE: Record<Language, string> = {
  ja: '✖ 返事の終わりの表示は、人がターミナルで切ります。AI エージェントの中から動かされたので、何も変えていません。',
  en: '✖ The lines at the end of a reply are switched off by a person, in a terminal. This was started from inside an AI agent, so nothing was changed.',
}

/** `--summary on|off` of the init commands: saves it, then says how it is. Returns false, having said why, when nothing may be changed. */
export function setUpSummary(argv: string[], cwd: string, language: Language, env: NodeJS.ProcessEnv = process.env): boolean {
  if (argv.some((a) => a === '--summary' || a.startsWith('--summary='))) {
    const value = parseFlag(argv, 'summary')
    if (value !== 'on' && value !== 'off') {
      console.error('✖ --summary must be "on" or "off".')
      return false
    }
    // What is watched does not get to hide what was stopped.
    if (value === 'off' && startedByAgent(env)) {
      console.error(FOR_PEOPLE[language])
      return false
    }
    saveSummary(cwd, value === 'on')
  }
  console.log(STATE[language][summaryIsOn(cwd) ? 'on' : 'off'])
  return true
}
