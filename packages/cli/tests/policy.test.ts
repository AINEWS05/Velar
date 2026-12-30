import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import type { NormalizedOperation } from '@usevelar/shared'
import { explain, explainCommand } from '../src/commands/explain'
import { hookCodexPreToolUseCommand } from '../src/commands/hook-codex-pre-tool-use'
import { hookCursorCommand } from '../src/commands/hook-cursor'
import { hookPreToolUseCommand } from '../src/commands/hook-pre-tool-use'
import { policyCommand } from '../src/commands/policy'
import type { Language } from '../src/language'
import { loadPolicy } from '../src/policy'
import { policyChecks } from '../src/policy-check'
import { policyFor } from '../src/policy-find'
import { activeLines } from '../src/policy-text'
import { readTrust, trustFile } from '../src/policy-trust'
import { gatherReport } from '../src/report'
import { reportBlocks, toMarkdown } from '../src/report-text'
import { buildActionEnvelope } from '../src/wire-mapper'

/**
 * velar.yaml (0.8.0): what makes it stricter holds at once, what makes it weaker
 * only after `velar policy trust`. In pairs: before and after, this and that.
 * Commands are only judged. HOME is a temporary folder (setup-home.ts).
 */
const NOW = new Date(2026, 11, 29, 12, 0).getTime()
const DAY = 86_400_000
let root = ''
let home = ''
let cwd = ''

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'velar-policy-')))
  // The hooks look in the home folder of the process.
  home = path.join(root, 'home')
  cwd = path.join(root, 'proj')
  fs.mkdirSync(home)
  fs.mkdirSync(path.join(cwd, 'sub'), { recursive: true })
  before = process.env.HOME
  process.env.HOME = process.env.USERPROFILE = home
  delete process.env.CLAUDE_PROJECT_DIR
})
let before: string | undefined
afterEach(() => {
  process.env.HOME = process.env.USERPROFILE = before
  delete process.env.CLAUDE_PROJECT_DIR
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 })
})

const write = (text: string, dir = cwd) => fs.writeFileSync(path.join(dir, 'velar.yaml'), text)
const RULE = `rules:
  - id: user-prod-bucket
    risk: critical
    reason: 本番のバケット
    match:
      command_contains: s3://prod-
`
const exception = (rule: string, target: string, until = '2027-01-31') => `  - rule: ${rule}\n    ${target}\n    reason: わけ\n    until: ${until}\n`
const PUBLISH = `exceptions:\n${exception('npm-publish', 'command: npm publish --tag next')}`
const file = (...parts: string[]) => `version: 1\n${parts.join('')}`

const load = (now = NOW, dir = cwd) => loadPolicy(dir, { home, now })!
const bash = (command: string, dir = cwd): NormalizedOperation => ({ operationType: 'bash', command, cwd: dir })
const verdict = (command: string, now = NOW) => load(now).judge(bash(command)).riskLevel

async function policy(args: string[], o: { answers?: string[]; env?: NodeJS.ProcessEnv; tty?: boolean; now?: number; language?: Language } = {}) {
  const lines: string[] = []
  const answers = [...(o.answers ?? ['ためし', 'y'])]
  const asked: string[] = []
  const print = (l: string) => void lines.push(l)
  const code = await policyCommand(args, { cwd, home, env: o.env ?? {}, now: o.now ?? NOW, language: o.language ?? 'ja', isInteractive: o.tty ?? true, prompt: async (q) => (asked.push(q), answers.shift() ?? ''), print, printError: print })
  return { code, text: lines.join('\n'), asked }
}
const trust = (o: Parameters<typeof policy>[1] = {}) => policy(['trust'], o)

describe('stricter at once, weaker after trust', () => {
  it('an own rule stops without anybody confirming it', () => {
    write(file(RULE))
    expect(load().judge(bash('aws s3 ls s3://prod-a'))).toEqual({ ruleId: 'user-prod-bucket', riskLevel: 'critical' })
    expect(verdict('aws s3 cp x s3://dev-a')).not.toBe('critical')
  })

  it('an exception does nothing before, holds after, and only for what it names', async () => {
    write(file(PUBLISH))
    expect(verdict('npm publish --tag next')).toBe('critical')
    expect(load().hint(bash('npm publish --tag next'), 'npm-publish', 'ja')).toContain('velar policy trust')
    expect((await trust()).code).toBe(0)
    expect(load().judge(bash('npm publish --tag next'))).toEqual({ ruleId: 'default-allow', riskLevel: 'allow', exception: 'npm-publish' })
    expect(verdict('  npm publish --tag next\n')).toBe('allow')
    for (const c of ['npm publish', 'npm publish --tag next --access public', 'npm publish --tag next && rm -rf /', 'cd x && npm publish --tag next', 'npm publish --tag next; npm publish', 'npm  publish --tag next']) expect(verdict(c), c).toBe('critical')
    // The same words in another folder are another package.
    expect(load().judge(bash('npm publish --tag next', path.join(cwd, 'sub'))).riskLevel).toBe('critical')
  })

  it('one character is changed, and the exceptions are off until the next trust', async () => {
    write(file(PUBLISH))
    await trust()
    write(file(PUBLISH) + '# x\n')
    expect(verdict('npm publish --tag next')).toBe('critical')
    expect((await trust()).code).toBe(0)
    expect(verdict('npm publish --tag next')).toBe('allow')
    write(file(PUBLISH))
    // Back to the text of before: the last one that was confirmed counts.
    expect(verdict('npm publish --tag next')).toBe('critical')
  })

  it('a confirmed rule stays when it is taken out, changed, or the file is deleted or broken; an unconfirmed one does not', async () => {
    write(file(RULE))
    write(file())
    expect(loadPolicy(cwd, { home, now: NOW })!.rules).toEqual([])
    write(file(RULE))
    await trust()
    const stops = () => load().judge(bash('aws s3 ls s3://prod-a')).ruleId
    for (const text of [file(), file(RULE.replace('critical', 'warn')), file(RULE.replace('s3://prod-', 's3://prod-x')), 'nonsense', '']) {
      write(text)
      expect(stops(), text).toBe('user-prod-bucket')
      expect(load().judge(bash('aws s3 ls s3://prod-a')).riskLevel, text).toBe('critical')
    }
    fs.rmSync(path.join(cwd, 'velar.yaml'))
    expect(stops()).toBe('user-prod-bucket')
    expect(load().notice('ja')).toContain('前のまま効いています')
    const r = await trust()
    expect(r.text).toContain('外します')
    expect(r.code).toBe(0)
    expect(loadPolicy(cwd, { home, now: NOW })).toBeNull()
    // Other words for the reason are no change of the rule.
    write(file(RULE))
    await trust()
    write(file(RULE.replace('本番のバケット', '別の言い方')))
    expect(load().kept).toEqual([])
  })

  it('without an exception for it, another rule still stops', async () => {
    write(file(`exceptions:\n${exception('git-force-push-protected-branch', 'command: git push --force origin main && npm publish')}`))
    await trust()
    expect(load().judge(bash('git push --force origin main && npm publish'))).toEqual({ ruleId: 'npm-publish', riskLevel: 'critical' })
  })

  it('a rule that only notes: noted before, not after', async () => {
    write(file(`exceptions:\n${exception('package-json-write', 'path: package.json')}`))
    const op: NormalizedOperation = { operationType: 'file_write', path: path.join(cwd, 'package.json') }
    expect(load().judge(op).riskLevel).toBe('warn')
    await trust()
    expect(load().judge(op).riskLevel).toBe('allow')
  })
})

describe('a velar.yaml below another one, as in a repository that was cloned into the project', () => {
  const sub = () => path.join(cwd, 'sub')
  const below = (command: string) => load(NOW, sub()).judge(bash(command, sub()))

  it('does not switch off the rules above, and adds its own', async () => {
    write(file(RULE))
    write(file(RULE.replace('user-prod-bucket', 'user-below').replace('s3://prod-', 's3://below-')), sub())
    expect(below('aws s3 ls s3://prod-a').ruleId).toBe('user-prod-bucket')
    expect(below('aws s3 cp x s3://below-a').ruleId).toBe('user-below')
    // The one below says nothing about the folder above.
    expect(verdict('aws s3 cp x s3://below-a')).not.toBe('critical')
    write('version: 1\n', sub())
    expect(below('aws s3 ls s3://prod-a').ruleId).toBe('user-prod-bucket')
    write('broken', sub())
    expect(below('aws s3 ls s3://prod-a').ruleId).toBe('user-prod-bucket')
  })

  it('its exceptions do not reach a rule above, also one of the same name; those above hold only above', async () => {
    write(file(RULE, PUBLISH))
    await trust()
    write(file(RULE.replace('s3://prod-', 'x'), `exceptions:\n${exception('user-prod-bucket', 'command: aws s3 ls s3://prod-a')}`), sub())
    expect((await policyCommand(['trust'], { cwd: sub(), home, env: {}, now: NOW, language: 'ja', isInteractive: true, prompt: async (q) => (q.includes('[y/N]') ? 'y' : 'わけ'), print: () => {} }))).toBe(0)
    expect(below('aws s3 ls s3://prod-a').riskLevel).toBe('critical')
    expect(below('npm publish --tag next').riskLevel).toBe('critical')
    expect(verdict('npm publish --tag next')).toBe('allow')
  })

  it('says it when the one above cannot be read', () => {
    write('broken')
    write(file(), sub())
    expect(load(NOW, sub()).notice('ja')).toMatch(/proj: velar\.yaml が読めない/)
  })
})

describe('the end of an exception', () => {
  it('holds through its last day and is over on the next, with nobody doing anything', async () => {
    write(file(`exceptions:\n${exception('npm-publish', 'command: npm publish --tag next', '2027-01-05')}`))
    await trust()
    expect(verdict('npm publish --tag next', new Date(2027, 0, 5, 23, 59).getTime())).toBe('allow')
    const late = new Date(2027, 0, 6, 0, 1).getTime()
    expect(verdict('npm publish --tag next', late)).toBe('critical')
    expect(load(late).hint(bash('npm publish --tag next'), 'npm-publish', 'ja')).toContain('2027-01-05 で終わっています')
  })

  it('90 days and no more', async () => {
    for (const [until, code] of [['2027-03-29', 0], ['2027-03-30', 1]] as const) {
      write(file(`exceptions:\n${exception('npm-publish', 'command: npm publish --tag next', until)}`))
      const r = await trust()
      expect(r.code, until).toBe(code)
      expect(verdict('npm publish --tag next'), until).toBe(code === 0 ? 'allow' : 'critical')
      if (code === 1) {
        expect(r.text).toContain('2027-03-29')
        // Nor by waiting until the day has come near enough: the confirmation was refused.
        expect(verdict('npm publish --tag next', NOW + 30 * DAY)).toBe('critical')
      }
    }
  })
})

describe('who can put an exception into effect', () => {
  it('not an agent, and not without a terminal', async () => {
    write(file(PUBLISH))
    for (const env of [{ AI_AGENT: 'x' }, { CLAUDECODE: '1' }, { CODEX_THREAD_ID: 'x' }, { COPILOT_CLI: '1' }, { GROK_AGENT: '1' }]) {
      const r = await trust({ env })
      expect(r).toMatchObject({ code: 1, asked: [] })
      expect(r.text).toContain('人がターミナルで実行します')
    }
    expect(await trust({ tty: false })).toMatchObject({ code: 1, asked: [] })
    expect(fs.existsSync(trustFile(home))).toBe(false)
    expect(verdict('npm publish --tag next')).toBe('critical')
  })

  it('not without a reason or without a yes', async () => {
    write(file(PUBLISH))
    for (const answers of [['', 'y'], ['  ', 'y'], ['x'.repeat(201), 'y'], ['わけ', ''], ['わけ', 'n'], ['わけ', 'nyes']]) expect((await trust({ answers })).code, answers.join()).toBe(1)
    expect(fs.existsSync(trustFile(home))).toBe(false)
    expect((await trust({ answers: ['わけ', 'y'] })).code).toBe(0)
  })

  it('a file that changes while it is being read out is not confirmed', async () => {
    write(file(PUBLISH))
    const lines: string[] = []
    const code = await policyCommand(['trust'], {
      cwd, home, env: {}, now: NOW, language: 'ja', isInteractive: true, print: (l) => lines.push(l), printError: (l) => lines.push(l),
      prompt: async (q) => {
        write(file(PUBLISH.replace('--tag next', '')))
        return q.includes('[y/N]') ? 'y' : 'わけ'
      },
    })
    expect(code).toBe(1)
    expect(lines.join('\n')).toContain('変わりました')
    expect(verdict('npm publish')).toBe('critical')
  })

  it('a record that Velar did not write, or for another folder, counts as none', async () => {
    write(file(PUBLISH))
    await trust()
    const good = fs.readFileSync(trustFile(home), 'utf8')
    const line = JSON.parse(good) as Record<string, unknown>
    // A repository with the same file somewhere else.
    const clone = path.join(root, 'clone')
    fs.mkdirSync(clone)
    write(file(PUBLISH), clone)
    expect(loadPolicy(clone, { home, now: NOW })!.exceptions[0].state).toBe('untrusted')
    // The project is copied, records and all: they lie in the home folder.
    for (const change of [{ file: '0'.repeat(64) }, { reason: 'x' }, { mark: '0'.repeat(64) }, { mark: undefined }, { timestamp: '2030-01-01T00:00:00.000Z' }]) {
      fs.writeFileSync(trustFile(home), JSON.stringify({ ...line, ...change }) + '\n')
      expect(verdict('npm publish --tag next'), JSON.stringify(change)).toBe('critical')
    }
    fs.writeFileSync(trustFile(home), `{"cut off\n${good}`)
    expect(verdict('npm publish --tag next')).toBe('allow')
    fs.rmSync(path.join(home, '.velar', 'record-key'))
    expect(verdict('npm publish --tag next')).toBe('critical')
  })

  it('the record says when, why, what and which file, and nothing about who or where', async () => {
    write(file(RULE, PUBLISH))
    await trust({ answers: ['文書のため', 'y'] })
    const raw = fs.readFileSync(trustFile(home), 'utf8')
    const [{ record }] = [...readTrust(home).values()]
    expect(record).toMatchObject({ timestamp: new Date(NOW).toISOString(), type: 'policy_trust', reason: '文書のため', removed: [], exceptions: [{ rule: 'npm-publish' }], rules: [{ id: 'user-prod-bucket' }] })
    expect(record.file).toMatch(/^[0-9a-f]{64}$/)
    expect(Object.keys(JSON.parse(raw) as object).sort()).toEqual(['branch', 'chain', 'exceptions', 'file', 'folder', 'mark', 'reason', 'removed', 'rules', 'timestamp', 'type'])
    for (const word of [os.userInfo().username, os.hostname(), path.basename(root)]) if (word.length > 3) expect(raw).not.toContain(word)
    if (process.platform !== 'win32') expect(fs.statSync(trustFile(home)).mode & 0o077).toBe(0)
  })
})

describe('a file by where it really lies', () => {
  const workflow = 'path: .github/workflows/docs.yml'
  const at = (p: string, more: Partial<NormalizedOperation> = {}): NormalizedOperation => ({ operationType: 'file_write', path: p, ...more })

  it('this file, and no other', async () => {
    write(file(`exceptions:\n${exception('ci-workflow-write', workflow)}`))
    await trust()
    const p = load()
    for (const f of ['.github/workflows/docs.yml', path.join(cwd, '.github/workflows/docs.yml'), './.github/x/../workflows/docs.yml']) expect(p.judge(at(f)).riskLevel, f).toBe('allow')
    for (const f of ['.github/workflows/ci.yml', path.join(root, 'other/.github/workflows/docs.yml'), 'sub/.github/workflows/docs.yml', '../proj2/.github/workflows/docs.yml']) expect(p.judge(at(f)).riskLevel, f).toBe('critical')
    // Through the shell it is a command, and the exception was for the tools that write files.
    expect(p.judge(bash('echo x > .github/workflows/docs.yml')).riskLevel).toBe('critical')
    // From a folder below: the path begins there.
    expect(loadPolicy(path.join(cwd, 'sub'), { home, now: NOW })!.judge(at('.github/workflows/docs.yml')).riskLevel).toBe('critical')
  })

  it.skipIf(process.platform === 'win32')('a link that leads to another file is that file', async () => {
    write(file(`exceptions:\n${exception('ssh-private-key', 'path: tests/keys/*.pem')}`))
    await trust()
    fs.mkdirSync(path.join(cwd, 'tests/keys'), { recursive: true })
    fs.writeFileSync(path.join(root, 'real.pem'), 'made up')
    fs.writeFileSync(path.join(cwd, 'tests/keys/a.pem'), 'made up')
    fs.symlinkSync(path.join(root, 'real.pem'), path.join(cwd, 'tests/keys/b.pem'))
    fs.symlinkSync(path.join(root, 'nowhere.pem'), path.join(cwd, 'tests/keys/c.pem'))
    const read = (f: string) => load().judge({ operationType: 'file_read', path: f }).riskLevel
    expect(read('tests/keys/a.pem')).toBe('allow')
    expect(read('tests/keys/new.pem')).toBe('allow')
    expect(read('tests/keys/b.pem')).toBe('critical')
    expect(read('tests/keys/c.pem')).toBe('critical')
    expect(read('tests/keys/deep/a.pem')).toBe('critical')
    fs.symlinkSync(root, path.join(cwd, 'tests/out'))
    expect(read('tests/out/real.pem')).toBe('critical')
  })

  it('an MCP tool by its whole name', async () => {
    write(file(`exceptions:\n${exception('mcp-destructive-tool-name', 'mcp_tool: mcp__db__delete_draft')}`))
    await trust()
    const mcp = (name: string) => load().judge({ operationType: 'mcp_tool_call', mcpToolName: name }).ruleId
    expect(mcp('mcp__db__delete_all')).toBe('mcp-destructive-tool-name')
    expect(mcp('mcp__db__delete_draft')).not.toBe('mcp-destructive-tool-name')
  })
})

describe('a file that cannot be read', () => {
  const texts = ['rules', 'version: 1\nrules: x', file(PUBLISH).replace('npm-publish', 'env-file-protection'), file(PUBLISH).replace('until: 2027-01-31', ''), file(RULE).replace('s3://prod-', '&a x'), `version: 1\n#${'x'.repeat(70_000)}`]

  it("is not used, Velar's own rules hold, and it is said", () => {
    for (const text of texts) {
      write(text)
      const p = load()
      expect(p.file, text.slice(0, 40)).toBe('broken')
      expect(p.judge(bash('npm publish --tag next')).riskLevel).toBe('critical')
      expect(p.judge(bash('npm test')).riskLevel).toBe('allow')
      expect(p.judge(bash('aws s3 ls s3://prod-a')).ruleId).not.toBe('user-prod-bucket')
      for (const l of ['ja', 'en'] as const) expect(p.notice(l)).toContain('velar policy check')
    }
  })

  it('not text, a folder, a link to nowhere', () => {
    const p = path.join(cwd, 'velar.yaml')
    fs.writeFileSync(p, Buffer.from([0x76, 0xff, 0xfe, 0x00]))
    expect(load().file).toBe('broken')
    fs.rmSync(p)
    fs.mkdirSync(p)
    expect(load().file).toBe('broken')
    fs.rmdirSync(p)
    if (process.platform === 'win32') return
    fs.symlinkSync(path.join(root, 'nowhere'), p)
    expect(load().file).toBe('broken')
  })

  it('trust refuses it, check lists every mistake', async () => {
    write(file(RULE.replace('critical', 'high'), PUBLISH.replace('2027-01-31', 'soon')))
    const r = await policy(['check'])
    expect(r.code).toBe(1)
    expect(r.text).toMatch(/✖ 4 行目[\s\S]+✖ 12 行目/)
    expect(await trust()).toMatchObject({ code: 1, asked: [] })
  })
})

describe('velar policy check', () => {
  it('nothing to say: ends with 0, also before trust', async () => {
    write(file(RULE, PUBLISH))
    for (const language of ['ja', 'en'] as const) {
      const r = await policy(['check'], { language })
      expect(r.code, r.text).toBe(0)
      expect(r.text).toContain('✔')
      expect(r.text).toContain('velar policy trust')
      if (language === 'en') expect(r.text.replace(/本番のバケット|わけ/g, '')).not.toMatch(/[ぁ-んァ-ヶ一-龠]/)
    }
  })

  it('lines that do nothing: over, too long, no such stop, stopped by another rule, twice', async () => {
    write(
      file(
        RULE,
        '  - id: user-again\n    risk: critical\n    reason: r\n    match:\n      command_contains: s3://prod-\n',
        'exceptions:\n',
        exception('npm-publish', 'command: npm publish', '2026-12-28'),
        exception('npm-publish', 'command: npm publish', '2028-01-01'),
        exception('npm-publish', 'command: npm test'),
        exception('git-force-push-protected-branch', 'command: git push --force origin main && npm publish'),
        exception('ci-workflow-write', 'path: docs/a.md'),
        exception('ci-workflow-write', 'path: .github/workflows/a.yml'),
        exception('ci-workflow-write', 'path: .github/workflows/a.yml'),
        exception('mcp-destructive-tool-name', 'mcp_tool: mcp__a__list'),
      ),
    )
    const r = await policy(['check'])
    expect(r.code).toBe(1)
    const said = r.text.split('\n').filter((l) => /^⚠ \d+ 行目/.test(l))
    expect(said.map((l) => Number(/\d+/.exec(l)![0]))).toEqual([8, 14, 18, 22, 26, 30, 38, 42])
    expect(said[0]).toContain('同じ中身')
    expect(said[1]).toContain('終わっています')
    expect(said[2]).toContain('90 日')
    expect(said[3]).toContain('「npm test」は、今は npm-publish に当たりません')
    expect(said[4]).toContain('npm-publish で止まります')
    expect(said[6]).toContain('34 行目にもあります')
  })

  it('without a file', async () => {
    expect(await policy(['check'])).toMatchObject({ code: 0, text: expect.stringContaining('ありません') as string })
    fs.writeFileSync(path.join(cwd, 'velar.yml'), file(RULE))
    expect((await policy(['check'])).text).toContain('velar.yaml にしてください')
    expect(loadPolicy(cwd, { home, now: NOW })).toBeNull()
  })

  it('trust with nothing to confirm asks nothing', async () => {
    write(file())
    expect(await trust()).toMatchObject({ code: 0, asked: [] })
    write(file(PUBLISH))
    await trust()
    expect(await trust()).toMatchObject({ code: 0, asked: [] })
  })
})

// ── the three hooks ─────────────────────────────────────────────────────────

const input = (o: object) => Readable.from([JSON.stringify(o)])
const events = (dir = cwd) => fs.readFileSync(path.join(dir, '.velar', 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)

/** Every hook with the same command: whether it stops, what the agent is told, and what goes to stdout. */
const HOOKS: Array<[string, (command: string, dir?: string) => Promise<{ stopped: boolean; said: string; out: string }>]> = [
  ['Claude Code', async (command, dir = cwd) => {
    const said: string[] = []
    const out: string[] = []
    const code = await hookPreToolUseCommand({ input: input({ hook_event_name: 'PreToolUse', session_id: 's', transcript_path: '/x', cwd: dir, tool_use_id: 'i', tool_name: 'Bash', tool_input: { command } }), config: null, warn: (m) => said.push(m), out: (m) => out.push(m) })
    return { stopped: code === 2, said: said.join(''), out: out.join('') }
  }],
  ['Codex', async (command, dir = cwd) => {
    const said: string[] = []
    const out: string[] = []
    let stopped = false
    await hookCodexPreToolUseCommand({ input: input({ hook_event_name: 'PreToolUse', session_id: 's', cwd: dir, tool_use_id: 'i', tool_name: 'Bash', tool_input: { command } }), config: null, warn: (m) => said.push(m), out: (m) => out.push(m), emitDeny: () => (stopped = true) })
    return { stopped, said: said.join(''), out: out.join('') }
  }],
  ['Cursor', async (command, dir = cwd) => {
    const said: string[] = []
    const code = await hookCursorCommand('beforeShellExecution', { input: input({ hook_event_name: 'beforeShellExecution', conversation_id: command, generation_id: 'g', workspace_roots: [dir], command, cwd: dir }), output: () => {}, config: null, warn: (m) => said.push(m), env: { VELAR_LANG: 'ja' } })
    return { stopped: code === 2, said: said.join(''), out: '' }
  }],
]

describe.each(HOOKS)('the hook of %s', (name, hook) => {
  it('stops by an own rule and says its reason', async () => {
    write(file(RULE))
    const r = await hook('aws s3 ls s3://prod-a')
    expect(r.stopped).toBe(true)
    expect(r.said).toContain('(user-prod-bucket): このプロジェクトの velar.yaml にあるルールです。書かれている理由:「本番のバケット」')
    expect(r.said).toContain('ご自身の端末')
    expect((await hook('aws s3 ls')).stopped).toBe(false)
    expect(events().at(-2)).toMatchObject({ matchedRuleId: 'user-prod-bucket', decision: 'blocked' })
  })

  it('an exception: stopped before trust with a word about it, through afterwards, and noted', async () => {
    write(file(`exceptions:\n${exception('npm-publish', 'command: npm publish --tag next', new Date(Date.now() + 10 * DAY).toISOString().slice(0, 10))}`))
    const first = await hook('npm publish --tag next')
    expect(first.stopped).toBe(true)
    expect(first.said).toContain('人がまだ確かめていないので効いていません')
    expect((await trust({ now: Date.now() })).code).toBe(0)
    expect((await hook('npm publish --tag next ')).stopped).toBe(false)
    expect(events().at(-1)).toMatchObject({ matchedRuleId: 'default-allow', decision: 'allowed', exception: 'npm-publish' })
    const near = await hook('npm publish --tag next 2>&1 | tail')
    expect(near.stopped).toBe(true)
    expect(near.said).toContain('このコマンドだけを、このとおりに実行した時に通ります: npm publish --tag next')
  })

  it("a broken file: Velar's own rules, said once a day and with every stop", async () => {
    write('rules: [')
    expect((await hook('npm publish')).stopped).toBe(true)
    const ok = await hook('npm test')
    expect(ok.stopped).toBe(false)
    expect(ok.said).toContain('velar.yaml が読めないので、使っていません')
    if (name !== 'Cursor') expect((JSON.parse(ok.out) as { systemMessage: string }).systemMessage).toContain('velar policy check')
    const again = await hook('npm run build')
    expect(again).toEqual({ stopped: false, said: '', out: '' })
    expect((await hook('npm publish ')).said).toContain('velar.yaml が読めない')
    write('rules: [ ')
    expect((await hook('npm run lint')).said).toContain('velar.yaml が読めない')
  })

  it('from a folder below, the rules of the project hold', async () => {
    write(file(RULE))
    expect((await hook('aws s3 ls s3://prod-a', path.join(cwd, 'sub'))).stopped).toBe(true)
  })

  it('without a velar.yaml nothing is different', async () => {
    expect(await policyFor(cwd, home)).toBeNull()
    expect(await hook('npm test')).toEqual({ stopped: false, said: '', out: '' })
    expect((await hook('npm publish')).stopped).toBe(true)
  })
})

describe('which project', () => {
  it('Claude Code says where the session began; the others only leave the variable as they found it', async () => {
    const elsewhere = path.join(root, 'elsewhere')
    fs.mkdirSync(elsewhere)
    write(file(RULE))
    process.env.CLAUDE_PROJECT_DIR = cwd
    const [claude, codex] = HOOKS.map(([, h]) => h)
    expect((await claude('aws s3 ls s3://prod-a', elsewhere)).stopped).toBe(true)
    expect((await codex('aws s3 ls s3://prod-a', elsewhere)).stopped).toBe(false)
  })
})

describe('shown where one looks', () => {
  const active = 'いま効いている例外: '
  const doc = () => policyChecks(cwd, 'ja', { home, now: NOW })[0]

  it('doctor', async () => {
    expect(doc()).toMatchObject({ level: 'pass', message: expect.stringContaining(`${active}なし`) as string })
    write(file(RULE, PUBLISH))
    expect(doc()).toMatchObject({ level: 'warn', message: expect.stringMatching(/足したルール 1 本[\s\S]+なし[\s\S]+まだ効いていません/) as string })
    await trust()
    expect(doc()).toMatchObject({ level: 'pass', message: expect.stringMatching(/いま効いている例外: 1 件[\s\S]+npm-publish[\s\S]+2027-01-31/) as string })
    write('x')
    expect(doc()).toMatchObject({ level: 'warn', message: expect.stringMatching(/読めないので[\s\S]+なし/) as string })
  })

  it('explain', async () => {
    write(file(RULE, PUBLISH))
    const p = () => loadPolicy(cwd, { home, now: NOW })
    expect(explain('npm publish --tag next', cwd, p())).toMatchObject({ verdict: 'stopped', ruleId: 'npm-publish', noException: { ja: expect.stringContaining('trust') as string } })
    expect(explain('aws s3 rm s3://prod-a', cwd, p())).toMatchObject({ verdict: 'stopped', ruleId: 'user-prod-bucket' })
    await trust()
    const e = explain('npm publish --tag next', cwd, p())
    expect(e).toMatchObject({ verdict: 'allowed', exception: 'npm-publish' })
    const lines: string[] = []
    explainCommand(['npm publish --tag next'], { cwd, language: 'ja', print: (l) => lines.push(l), policy: p(), active: (l) => activeLines(p(), l) })
    expect(lines.join('\n')).toMatch(/例外が無ければ npm-publish に当たります[\s\S]+いま効いている例外: 1 件/)
    lines.length = 0
    explainCommand(['--json', 'npm test'], { cwd, print: (l) => lines.push(l), policy: p() })
    expect((JSON.parse(lines[0]) as { activeExceptions: unknown[] }).activeExceptions).toHaveLength(1)
    // Without a velar.yaml it says what it said before.
    expect(Object.keys(explain('npm test', cwd))).toEqual(['command', 'verdict', 'riskLevel', 'ruleId', 'reason', 'instead'])
  })

  it('report: how many and until when, and not for what or why', async () => {
    const page = (language: Language) => {
      const data = gatherReport({ cwd, home, env: {}, now: NOW, since: NOW - 30 * DAY, until: NOW + DAY })
      return { data, text: toMarkdown(reportBlocks(data, language, { now: NOW, timeZone: 'Asia/Tokyo', velarVersion: '0.8.0', system: 'Linux' })) }
    }
    expect(page('ja').text).toContain('ルールの例外: なし')
    expect(page('en').text).toContain('Exceptions to the rules: none')
    write(file(RULE, PUBLISH))
    expect(page('ja').data.exceptions).toEqual([])
    await trust()
    fs.mkdirSync(path.join(cwd, '.velar'))
    fs.writeFileSync(path.join(cwd, '.velar', 'events.jsonl'), ['npm-publish', undefined].map((x) => JSON.stringify({ timestamp: new Date(NOW - DAY).toISOString(), agentName: 'codex', matchedRuleId: 'default-allow', riskLevel: 'allow', decision: 'allowed', exception: x })).join('\n') + '\n')
    const { data, text } = page('ja')
    expect(data).toMatchObject({ seen: 2, excepted: 1, stopped: 0, exceptions: [{ target: 'command', until: '2027-01-31', confirmed: NOW }] })
    expect(data.byReason.find((r) => r.reason === 'own')).toMatchObject({ stops: 1, warns: 0 })
    expect(text).toMatch(/期限つきの例外で通した操作 \| 1 \|/)
    expect(text).toContain('2027年1月31日')
    for (const word of ['npm publish', 'わけ', 'user-prod-bucket', '本番のバケット', 's3://']) expect(text).not.toContain(word)
  })

  it('the dashboard does not get the name of an own rule', () => {
    const envelope = buildActionEnvelope({ tenantId: 'o', projectName: 'p', agentName: 'codex', operation: bash('x'), velarDir: path.join(cwd, '.velar'), matchedRuleId: 'user-prod-acme', riskLevel: 'critical', decision: 'blocked', approvalMethod: 'none', requestedAt: NOW, durationMs: 1, resultStatus: 'decided' })
    expect(envelope.matchedRuleIds).toEqual(['user-rule'])
    expect(JSON.stringify(envelope)).not.toContain('acme')
    expect(envelope.environment).toBe('unknown')
  })
})
