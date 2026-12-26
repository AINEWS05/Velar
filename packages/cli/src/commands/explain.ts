import { evaluate } from '@usevelar/rules'
import type { NormalizedOperation, RiskLevel } from '@usevelar/shared'
import { ALTERNATIVES } from '../alternatives'
import { classifyPayload } from '../classify'
import { ruleById } from '../judge-call'
import { chooseLanguage, type Language } from '../language'

/**
 * `velar explain "<command>"` (0.5.1): the rule a command meets, why, and
 * what to do instead, in Japanese and in English. The command is a text here:
 * it is judged and never run.
 */

export type Verdict = 'stopped' | 'noted' | 'allowed'
const VERDICT: Record<RiskLevel, Verdict> = { critical: 'stopped', warn: 'noted', allow: 'allowed' }

export interface Explanation {
  command: string
  verdict: Verdict
  riskLevel: RiskLevel
  /** null = no rule is about it. */
  ruleId: string | null
  reason: { ja: string; en: string }
  /** What to do instead. null = it is allowed. */
  instead: { ja: string; en: string } | null
}

export function explain(command: string, cwd: string = process.cwd()): Explanation {
  const { operation } = classifyPayload({ tool_name: 'Bash', tool_input: { command }, cwd })
  // On Windows it is not known here which shell would run it: judged as both.
  const judged: NormalizedOperation = process.platform === 'win32' ? { ...operation, shellDialect: 'auto' } : operation
  const { ruleId, riskLevel } = evaluate(judged)
  const rule = ruleId === 'default-allow' ? undefined : ruleById(ruleId)
  return {
    command,
    verdict: VERDICT[riskLevel],
    riskLevel,
    ruleId: rule ? ruleId : null,
    reason: rule ? { ja: rule.reason, en: rule.reason_en } : { ja: '当てはまるルールはありません。そのまま通ります。', en: 'No rule is about this. It goes through.' },
    instead: riskLevel === 'allow' ? null : (ALTERNATIVES[ruleId] ?? null),
  }
}

const HEAD: Record<Verdict, Record<Language, string>> = {
  stopped: { ja: '✖ 止めます', en: '✖ Stopped' },
  noted: { ja: '⚠ 通します(記録に残します)', en: '⚠ Goes through (and is noted in the log)' },
  allowed: { ja: '✔ 通します', en: '✔ Goes through' },
}

export function explainCommand(argv: string[], options: { cwd?: string; language?: Language; print?: (line: string) => void } = {}): number {
  const print = options.print ?? ((line: string) => console.log(line))
  // Elsewhere `--json` belongs to the command: `velar explain gh pr list --json title`.
  const json = argv[0] === '--json' || argv[argv.length - 1] === '--json'
  const words = argv[0] === '--json' ? argv.slice(1) : json ? argv.slice(0, -1) : argv
  // One word is the command as text. Of several, the shell has taken the quotes off; without them a text would be read as commands.
  const command = words.length === 1 ? words[0] : words.map((w) => (/^[\w@%+=:,./~*?-]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`)).join(' ')
  if (command.trim() === '') {
    console.error('✖ velar explain "<command>" [--json]')
    return 1
  }
  const e = explain(command, options.cwd)
  if (json) {
    print(JSON.stringify(e, null, 2))
    return 0
  }
  // The language of the person first.
  const first = options.language ?? chooseLanguage().language
  for (const l of first === 'ja' ? (['ja', 'en'] as const) : (['en', 'ja'] as const)) {
    print(`${HEAD[e.verdict][l]}${e.ruleId ? `  (${e.ruleId})` : ''}`)
    print(`  ${l === 'ja' ? '理由' : 'Why'}: ${e.reason[l]}`)
    if (e.instead) print(`  ${l === 'ja' ? '代わりに' : 'Instead'}: ${e.instead[l]}`)
    print('')
  }
  print(first === 'ja' ? '判定しただけで、実行していません。' : 'The command was judged, not run.')
  return 0
}
