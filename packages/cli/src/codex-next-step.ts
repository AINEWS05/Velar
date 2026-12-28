import type { Language } from './language'

/**
 * The one thing that is left to do after Velar's hook was written for Codex:
 * Codex runs no new or changed hook until a person trusts it, and `codex exec`
 * says nothing about that (docs/adapters/codex.md). Always printed last. The
 * two answers are what the screen of 0.180.0 offers, for the folder and then for
 * its hooks (measured 2026-12-27).
 */
const RULE = '━'.repeat(64)

const TEXT: Record<Language, string[]> = {
  ja: ['まだ Codex には効いていません。次にやることは1つです。', '', '  このフォルダで codex を起動し、聞かれたら「Trust and continue」「Trust all and continue」を選ぶ', '', 'それまで Codex は、何も確かめずに操作を動かします。', '済んだら Codex で何か1つ頼み、velar doctor で確かめられます。'],
  en: ['Not in effect for Codex yet. There is one thing left to do:', '', '  Start codex in this folder. When asked, choose "Trust and continue" and "Trust all and continue"', '', 'Until then Codex runs every operation unchecked.', 'After that, ask Codex for anything, and velar doctor will confirm it.'],
}

export const codexNextStep = (language: Language): string => ['', RULE, ...TEXT[language].map((l) => (l === '' ? '' : `  ${l}`)), RULE].join('\n')
