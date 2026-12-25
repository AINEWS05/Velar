import fs from 'node:fs'
import path from 'node:path'
import { parseFlag } from './argv'
import { defaultConfigDir } from './config'

/**
 * Which language Velar gives its reasons in (2026-12-25). The first of these
 * that says something decides, the same way for Claude Code, Codex and Cursor:
 *   1. the environment variable VELAR_LANG
 *   2. what `velar init --lang ja|en` saved in ~/.velar/settings.json
 *   3. the language of the operating system
 *   4. English
 */
export type Language = 'ja' | 'en'
export type LanguageSource = 'VELAR_LANG' | 'saved' | 'system' | 'default'

/** `ja`, `ja_JP.UTF-8`, `ja-JP` → ja; any other language → en; nothing said (empty, `C`, `POSIX`) → null. */
export function languageOf(tag: string | undefined): Language | null {
  const t = (tag ?? '').trim().toLowerCase()
  if (t === '' || /^(?:c|posix)(?:[._@-]|$)/.test(t)) return null
  return /^(?:ja|jp)(?:[._@-]|$)/.test(t) ? 'ja' : 'en'
}

const settingsPath = (dir: string) => path.join(dir, 'settings.json')

function readSettings(dir: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(settingsPath(dir), 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/** For the whole machine, not for one project: the language belongs to the person. */
export function saveLanguage(language: Language, dir: string = defaultConfigDir()): string {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(settingsPath(dir), JSON.stringify({ ...readSettings(dir), language }, null, 2) + '\n', 'utf8')
  return settingsPath(dir)
}

function systemLocale(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale
  } catch {
    return undefined
  }
}

export interface LanguageOptions {
  env?: NodeJS.ProcessEnv
  /** The folder of settings.json. */
  configDir?: string
  /** What the operating system says when the environment does not (Windows, macOS). */
  systemLocale?: () => string | undefined
}

/** Never throws: a deny must not fail over its language. */
export function chooseLanguage(options: LanguageOptions = {}): { language: Language; source: LanguageSource } {
  const env = options.env ?? process.env
  const said = languageOf(env.VELAR_LANG)
  if (said) return { language: said, source: 'VELAR_LANG' }
  let saved: unknown
  try {
    saved = readSettings(options.configDir ?? defaultConfigDir()).language
  } catch {
    // No home folder.
  }
  if (saved === 'ja' || saved === 'en') return { language: saved, source: 'saved' }
  for (const tag of [env.LC_ALL, env.LC_MESSAGES, env.LANG]) {
    const language = languageOf(tag)
    if (language) return { language, source: 'system' }
  }
  const language = languageOf((options.systemLocale ?? systemLocale)())
  return language ? { language, source: 'system' } : { language: 'en', source: 'default' }
}

const SHOWN: Record<Language, Record<LanguageSource, string>> = {
  ja: { VELAR_LANG: '環境変数 VELAR_LANG', saved: '保存した設定', system: 'OS の言語', default: '既定' },
  en: { VELAR_LANG: 'the environment variable VELAR_LANG', saved: 'your saved setting', system: 'the language of your OS', default: 'the default' },
}

/**
 * `--lang ja|en` of the init commands: saves it, then says which language the
 * reasons come in. Returns null, having said why, when the value is not one
 * of the two.
 */
export function setUpLanguage(argv: string[], configDir?: string): Language | null {
  if (argv.some((a) => a === '--lang' || a.startsWith('--lang='))) {
    const value = parseFlag(argv, 'lang')
    if (value !== 'ja' && value !== 'en') {
      console.error('✖ --lang must be "ja" or "en".')
      return null
    }
    saveLanguage(value, configDir)
  }
  const { language, source } = chooseLanguage({ configDir })
  console.log(
    language === 'ja'
      ? `✔ 止めた理由は日本語で出ます(${SHOWN.ja[source]})。変えるには init に --lang en を付けます。`
      : `✔ Reasons for stopped operations are given in English (${SHOWN.en[source]}). To change this, add --lang ja to init.`,
  )
  return language
}
