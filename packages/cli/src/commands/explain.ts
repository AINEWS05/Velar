import { evaluate } from '@usevelar/rules'
import type { NormalizedOperation, RiskLevel } from '@usevelar/shared'
import { ALTERNATIVES } from '../alternatives'
import { classifyPayload } from '../classify'
import { ruleById } from '../judge-call'
import { chooseLanguage, type Language } from '../language'
import type { Policy } from '../policy'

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
  /** The rule that an exception in velar.yaml takes out here. Absent = none. */
  exception?: string
  /** Why an exception in velar.yaml does not hold here. Absent = there is none for it. */
  noException?: { ja: string; en: string }
}

/** `policy`: the velar.yaml of the folder. */
export function explain(command: string, cwd: string = process.cwd(), policy: Policy | null = null): Explanation {
  const { operation } = classifyPayload({ tool_name: 'Bash', tool_input: { command }, cwd })
  // On Windows it is not known here which shell would run it: judged as both.
  const judged: NormalizedOperation = process.platform === 'win32' ? { ...operation, shellDialect: 'auto' } : operation
  const { ruleId, riskLevel, exception }: { ruleId: string; riskLevel: RiskLevel; exception?: string } = policy ? policy.judge(judged) : evaluate(judged)
  const rule = ruleId === 'default-allow' ? undefined : (policy?.added.find((r) => r.id === ruleId) ?? ruleById(ruleId))
  const hint = { ja: policy?.hint(judged, ruleId, 'ja') ?? '', en: policy?.hint(judged, ruleId, 'en').trim() ?? '' }
  return {
    command,
    verdict: VERDICT[riskLevel],
    riskLevel,
    ruleId: rule ? ruleId : null,
    reason: rule ? { ja: rule.reason, en: rule.reason_en } : { ja: '当てはまるルールはありません。そのまま通ります。', en: 'No rule is about this. It goes through.' },
    instead: riskLevel === 'allow' ? null : (ALTERNATIVES[ruleId] ?? null),
    ...(exception ? { exception } : {}),
    ...(hint.ja !== '' ? { noException: hint } : {}),
  }
}

const HEAD: Record<Verdict, Record<Language, string>> = {
  stopped: { ja: '✖ 止めます', en: '✖ Stopped' },
  noted: { ja: '⚠ 通します(記録に残します)', en: '⚠ Goes through (and is noted in the log)' },
  allowed: { ja: '✔ 通します', en: '✔ Goes through' },
}

export function explainCommand(argv: string[], options: { cwd?: string; language?: Language; print?: (line: string) => void; policy?: Policy | null; active?: (language: Language) => string[] } = {}): number {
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
  const { policy = null } = options
  const e = explain(command, options.cwd, policy)
  if (json) {
    const activeExceptions = policy?.exceptions.filter((h) => h.state === 'active').map((h) => h.exception) ?? []
    print(JSON.stringify({ ...e, activeExceptions }, null, 2))
    return 0
  }
  // The language of the person first.
  const first = options.language ?? chooseLanguage().language
  for (const l of first === 'ja' ? (['ja', 'en'] as const) : (['en', 'ja'] as const)) {
    print(`${HEAD[e.verdict][l]}${e.ruleId ? `  (${e.ruleId})` : ''}`)
    print(`  ${l === 'ja' ? '理由' : 'Why'}: ${e.reason[l]}`)
    if (e.exception) print(`  ${l === 'ja' ? `velar.yaml の例外で通ります。例外が無ければ ${e.exception} に当たります。` : `An exception in velar.yaml lets it through. Without it, ${e.exception} applies.`}`)
    if (e.instead) print(`  ${l === 'ja' ? '代わりに' : 'Instead'}: ${e.instead[l]}`)
    if (e.noException) print(`  ${l === 'ja' ? '例外' : 'Exception'}: ${e.noException[l]}`)
    print('')
  }
  for (const line of options.active?.(first) ?? []) print(line)
  print(first === 'ja' ? '判定しただけで、実行していません。' : 'The command was judged, not run.')
  return 0
}
