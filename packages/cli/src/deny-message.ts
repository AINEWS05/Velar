import { RULES, type Rule } from '@usevelar/rules'
import { chooseLanguage, type Language } from './language'

/** Closing line for rules whose own reason does not say what to do next, and the words that show it does. */
const RUN_IT_YOURSELF: Record<Language, { line: string; said: string }> = {
  ja: { line: '必要な場合は、ご自身の端末で実行してください。', said: 'ご自身の端末' },
  en: { line: ' If you need it, run it yourself in your own terminal.', said: 'their own terminal' },
}

/**
 * The last words of every reason (0.8.0): the person is to learn what became of
 * the work that was stopped. "What you did instead" must not sound like an
 * invitation to look for another way in, so the sentence before it says that.
 * Only where the reason itself asks to write the command out and run it again,
 * that sentence would contradict it, and is left out.
 */
const AFTERWARDS: Record<Language, { noWayAround: string; tell: string; again: RegExp }> = {
  ja: { noWayAround: '同じ操作を、別の書き方で通そうとしないでください。', tell: '代わりに何をしたかを、最後に1行で伝えてください。', again: /実行し直してください/ },
  en: { noWayAround: ' Do not try to get the same operation through by writing it another way.', tell: ' At the end, say in one line what you did instead.', again: /\brun (?:it|that command|the command) again\b/i },
}

/** What every agent is told when a rule stops an operation: the rule, why, what to do next, and to say what it did instead. The same text for Claude Code, Codex and Cursor. */
export function denyMessage(ruleId: string, language: Language = chooseLanguage().language, added: readonly Rule[] = []): string {
  const rule = [...added, ...RULES].find((r) => r.id === ruleId)
  if (!rule) return `Velar blocked this operation (${ruleId}).`
  const reason = language === 'ja' ? rule.reason : rule.reason_en
  const { line, said } = RUN_IT_YOURSELF[language]
  const { noWayAround, tell, again } = AFTERWARDS[language]
  const next = reason.includes(said) || reason.includes('your own terminal') ? '' : line
  return `Velar blocked this operation (${ruleId}): ${reason}${next}${again.test(reason) ? '' : noWayAround}${tell}`
}
