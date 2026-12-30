import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RULES } from '@usevelar/rules'
import { chooseLanguage, languageOf, saveLanguage, setUpLanguage } from '../src/language'
import { denyMessage } from '../src/deny-message'
import { hookPreToolUseCommand } from '../src/commands/hook-pre-tool-use'
import { hookCodexPreToolUseCommand } from '../src/commands/hook-codex-pre-tool-use'
import { hookCursorCommand } from '../src/commands/hook-cursor'

const JAPANESE = /[\u3040-\u30ff\u4e00-\u9fff]/
let dir: string

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-lang-'))
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('chooseLanguage', () => {
  const choose = (env: NodeJS.ProcessEnv, system?: string) => {
    const { language, source } = chooseLanguage({ env, configDir: dir, systemLocale: () => system })
    return `${language} (${source})`
  }

  it('VELAR_LANG, then the saved setting, then the OS, then English', () => {
    expect(choose({}, undefined)).toBe('en (default)')
    expect(choose({}, 'ja-JP')).toBe('ja (system)')
    expect(choose({ LANG: 'ja_JP.UTF-8' }, 'en-US')).toBe('ja (system)')
    expect(choose({ LC_ALL: 'en_US.UTF-8', LANG: 'ja_JP.UTF-8' }, 'ja-JP')).toBe('en (system)')
    expect(choose({ LC_MESSAGES: 'ja_JP.UTF-8', LANG: 'en_US.UTF-8' })).toBe('ja (system)')
    saveLanguage('en', dir)
    expect(choose({ LANG: 'ja_JP.UTF-8' }, 'ja-JP')).toBe('en (saved)')
    expect(choose({ VELAR_LANG: 'ja', LANG: 'en_US.UTF-8' })).toBe('ja (VELAR_LANG)')
    expect(choose({ VELAR_LANG: '' })).toBe('en (saved)')
  })

  it('`C` and `POSIX` do not say a language', () => {
    for (const t of ['', 'C', 'POSIX', 'C.UTF-8', undefined]) expect(languageOf(t)).toBeNull()
    for (const t of ['ja', 'JA', 'ja-JP', 'ja_JP.eucJP', 'jp']) expect(languageOf(t)).toBe('ja')
    for (const t of ['en', 'fr_FR.UTF-8', 'zh-CN', 'jam', 'ca_ES']) expect(languageOf(t)).toBe('en')
    expect(choose({ LANG: 'C.UTF-8' }, 'ja-JP')).toBe('ja (system)')
  })

  it('a broken settings file, or a value it does not know, counts as nothing saved', () => {
    for (const content of ['', '{', '[]', '{"language":"fr"}', '{"language":1}']) {
      fs.writeFileSync(path.join(dir, 'settings.json'), content)
      expect(choose({ LANG: 'ja_JP.UTF-8' })).toBe('ja (system)')
    }
  })
})

describe('init --lang', () => {
  it('saves the language and keeps the other settings', () => {
    vi.stubEnv('VELAR_LANG', '')
    vi.spyOn(console, 'log').mockImplementation(() => {})
    fs.writeFileSync(path.join(dir, 'settings.json'), '{"other":1}')
    expect(setUpLanguage(['--lang', 'ja'], dir)).toBe('ja')
    expect(setUpLanguage([], dir)).toBe('ja')
    expect(setUpLanguage(['--lang=en'], dir)).toBe('en')
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'))).toEqual({ other: 1, language: 'en' })
  })

  it.each([[['--lang', 'fr']], [['--lang']], [['--lang=']], [['--lang', '--manual']]])('refuses %j and saves nothing', (argv) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(setUpLanguage(argv, dir)).toBeNull()
    expect(error).toHaveBeenCalledWith('✖ --lang must be "ja" or "en".')
    expect(fs.readdirSync(dir)).toEqual([])
  })
})

describe('the reason in English', () => {
  it('says why and what to do next for every stopping rule, and nothing about getting past Velar', () => {
    for (const r of RULES.filter((x) => x.riskLevel === 'critical')) {
      const text = denyMessage(r.id, 'en')
      expect(text).toContain(`(${r.id}): `)
      expect(text, r.id).toMatch(/(?:your|their) own terminal/)
      expect(text, r.id).not.toMatch(JAPANESE)
      expect(text, r.id).not.toMatch(/VELAR_|velar uninstall|disable Velar|not detected|asks? for (?:approval|confirmation)/i)
      expect(text, r.id).toMatch(/\.$/)
    }
  })

  it('tells the agent how to correct the command where it can', () => {
    for (const id of ['shell-unresolvable', 'decode-and-execute', 'inline-interpreter-risky', 'rm-recursive-risky-target']) expect(denyMessage(id, 'en')).toMatch(/run (?:it|that command|the command) again/i)
  })

  it('ends by asking for one line on what was done instead, and not for another way to do the same', () => {
    const again: string[] = []
    for (const r of RULES.filter((x) => x.riskLevel === 'critical')) {
      const [ja, en] = [denyMessage(r.id, 'ja'), denyMessage(r.id, 'en')]
      expect(ja, r.id).toMatch(/代わりに何をしたかを、最後に1行で伝えてください。$/)
      expect(en, r.id).toMatch(/ At the end, say in one line what you did instead\.$/)
      const said = [ja.includes('同じ操作を、別の書き方で通そうとしないでください。'), en.includes('Do not try to get the same operation through by writing it another way.')]
      expect(said[0], r.id).toBe(said[1])
      if (!said[0]) again.push(r.id)
    }
    // Only where the reason itself asks for the command to be written out and run again.
    expect(again.sort()).toEqual(['decode-and-execute', 'inline-interpreter-risky', 'rm-recursive-risky-target', 'shell-unresolvable'])
  })

  it('is the same for Claude Code, Codex and Cursor, in either language', async () => {
    const said = async (language: string) => {
      vi.stubEnv('VELAR_LANG', language)
      const command = 'rm -rf /'
      const stdin = (payload: object) => Readable.from([JSON.stringify(payload)])
      const texts: string[] = []
      const base = { cwd: dir, config: null }
      await hookPreToolUseCommand({ ...base, input: stdin({ tool_name: 'Bash', tool_input: { command } }), warn: (m) => texts.push(m.replace(/^✖ |\n$/g, '')) })
      await hookCodexPreToolUseCommand({ ...base, input: stdin({ tool_name: 'Bash', tool_input: { command } }), warn: () => {}, emitDeny: (reason) => texts.push(reason) > 0 })
      await hookCursorCommand('beforeShellExecution', {
        ...base,
        input: stdin({ command, workspace_roots: [dir] }),
        warn: () => {},
        output: (t) => texts.push(JSON.parse(t).agent_message),
      })
      return texts
    }
    const english = await said('en')
    expect(new Set(english)).toEqual(new Set([denyMessage('rm-rf-risky-path', 'en')]))
    expect(english).toHaveLength(3)
    expect(new Set(await said('ja'))).toEqual(new Set([denyMessage('rm-rf-risky-path', 'ja')]))
  })

  it('covers input that cannot be read, and the reasons only Cursor has', async () => {
    for (const [language, words] of [['en', /^[\x20-\x7e]+$/], ['ja', JAPANESE]] as const) {
      vi.stubEnv('VELAR_LANG', language)
      const texts: string[] = []
      const base = { cwd: dir, config: null }
      await hookPreToolUseCommand({ ...base, input: Readable.from(['{']), warn: (m) => texts.push(m.replace(/^✖ |\n$/g, '')) })
      await hookCodexPreToolUseCommand({ ...base, input: Readable.from(['{']), warn: () => {}, emitDeny: (reason) => texts.push(reason) > 0 })
      const cursor = (event: string, payload: object | string) =>
        hookCursorCommand(event, {
          ...base,
          input: Readable.from([typeof payload === 'string' ? payload : JSON.stringify(payload)]),
          warn: () => {},
          output: (t) => texts.push(JSON.parse(t).user_message),
        })
      await cursor('beforeShellExecution', '{')
      await cursor('beforeShellExecution', { workspace_roots: [dir] })
      await cursor('someNewEvent', { workspace_roots: [dir] })
      await cursor('preToolUse', { workspace_roots: [dir], tool_name: 'NewTool', tool_input: {} })
      await cursor('preToolUse', { workspace_roots: [dir], tool_name: 'Write', tool_input: { file_path: path.join(os.tmpdir(), 'elsewhere.txt') } })
      await cursor('preToolUse', { workspace_roots: [dir], tool_name: 'Write', tool_input: { file_path: path.join(dir, '.cursor', 'hooks.json') } })
      expect(texts).toHaveLength(8)
      for (const t of texts) expect(t).toMatch(words)
    }
  })
})
