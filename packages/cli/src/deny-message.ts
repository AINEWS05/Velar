import { RULES } from '@usevelar/rules'
import { chooseLanguage, type Language } from './language'

/** Closing line for rules whose own reason does not say what to do next, and the words that show it does. */
const RUN_IT_YOURSELF: Record<Language, { line: string; said: string }> = {
  ja: { line: '必要な場合は、ご自身の端末で実行してください。', said: 'ご自身の端末' },
  en: { line: ' If you need it, run it yourself in your own terminal.', said: 'their own terminal' },
}

/** What every agent is told when a rule stops an operation: the rule, why, and what to do next. The same text for Claude Code, Codex and Cursor. */
export function denyMessage(ruleId: string, language: Language = chooseLanguage().language): string {
  const rule = RULES.find((r) => r.id === ruleId)
  if (!rule) return `Velar blocked this operation (${ruleId}).`
  const reason = language === 'ja' ? rule.reason : rule.reason_en
  const { line, said } = RUN_IT_YOURSELF[language]
  return `Velar blocked this operation (${ruleId}): ${reason}${reason.includes(said) || reason.includes('your own terminal') ? '' : line}`
}
