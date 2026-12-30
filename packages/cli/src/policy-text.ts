import type { TakenBack } from '@usevelar/rules/dist/policy-restore'
import type { AddedRule } from '@usevelar/rules/dist/user-rules'
import type { Language } from './language'
import { MAX_DAYS, type RuleException } from './policy-content'
import type { HeldException, Policy } from './policy'
import type { Mistake } from './policy-yaml'

/** What Velar says about velar.yaml (0.8.0), in both languages. */

type T = Record<Language, string>
const in2 = (language: Language, t: T): string => t[language]

// ── to the agent, behind the reason of a stop ───────────────────────────────

const ASK: T = { ja: '人がターミナルで velar policy trust を実行すると効きます。', en: 'It takes effect when a person runs velar policy trust in a terminal.' }

/** Without `count`: about the operation that was just stopped. */
export function untrusted(language: Language, count?: number): string {
  if (count === undefined) return in2(language, { ja: `velar.yaml に、この操作の例外が書いてありますが、人がまだ確かめていないので効いていません。${ASK.ja}`, en: ` There is an exception for this in velar.yaml, but no person has confirmed it yet, so it has no effect. ${ASK.en}` })
  return in2(language, {
    ja: `velar.yaml の例外 ${count} 件は、まだ効いていません。中身を確かめてから、人がターミナルで velar policy trust を実行すると効きます。`,
    en: `${count === 1 ? 'One exception' : `${count} exceptions`} in velar.yaml ${count === 1 ? 'has' : 'have'} no effect yet. Read ${count === 1 ? 'it' : 'them'}; it takes effect when a person runs velar policy trust in a terminal.`,
  })
}
export const expired = (until: string, language: Language): string => in2(language, { ja: `velar.yaml にあるこの操作の例外は、${until} で終わっています。`, en: ` The exception for this in velar.yaml ended on ${until}.` })
export const tooLong = (language: Language): string => in2(language, { ja: `velar.yaml にあるこの操作の例外は、期限が ${MAX_DAYS} 日より先なので効きません。`, en: ` The exception for this in velar.yaml has no effect: it ends more than ${MAX_DAYS} days from now.` })
export const differs = (command: string, root: string, language: Language): string =>
  in2(language, {
    ja: `このルールには、人が確かめた例外があります。フォルダ ${root} で、このコマンドだけを、このとおりに実行した時に通ります: ${command}`,
    en: ` A person has confirmed an exception to this rule. It holds in the folder ${root}, for this command alone and exactly as written: ${command}`,
  })

const TAKEN_BACK: Record<TakenBack, T> = {
  named: { ja: 'git で velar.yaml を戻す操作です。', en: ' This has git put velar.yaml back.' },
  changed: { ja: 'velar.yaml に、まだコミットしていない変更があり、この操作で消えます。', en: ' velar.yaml has a change that is not committed, and this would throw it away.' },
  older: { ja: 'この操作で、velar.yaml が別の版に変わります。', en: ' This puts another version of velar.yaml in its place.' },
  unknown: { ja: 'velar.yaml が変わる操作かどうかを、git に聞けませんでした。', en: ' git could not be asked whether this changes velar.yaml.' },
}
/** git would take back what a person wrote: how to do the rest of it. */
export const takenBack = (kind: TakenBack | null, language: Language): string =>
  kind === null
    ? ''
    : in2(language, TAKEN_BACK[kind]) +
      in2(language, {
        ja: "velar.yaml を除いて実行してください(例: git checkout -- . ':!velar.yaml'、git stash push -- . ':!velar.yaml')。除けない時は、人に頼んでください。",
        en: " Leave velar.yaml out of it (for example git checkout -- . ':!velar.yaml', or git stash push -- . ':!velar.yaml'). Where that is not possible, ask the person.",
      })

// ── to the person ───────────────────────────────────────────────────────────

export const mistakeText = (m: Mistake, language: Language): string => (m.line === null ? m[language] : in2(language, { ja: `${m.line} 行目: ${m.ja}`, en: `line ${m.line}: ${m.en}` }))

export const broken = (m: Mistake, language: Language): string =>
  in2(language, {
    ja: `velar.yaml が読めないので、使っていません。Velar の組み込みのルールで判定しています。${mistakeText(m, 'ja')} 全部を見るには velar policy check を実行してください。`,
    en: `velar.yaml cannot be read and is not used. Operations are judged by Velar's own rules. ${mistakeText(m, 'en')} To see all of it, run velar policy check.`,
  })

export const keptRules = (n: number, language: Language): string =>
  in2(language, {
    ja: `velar.yaml から消えたか変わったルール ${n} 本は、人が確かめるまで、前のまま効いています。それでよければ、人がターミナルで velar policy trust を実行してください。`,
    en: `${n === 1 ? 'One rule' : `${n} rules`} that ${n === 1 ? 'was' : 'were'} taken out of velar.yaml or changed still ${n === 1 ? 'holds' : 'hold'} as before. If that is meant, a person runs velar policy trust in a terminal.`,
  })

/** Exceptions that could come back with an older version of the file. */
export const couldReturn = (n: number, language: Language): string =>
  in2(language, {
    ja: `前に確かめた例外 ${n} 件は、今の velar.yaml では効いていません。ただし、ファイルが確かめた時の中身に戻ると、また効くことがあります。例外を完全にやめる時は、人がターミナルで velar policy trust をもう一度実行してください。`,
    en: `${n === 1 ? 'One exception that was' : `${n} exceptions that were`} confirmed before ${n === 1 ? 'does' : 'do'} not hold with velar.yaml as it is. Should the confirmed version come back, ${n === 1 ? 'it' : 'they'} can hold again. To end ${n === 1 ? 'it' : 'them'} for good, a person runs velar policy trust once more in a terminal.`,
  })

export function targetText(e: RuleException, language: Language): string {
  const [what, values] = e.command ? [{ ja: 'コマンド', en: 'command' }, e.command] : e.path ? [{ ja: 'ファイル', en: 'file' }, e.path] : [{ ja: 'MCP の道具', en: 'MCP tool' }, e.mcpTool ?? []]
  return `${in2(language, what)} ${values.map((v) => (language === 'ja' ? `「${v}」` : `"${v}"`)).join(language === 'ja' ? '' : ', ')}`
}

export const exceptionText = (e: RuleException, language: Language): string =>
  in2(language, {
    ja: `${e.rule}: ${targetText(e, 'ja')}、${e.until} まで、理由「${e.reason}」`,
    en: `${e.rule}: ${targetText(e, 'en')}, until ${e.until}, reason "${e.reason}"`,
  })

export function ruleText(r: AddedRule, language: Language): string {
  const list = (v: string[]) => v.map((x) => (language === 'ja' ? `「${x}」` : `"${x}"`)).join(language === 'ja' ? '' : ', ')
  const parts = [
    ...(r.commandContains ? [in2(language, { ja: `コマンドに${list(r.commandContains)}を含む`, en: `the command contains ${list(r.commandContains)}` })] : []),
    ...(r.pathGlob ? [in2(language, { ja: `ファイル${list(r.pathGlob)}`, en: `file ${list(r.pathGlob)}` })] : []),
    ...(r.mcpTool ? [in2(language, { ja: `MCP の道具${list(r.mcpTool)}`, en: `MCP tool ${list(r.mcpTool)}` })] : []),
  ]
  const what = in2(language, r.risk === 'critical' ? { ja: '止める', en: 'stops' } : { ja: '記録だけ', en: 'only notes' })
  return `${r.id} (${what}): ${parts.join(language === 'ja' ? '、かつ ' : ' and ')}${in2(language, { ja: `、理由「${r.reason}」`, en: `, reason "${r.reason}"` })}`
}

export const heldActive = (policy: Policy | null): HeldException[] => policy?.exceptions.filter((h) => h.state === 'active') ?? []

/** "Exceptions in effect now: none", or one line for each. Said also when there is none, so that nobody has to wonder. */
export function activeLines(policy: Policy | null, language: Language): string[] {
  const active = heldActive(policy)
  const head = in2(language, { ja: 'いま効いている例外: ', en: 'Exceptions in effect now: ' })
  return active.length === 0 ? [head + in2(language, { ja: 'なし', en: 'none' })] : [head + in2(language, { ja: `${active.length} 件`, en: String(active.length) }), ...active.map((h) => `  - ${exceptionText(h.exception, language)}`)]
}
