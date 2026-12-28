import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { RULES } from '@usevelar/rules'
import { inFolder } from '../src/coverage'
import { periodOf, reportCommand } from '../src/commands/report'
import { appendRecord, checkRecords } from '../src/record-chain'
import { codeOf, findCode, gatherReport, parseCode, REASONS, reasonOf, velarFolders } from '../src/report'
import { reportBlocks } from '../src/report-text'

/** 0.7.0: `velar report`, the page for whoever ordered the work. */
const NOW = new Date(2026, 11, 20, 15, 0).getTime()
const DAY = 86_400_000
let root = ''
let home = ''
let cwd = ''
let out = ''
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-report-'))
  home = path.join(root, 'home')
  cwd = path.join(root, 'himitsu-anken')
  out = path.join(root, 'out')
  fs.mkdirSync(cwd, { recursive: true })
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }))

interface Event {
  agentName?: string
  matchedRuleId?: string
  riskLevel?: string
  decision?: string
  at?: number
}
const log = (sub = '') => path.join(cwd, sub, '.velar', 'events.jsonl')
const event = (e: Event = {}, sub = '') =>
  appendRecord(
    log(sub),
    {
      timestamp: new Date(e.at ?? NOW - DAY).toISOString(),
      projectName: 'himitsu-anken',
      agentName: e.agentName ?? 'claude-code',
      operationType: 'bash',
      fileBasename: 'kokyaku-meibo.csv',
      matchedRuleId: e.matchedRuleId ?? 'default-allow',
      riskLevel: e.riskLevel ?? 'allow',
      decision: e.decision ?? 'allowed',
      approvalMethod: 'none',
    },
    home,
  )
const stop = (matchedRuleId: string, more: Event = {}) => event({ matchedRuleId, riskLevel: 'critical', decision: 'blocked', ...more })
const hidden = (kinds: object, passedOn = false) =>
  appendRecord(path.join(cwd, '.velar', 'hidden.jsonl'), { timestamp: new Date(NOW - DAY).toISOString(), agentName: 'claude-code', kinds, passedOn }, home)
const period = { since: NOW - 30 * DAY, until: NOW + DAY }
const gather = () => gatherReport({ cwd, home, env: {}, now: NOW, ...period, versionOf: (a) => (a === 'grok-build' ? '1.0.116' : null) })

function run(...argv: string[]): { code: number; text: string; files: string[] } {
  const lines: string[] = []
  const print = (l: string) => void lines.push(l)
  const code = reportCommand(argv, { cwd, home, env: {}, now: NOW, language: 'ja', versionOf: () => null, print, printError: print })
  return { code, text: lines.join('\n'), files: fs.existsSync(out) ? fs.readdirSync(out).sort() : [] }
}
const read = (name: string) => fs.readFileSync(path.join(out, name), 'utf8')

describe('what is counted', () => {
  it('seen, stopped, warned, by reason and by agent', () => {
    event()
    event({ matchedRuleId: 'sudo-command-warn', riskLevel: 'warn' })
    stop('env-file-protection')
    stop('rm-rf-risky-path', { agentName: 'codex' })
    stop('rm-rf-risky-path', { agentName: 'grok-build' })
    stop('shell-unresolvable')
    stop('velar-self-protection')
    stop('a-rule-of-long-ago')
    event({ matchedRuleId: 'terraform-apply-or-destroy', riskLevel: 'critical', decision: 'approved' })
    const d = gather()
    expect(d).toMatchObject({ seen: 9, stopped: 6, warned: 1, allowedByPerson: 1, unreadableLines: 0 })
    expect(Object.fromEntries(d.byReason.filter((r) => r.stopped > 0).map((r) => [r.reason, r.stopped]))).toEqual({ secrets: 1, destructive: 2, velar: 1, unclear: 1, other: 1 })
    expect(d.agents.map((a) => [a.agent, a.seen, a.stopped, a.installedVersion])).toEqual([
      ['claude-code', 7, 4, null],
      ['codex', 1, 1, null],
      ['grok-build', 1, 1, '1.0.116'],
    ])
  })

  it('an operation that a person was asked about is not called let through', () => {
    event({ matchedRuleId: 'terraform-apply-or-destroy', riskLevel: 'critical', decision: 'asked' })
    expect(gather()).toMatchObject({ seen: 1, stopped: 0, allowedByPerson: 0, asked: 1 })
    expect(read(run('--out', out).files[1])).toContain('実行されたかは分かりません | 1 |')
  })

  it('only the period, and the folders below that an agent worked in', () => {
    event({ at: NOW - 40 * DAY })
    event({ at: NOW + 2 * DAY })
    event()
    event({}, 'packages/api')
    event({}, 'build')
    event({}, 'vendor/app/a/b/c/d/e/f')
    event({}, 'node_modules/x')
    expect(gather()).toMatchObject({ seen: 4, allFolders: true })
    expect(velarFolders(cwd, 3)).toMatchObject({ all: false })
  })

  it('kinds of hidden values, apart from those that were passed on; nothing that is no kind', () => {
    event()
    hidden({ 'github-token': 2, 'named-secret': 1 })
    hidden({ 'named-secret': 3 }, true)
    hidden({ 'my-own-words': 1, jwt: 'x' })
    expect(gather().hidden).toEqual({
      kinds: [
        { kind: 'github-token', count: 2 },
        { kind: 'named-secret', count: 1 },
      ],
      total: 3,
      passedOn: 3,
    })
  })

  it('every rule has a reason of its own, and all of them are counted once', () => {
    const rules = RULES.filter((r) => r.riskLevel !== 'allow')
    for (const r of rules) expect(reasonOf(r.id), r.id).not.toBe('other')
    expect(gather().byReason.reduce((n, r) => n + r.stops + r.warns, 0)).toBe(rules.length)
    for (const id of [undefined, 7, '', 'constructor', '__proto__']) expect(REASONS).toContain(reasonOf(id))
  })

  it('operations that Velar did not see, only of this folder, with the version of the agent', () => {
    const row = (id: string, folder: string) => {
      const at = new Date(NOW - DAY).toISOString()
      return [
        { type: 'assistant', sessionId: 's1', cwd: folder, version: '2.1.358', timestamp: at, message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'ls' } }] } },
        { type: 'user', sessionId: 's1', cwd: folder, version: '2.1.358', timestamp: at, message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } },
      ]
    }
    const logs = path.join(home, '.claude', 'projects', 'p')
    fs.mkdirSync(logs, { recursive: true })
    fs.writeFileSync(path.join(logs, 's1.jsonl'), [...row('a', cwd), ...row('b', path.join(cwd, 'src')), ...row('c', `${cwd}-other`), ...row('d', root)].map((r) => JSON.stringify(r) + '\n').join(''))
    fs.utimesSync(path.join(logs, 's1.jsonl'), new Date(NOW), new Date(NOW))
    const [a] = gather().agents
    expect(a).toMatchObject({ agent: 'claude-code', versions: ['2.1.358'], seen: 0 })
    expect(a.notSeen).toMatchObject({ ran: 2 })
    expect(a.notSeen!.missed + a.notSeen!.cannotTell).toBe(2)
  })

  it('inFolder: a folder with the same beginning is another one', () => {
    const inside = inFolder(cwd)
    expect([cwd, path.join(cwd, 'a', 'b'), path.join(cwd, '..x')].map(inside)).toEqual([true, true, true])
    expect([`${cwd}-other`, root, path.join(cwd, '..', 'x'), 'relative', undefined].map(inside)).toEqual([false, false, false, false, false])
  })
})

describe('the page', () => {
  beforeEach(() => {
    event()
    stop('env-file-protection', { agentName: '<script>alert(1)</script>' })
    hidden({ 'github-token': 1 })
  })

  it('is written twice, as HTML and as Markdown, and never over an earlier one', () => {
    expect(run('--out', out)).toMatchObject({ code: 0 })
    const name = 'velar-report-2026-11-21_2026-12-20-ja'
    expect(run('--out', out).files).toEqual([`${name}-2.html`, `${name}-2.md`, `${name}.html`, `${name}.md`])
  })

  it.each(['ja', 'en'])('%s: no command, no name of a file, a project or a computer, no folder, no rule id', (language) => {
    const { files, text } = run('--out', out, '--lang', language)
    expect(files).toHaveLength(2)
    for (const page of files.map(read)) {
      for (const word of ['himitsu', 'kokyaku', 'alert(1)', 'env-file-protection', os.hostname(), root]) expect(page).not.toContain(word)
      expect(page).toContain('Velar 0.')
    }
    expect(text).toContain(files[0])
  })

  it('the HTML loads nothing, runs nothing and says so to the browser', () => {
    const html = read(run('--out', out).files[0])
    expect(html).toContain(`content="default-src 'none'; style-src 'unsafe-inline'"`)
    expect(html).not.toMatch(/<script|<link|<img|<iframe|\ssrc=|\shref=|https?:|url\(|@import/i)
    expect(html).toContain('<html lang="ja">')
  })

  it.each(['ja', 'en'])('%s: says what it cannot do, that the owner can make everything anew, and no big words', (language) => {
    const page = read(run('--out', out, '--lang', language).files[1])
    const needed =
      language === 'ja'
        ? ['見逃しがあります', '記録を全部作り直せば', '鍵も持っています', 'どこにも送っていません']
        : ['It misses things', 'by making all records anew', 'also holds the key', 'Nothing was sent anywhere']
    for (const words of needed) expect(page).toContain(words)
    expect(page).not.toMatch(/唯一|完全|準拠|防いだ|保証|compliant|guarantee|fully|the only|prevented/i)
    expect(page).not.toMatch(/undefined|NaN|\[object/)
  })

  it('Japanese and English have the same parts and the same numbers', () => {
    const shapes = ['ja', 'en'].map((l) => {
      const page = read(run('--out', out, '--lang', l).files.find((f) => f.endsWith(`-${l}.md`))!)
      return page.split('\n').map((line) => (line.startsWith('|') ? (line.match(/(?<=\| )[\d,]+(?= \|)/g) ?? []).join() : (/^(?:#+|-) /.exec(line)?.[0] ?? line === '')))
    })
    expect(shapes[0]).toEqual(shapes[1])
  })

  it('the time says "Japan time", not the name of the zone; another zone keeps its name', () => {
    const facts = { now: NOW, velarVersion: '0.7.0', system: 'Linux' }
    const text = (language: 'ja' | 'en', timeZone: string) => JSON.stringify(reportBlocks(gather(), language, { ...facts, timeZone }))
    expect(text('ja', 'Asia/Tokyo')).toMatch(/作成: 2026年12月\d+日 \d\d:\d\d\(日本時間\)/)
    expect(text('en', 'Asia/Tokyo')).toMatch(/Made: [^/]*\(Japan time\)/)
    for (const l of ['ja', 'en'] as const) expect(text(l, 'Asia/Tokyo')).not.toContain('Tokyo')
    expect(text('ja', 'Europe/Paris')).toContain('(Europe/Paris)')
  })

  it('says it when the records were changed', () => {
    fs.writeFileSync(log(), fs.readFileSync(log(), 'utf8').replace('"blocked"', '"allowed"'))
    const { text, files } = run('--out', out)
    expect(text).toContain('書き換えの跡')
    expect(read(files[1])).toContain('書き換え、抜き取り、差し込みのどれかの跡が 1 か所')
  })

  it('says since when there are records, when that is after the first day', () => {
    expect(read(run('--out', out).files[1])).toContain('残っている一番古い記録は2026年12月19日のものです')
    expect(read(run('--out', out, '--from', '2026-12-19').files.find((f) => f.includes('12-19_') && f.endsWith('.md'))!)).not.toContain('一番古い記録')
  })

  it('a period without records does not read as "nothing happened"', () => {
    const { text, files } = run('--out', out, '--from', '2025-01-01', '--to', '2025-01-31')
    expect(text).toContain('この期間の記録がありません')
    expect(read(files[1])).toContain('操作が無かったのか、見ていなかったのかは、この報告からは分かりません')
  })
})

describe('the check number', () => {
  const code = () => codeOf(checkRecords(log(), home).last!)
  beforeEach(() => {
    for (let k = 0; k < 4; k++) event()
  })

  it('is found again after more was written, and not after everything was made anew', () => {
    const noted = code()
    expect(noted).toMatch(/^4-[0-9a-f]{16}$/)
    event()
    expect(run('--check', noted)).toMatchObject({ code: 0 })
    fs.rmSync(path.join(cwd, '.velar'), { recursive: true })
    fs.rmSync(path.join(home, '.velar', 'record-heads'), { recursive: true })
    for (let k = 0; k < 5; k++) event({ at: NOW - 2 * DAY })
    const r = run('--check', noted)
    expect(r.code).toBe(1)
    expect(r.text).toContain('見つかりません')
  })

  it('says when something else in the same records was changed', () => {
    const noted = code()
    const lines = fs.readFileSync(log(), 'utf8').split('\n')
    lines[1] = lines[1].replace('"allowed"', '"blocked"')
    fs.writeFileSync(log(), lines.join('\n'))
    expect(findCode(cwd, parseCode(noted)!, home)).toBe('changed')
  })

  it('says when the noted record itself was changed', () => {
    const noted = code()
    const lines = fs.readFileSync(log(), 'utf8').split('\n')
    lines[3] = lines[3].replace('"allowed"', '"blocked"')
    fs.writeFileSync(log(), lines.join('\n'))
    const r = run('--check', noted)
    expect(r.code).toBe(1)
    expect(r.text).toContain('その1つ前の記録が、書き換えられている')
  })

  it('nothing to check with, or no number', () => {
    const noted = code()
    fs.rmSync(path.join(home, '.velar', 'record-key'))
    expect(findCode(cwd, parseCode(noted)!, home)).toBe('cannot-tell')
    for (const bad of ['', '4', '4-xyz', `${noted}0`, `x${noted}`]) expect(run('--check', bad).code).toBe(1)
  })
})

describe('the period', () => {
  const day = (y: number, m: number, d: number) => new Date(y, m - 1, d).getTime()
  it.each<[string[], [number, number] | null]>([
    [[], [day(2026, 11, 21), day(2026, 12, 21)]],
    [['--days', '1'], [day(2026, 12, 20), day(2026, 12, 21)]],
    [['--days=7'], [day(2026, 12, 14), day(2026, 12, 21)]],
    [['--from', '2026-12-01', '--to', '2026-12-31'], [day(2026, 12, 1), day(2027, 1, 1)]],
    [['--from=2026-12-01'], [day(2026, 12, 1), day(2026, 12, 21)]],
    [['--to', '2026-11-30', '--days', '30'], [day(2026, 11, 1), day(2026, 12, 1)]],
    [['--days', '0'], null],
    [['--days'], null],
    [['--days', '1.5'], null],
    [['--from', '2026-02-30'], null],
    [['--from', '2026-12-10', '--to', '2026-12-01'], null],
    [['--from', '2026-12-01', '--days', '3'], null],
    [['--from', 'yesterday'], null],
  ])('%j', (argv, want) => {
    expect(periodOf(argv, NOW)).toEqual(want && { since: want[0], until: want[1] })
  })

  it('an unknown language or period is refused, and nothing is written', () => {
    for (const argv of [['--lang', 'fr'], ['--days', 'x']]) expect(run('--out', out, ...argv)).toMatchObject({ code: 1, files: [] })
  })
})

it('works from the command line', () => {
  event()
  const cli = path.resolve(__dirname, '..', 'dist', 'index.js')
  const text = execFileSync(process.execPath, [cli, 'report', '--days', '3650', '--out', out, '--lang', 'en'], { cwd, encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home, PATH: '' } })
  expect(text).toContain('Nothing was sent anywhere')
  expect(fs.readdirSync(out)).toHaveLength(2)
})
