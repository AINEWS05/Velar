import { evaluate, RULES, type Rule } from '@usevelar/rules'
import { addedRule, rulesWith } from '@usevelar/rules/dist/user-rules'
import type { NormalizedOperation } from '@usevelar/shared'
import { classifyPayload } from './classify'
import type { DoctorCheck } from './doctor'
import type { Language } from './language'
import { loadPolicy, type HeldException, type LoadOptions, type Policy } from './policy'
import { coreOf, dayAfter, dayOf, MAX_DAYS, type RuleException } from './policy-content'
import { activeLines, broken, couldReturn, keptRules, untrusted } from './policy-text'

/**
 * Lines of velar.yaml that do nothing (0.8.0): an exception that has ended, one
 * for an operation that its rule does not stop, one that leaves the operation
 * stopped by another rule, the same thing twice. Nothing is run for this: the
 * commands are judged as texts.
 */
export interface Idle {
  line: number
  ja: string
  en: string
}

/** The rule alone, as evaluate() would use it. */
function meets(ruleId: string, rules: readonly Rule[], op: NormalizedOperation): boolean {
  const rule = rules.find((r) => r.id === ruleId)
  const nothing = RULES.find((r) => r.id === 'default-allow')!
  return !!rule && evaluate(op, [rule, nothing]).ruleId === ruleId
}

/** The operations a target stands for; null = they cannot be told from here (a wildcard, the arguments of a tool). */
function operationsOf(e: RuleException, value: string, root: string): NormalizedOperation[] | null {
  if (e.command) {
    const { operation } = classifyPayload({ tool_name: 'Bash', tool_input: { command: value }, cwd: root })
    return [process.platform === 'win32' ? { ...operation, shellDialect: 'auto' } : operation]
  }
  if (e.path) return /[*?[]/.test(value) ? null : (['file_write', 'file_read'] as const).map((operationType) => ({ operationType, path: value, cwd: root }))
  return /^mcp-.*-argument$/.test(e.rule) ? null : [{ operationType: 'mcp_tool_call', mcpToolName: value, cwd: root }]
}

export const isOver = (h: HeldException): boolean => h.state === 'expired' || h.state === 'too-long'

export function idleLines(policy: Policy, now: number = Date.now()): Idle[] {
  const { written, root } = policy
  if (!written) return []
  const out: Idle[] = []
  const own = written.rules.map((r) => addedRule(r, root))
  const rules = [...own, ...RULES]

  const seenRules = new Map<string, number>()
  written.rules.forEach((r, k) => {
    const same = JSON.stringify((JSON.parse(coreOf(r)) as unknown[]).slice(1))
    const line = written.lines.rules[k]
    const first = seenRules.get(same)
    if (first === undefined) seenRules.set(same, line)
    else out.push({ line, ja: `${r.id} は、${first} 行目のルールと同じ中身です。`, en: `${r.id} says the same as the rule on line ${first}.` })
  })

  const seen = new Map<string, number>()
  for (const { exception: e, state, line } of policy.exceptions) {
    if (state === 'expired') {
      out.push({ line, ja: `${e.rule} の例外は、${e.until} で終わっています。元のルールに戻っています。`, en: `The exception to ${e.rule} ended on ${e.until}. The rule holds again.` })
      continue
    }
    if (state === 'too-long') out.push({ line, ja: `${e.rule} の例外は、期限が ${MAX_DAYS} 日より先なので効きません。今日確かめるなら、${dayAfter(dayOf(now), MAX_DAYS)} までにしてください。`, en: `The exception to ${e.rule} has no effect: it ends more than ${MAX_DAYS} days ahead. For one confirmed today, the last day possible is ${dayAfter(dayOf(now), MAX_DAYS)}.` })
    for (const value of e.command ?? e.path ?? e.mcpTool ?? []) {
      const key = JSON.stringify([e.rule, value])
      const first = seen.get(key)
      if (first !== undefined) {
        out.push({ line, ja: `${e.rule} の「${value}」は、${first} 行目にもあります。`, en: `"${value}" for ${e.rule} is on line ${first} too.` })
        continue
      }
      seen.set(key, line)
      const ops = operationsOf(e, value, root)
      const met = ops?.filter((op) => meets(e.rule, rules, op))
      if (!met) continue
      if (met.length === 0) {
        out.push({ line, ja: `「${value}」は、今は ${e.rule} に当たりません。この例外は何も変えません。`, en: `"${value}" does not meet ${e.rule} as things are. This exception changes nothing.` })
        continue
      }
      // With every exception for the same thing: two rules can stand in the way.
      const without = new Set(written.exceptions.filter((x) => (x.command && e.command && x.command.includes(value)) || (x.path && e.path && x.path.includes(value)) || (x.mcpTool && e.mcpTool && x.mcpTool.includes(value))).map((x) => x.rule))
      const list = rulesWith(own, without, policy.outer)
      const still = met.map((op) => evaluate(op, list)).find((v) => v.riskLevel === 'critical')
      if (still) out.push({ line, ja: `「${value}」は、${e.rule} の例外があっても、${still.ruleId} で止まります。`, en: `"${value}" is stopped by ${still.ruleId}, exception to ${e.rule} or not.` })
    }
  }
  return out.sort((a, b) => a.line - b.line)
}

/** For `velar doctor`: never a failure, since Velar's own rules hold in any case. */
export function policyChecks(cwd: string, language: Language, options: LoadOptions = {}): DoctorCheck[] {
  const policy = loadPolicy(cwd, options)
  const ja = language === 'ja'
  // Also as things are on another branch, so this alone is no warning.
  const active = [...activeLines(policy, language), ...(policy && policy.earlier.length > 0 ? [couldReturn(policy.earlier.length, language)] : [])].join('\n  ')
  if (!policy || (policy.file === 'none' && policy.added.length === 0)) return [{ id: 'policy', level: 'pass', message: `${ja ? 'velar.yaml(自分のルールと例外)はありません。' : 'There is no velar.yaml (rules and exceptions of your own). '}${active}` }]
  if (policy.file === 'broken') return [{ id: 'policy', level: 'warn', message: `${broken(policy.mistakes[0], language)}\n  ${active}` }]
  const count = (risk: string) => policy.rules.filter((r) => r.risk === risk).length
  const waiting = policy.exceptions.filter((h) => h.state === 'untrusted').length
  const over = policy.exceptions.filter(isOver).length
  const notes = [
    ...(waiting > 0 ? [untrusted(language, waiting)] : []),
    ...(policy.kept.length > 0 ? [keptRules(policy.kept.length, language)] : []),
    ...(over > 0 ? [ja ? `期限が切れたか、長すぎて効いていない例外が ${over} 件あります。velar policy check で確かめてください。` : `${over} of the exceptions ${over === 1 ? 'has' : 'have'} ended or would last too long. See velar policy check.`] : []),
  ]
  const head = ja ? `velar.yaml: 足したルール ${policy.rules.length} 本(止める ${count('critical')}、記録だけ ${count('warn')})` : `velar.yaml: ${policy.rules.length} added ${policy.rules.length === 1 ? 'rule' : 'rules'} (${count('critical')} to stop, ${count('warn')} to note)`
  return [{ id: 'policy', level: notes.length > 0 ? 'warn' : 'pass', message: [head, active, ...notes].join('\n  ') }]
}
