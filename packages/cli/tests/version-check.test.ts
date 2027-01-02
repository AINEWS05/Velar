/** What npm answers is only shown, and only as harmless text (0.8.0). */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { connectedText } from '../src/connected'
import { plainText } from '../src/plain-text'
import { fetchLatestPublishedVersion, MAX_CHANGE_LENGTH, MAX_CHANGES, type VersionCheckFetchFn } from '../src/version-check'

const answer = (body: unknown): VersionCheckFetchFn => async () => ({ ok: true, json: async () => body })
const latest = (body: unknown) => fetchLatestPublishedVersion(answer(body))
/** Everything that a terminal acts on, or that is not seen. */
const HARMFUL = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Zl}\p{Zp}]/u

describe('text from elsewhere', () => {
  it.each([
    ['colours', '\u001b[31mred\u001b[0m', 'red'],
    ['clearing the screen and moving up', 'a\u001b[2J\u001b[1A\u001b[2Kb', 'ab'],
    ['a title, a link, the clipboard', 'x\u001b]0;pwned\u0007y\u001b]8;;http://evil.example\u001b\\click\u001b]8;;\u001b\\\u001b]52;c;ZWNobw==\u0007z', 'xyclickz'],
    ['the same in one byte', 'x\u009b31my\u009d0;t\u009cz', 'xyz'],
    ['an escape that is cut off', 'x\u001b[', 'x'],
    ['more lines', 'one\r\n✔ all checks passed\ttwo\u2028three', 'one ✔ all checks passed two three'],
    ['backspace', 'safe\b\b\b\bevil', 'safeevil'],
    ['the other direction', 'a\u202egnp.exe\u2066b\u200f', 'agnp.exeb'],
    ['nothing to see', 'a\u200b\u200d\ufeff\u00adb\u{e0041}', 'ab'],
    ['a pile of marks', `e${'\u0301'.repeat(40)}x`, 'e\u0301\u0301x'],
    ['ordinary text', '返事の終わりに、止めたものを1〜3行で出します。', '返事の終わりに、止めたものを1〜3行で出します。'],
  ])('%s', (_name, text, expected) => {
    expect(plainText(text, 100)).toBe(expected)
    expect(plainText(text, 100)).not.toMatch(HARMFUL)
  })

  it('is cut by characters, not in the middle of one, and is nothing when it is no text', () => {
    expect(plainText('あ'.repeat(200), 10)).toBe(`${'あ'.repeat(9)}…`)
    expect([...plainText('𠮷'.repeat(50), 10)]).toHaveLength(10)
    expect(plainText('𠮷'.repeat(500), 10)).not.toMatch(/\p{Cs}/u)
    for (const v of [undefined, null, 7, {}, ['x'], '\u0000 \u200b']) expect(plainText(v, 10)).toBe('')
  })
})

describe('the newest version', () => {
  it('gives at most three lines of each language, each cut', async () => {
    const r = await latest({ version: '0.9.0', velar: { changes: { ja: ['一', '\u001b[31m二', '', '三', '四'], en: ['x'.repeat(5000)] } } })
    expect(r?.changes.ja).toEqual(['一', '二', '三'])
    expect(r?.changes.en).toHaveLength(1)
    expect([...r!.changes.en[0]]).toHaveLength(MAX_CHANGE_LENGTH)
  })

  it('a language that is missing gets the other one', async () => {
    expect((await latest({ version: '0.9.0', velar: { changes: { en: ['new'] } } }))?.changes).toEqual({ ja: ['new'], en: ['new'] })
  })

  it.each([[undefined], ['text'], [['a', 'b']], [{ ja: 'text', en: { 0: 'x' } }], [{ ja: [{}, 7, null] }]])('changes in another form are none: %j', async (changes) => {
    expect((await latest({ version: '0.9.0', velar: { changes } }))?.changes).toEqual({ ja: [], en: [] })
  })

  it('a version that is none, or an answer that is none, is no answer', async () => {
    for (const version of ['0.9.0\u001b[2J', '9.9.9; rm x', 'latest', '', 9]) expect(await latest({ version })).toBeNull()
    for (const body of [null, [], 'x', 7]) expect(await latest(body)).toBeNull()
    expect((await latest({ version: '0.9.0', velar: { securityAdvisory: 'a\u001b]0;x\u0007\nb' } }))?.securityAdvisory).toBe('a b')
  })

  it('asks once, at the address of before, and does not wait for an answer that does not come', async () => {
    const asked = vi.fn(answer({ version: '0.9.0' }))
    await fetchLatestPublishedVersion(asked)
    expect(asked.mock.calls.map((c) => c[0])).toEqual(['https://registry.npmjs.org/@usevelar/cli/latest'])

    let signal: AbortSignal | undefined
    const never: VersionCheckFetchFn = (_url, init) => ((signal = init?.signal), new Promise(() => {}))
    const halfway: VersionCheckFetchFn = async () => ({ ok: true, json: () => new Promise(() => {}) })
    expect(await fetchLatestPublishedVersion(never, '@usevelar/cli', 30)).toBeNull()
    expect(signal?.aborted).toBe(true)
    expect(await fetchLatestPublishedVersion(halfway, '@usevelar/cli', 30)).toBeNull()
  })

  it('what this package says of itself fits as it is, in both languages', () => {
    const { changes } = (JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')) as { velar: { changes: Record<string, string[]> } }).velar
    expect(Object.keys(changes).sort()).toEqual(['en', 'ja'])
    for (const list of Object.values(changes)) {
      expect(list.length).toBeGreaterThan(0)
      expect(list.length).toBeLessThanOrEqual(MAX_CHANGES)
      for (const line of list) expect(plainText(line, MAX_CHANGE_LENGTH)).toBe(line)
    }
    expect(changes.ja).toHaveLength(changes.en.length)
  })

  it('the security notice, which doctor of an older version shows, fits as it is and names the global install', () => {
    const { securityAdvisory } = (JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')) as { velar: { securityAdvisory: string } }).velar
    expect(plainText(securityAdvisory, 300)).toBe(securityAdvisory)
    expect(securityAdvisory).toContain('npm install -g @usevelar/cli@latest')
  })
})

describe('connected', () => {
  const config = { token: 'vlr_not_a_real_token_1234', orgId: 'org_test' }

  it.each([
    ['ja', ['送るもの: ', '送らないもの: ', '送り先: ', '外し方: ']],
    ['en', ['Sent: ', 'Never sent: ', 'Sent to: ', 'To disconnect: ']],
  ] as const)('says in four lines what is sent, what is not, where to and how to end it: %s', (language, begin) => {
    const [head, ...lines] = connectedText(config, language, '/h/.velar').split('\n')
    expect(head).toContain('org_test')
    expect(lines).toHaveLength(4)
    lines.forEach((l, k) => expect(l.trim().startsWith(begin[k]), l).toBe(true))
    expect(lines[2]).toContain('https://usevelar.com')
    expect(lines[3]).toContain(path.join('/h/.velar', 'config.json'))
    expect(lines.join()).not.toContain('vlr_')
  })

  it('names the server that is really used', () => {
    expect(connectedText({ ...config, apiBaseUrl: 'https://velar.example' }, 'en')).toContain('Sent to: https://velar.example')
    vi.stubEnv('VELAR_API_URL', 'https://other.example')
    expect(connectedText({ ...config, apiBaseUrl: 'https://velar.example' }, 'ja')).toContain('送り先: https://other.example')
    vi.unstubAllEnvs()
  })
})
