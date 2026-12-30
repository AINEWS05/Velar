/**
 * The lines at the end of a reply (0.8.0). The built CLI runs as the agents run
 * it, in a temporary HOME, with a made-up key. Dangerous commands are only text
 * that is judged; nothing here is run. The inputs have the fields that the real
 * agents sent on 2026-12-29 (docs/design/turn-end.md).
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RULES } from '@usevelar/rules'
import { hookTurnEndCommand } from '../src/commands/hook-turn-end'
import { buildGuardedHookCommand } from '../src/hook-launch'
import { judgedFolder, NO_ANSWER_RULE_ID, noteHidden, startJudging, type JudgedAgent } from '../src/judged-log'
import { takeTurn } from '../src/turn-summary'
import { NAMED_RULES, shortName, turnLines } from '../src/turn-text'
import { notInAnAgent } from './fixtures/not-in-an-agent'

const ENTRY = path.resolve(__dirname, '..', 'dist', 'index.js')
const PRELOAD = path.resolve(__dirname, 'fixtures', 'no-network.cjs').replace(/\\/g, '/')
/** Made up on each run, in the form of a GitHub token: one that repeats itself counts as an example and is not hidden. */
const KEY = 'ghp_' + Array.from(randomBytes(36), (b) => 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'[b % 57]).join('')

let root: string
let home: string
let project: string
let netLog: string
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-turn-'))
  home = path.join(root, 'home')
  project = path.join(root, 'project')
  netLog = path.join(root, 'net.log')
  fs.mkdirSync(home)
  fs.mkdirSync(project)
})
afterEach(() => {
  vi.unstubAllEnvs()
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 })
})

type Json = Record<string, unknown>
type Host = 'claude-code' | 'codex' | 'copilot-cli' | 'copilot-cli through .claude' | 'grok-build'
const HOSTS: Host[] = ['claude-code', 'codex', 'copilot-cli', 'copilot-cli through .claude', 'grok-build']
const SESSION = '11111111-2222-3333-4444-555555555555'

/** What each agent sends before a command, after it, and at the end of a reply. */
function inputs(host: Host, session = SESSION) {
  const claude = { session_id: session, cwd: project }
  const native = { sessionId: session, cwd: project, timestamp: '2026-12-29T01:40:45.468Z' }
  const both = { ...native, ...claude }
  const output = (text: string) => ({ stdout: text, stderr: '', interrupted: false, isImage: false })
  switch (host) {
    case 'claude-code':
      return {
        before: (id: string, command: string): Json => ({ ...claude, transcript_path: 't.jsonl', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: id, tool_input: { command } }),
        after: (id: string, text: string): Json => ({ ...claude, transcript_path: 't.jsonl', hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: id, tool_input: { command: 'cat log' }, tool_response: output(text) }),
        end: { ...claude, transcript_path: 't.jsonl', prompt_id: 'p', permission_mode: 'default', hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'done' } as Json,
      }
    case 'codex':
      return {
        before: (id: string, command: string): Json => ({ ...claude, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: id, tool_input: { command } }),
        after: (id: string, text: string): Json => ({ ...claude, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: id, tool_input: { command: 'cat log' }, tool_response: text }),
        end: { ...claude, turn_id: 'u', transcript_path: null, hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'done' } as Json,
      }
    case 'copilot-cli':
      return {
        before: (id: string, command: string): Json => ({ ...native, toolCallId: id, toolName: 'bash', toolArgs: { command } }),
        after: (id: string, text: string): Json => ({ ...native, toolCallId: id, toolName: 'bash', toolArgs: { command: 'cat log' }, toolResult: { resultType: 'success', textResultForLlm: text } }),
        end: { ...native, transcriptPath: 'events.jsonl', stopReason: 'end_turn' } as Json,
      }
    case 'copilot-cli through .claude':
      return {
        before: (id: string, command: string): Json => ({ ...claude, timestamp: native.timestamp, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command, id } }),
        after: (_id: string, text: string): Json => ({ ...claude, timestamp: native.timestamp, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'cat log' }, tool_result: { result_type: 'success', text_result_for_llm: text } }),
        end: { ...claude, timestamp: native.timestamp, transcript_path: 'events.jsonl', hook_event_name: 'Stop', stop_reason: 'end_turn', stop_hook_active: false } as Json,
      }
    case 'grok-build':
      return {
        before: (id: string, command: string): Json => ({ ...both, hookEventName: 'pre_tool_use', hook_event_name: 'PreToolUse', workspaceRoot: project, toolUseId: id, toolName: 'run_terminal_command', tool_name: 'run_terminal_command', toolInput: { command }, tool_input: { command }, toolInputTruncated: false }),
        after: (id: string, text: string): Json => ({ ...both, hookEventName: 'post_tool_use', hook_event_name: 'PostToolUse', workspaceRoot: project, toolUseId: id, toolName: 'run_terminal_command', tool_name: 'run_terminal_command', toolInput: { command: 'cat log' }, toolResult: text, tool_response: text }),
        end: { ...both, hookEventName: 'stop', hook_event_name: 'Stop', workspaceRoot: project, transcriptPath: 'u.jsonl', transcript_path: 'u.jsonl', reason: 'end_turn', stopHookActive: false, stop_hook_active: false, lastAssistantMessage: 'done' } as Json,
      }
  }
}

function hook(sub: string, payload: unknown, language = 'ja') {
  const r = spawnSync(process.execPath, [ENTRY, 'hook', sub], {
    cwd: project,
    input: typeof payload === 'string' ? payload : JSON.stringify(payload),
    encoding: 'utf8',
    timeout: 40_000,
    env: { ...notInAnAgent(), CLAUDE_PROJECT_DIR: '', HOME: home, USERPROFILE: home, VELAR_LANG: language, NODE_OPTIONS: `--require "${PRELOAD}"`, VELAR_TEST_NET_LOG: netLog },
  })
  return { status: r.status, out: r.stdout, err: r.stderr }
}
const subs = (host: Host) => (host === 'codex' ? ['codex-pre-tool-use', 'codex-post-tool-use', 'codex-turn-end'] : ['pre-tool-use', 'post-tool-use', 'turn-end'])
/** The lines as the agent would show them. */
const shown = (host: Host, out: string): string[] =>
  out === ''
    ? []
    : host.startsWith('copilot')
      ? out.trimEnd().split('\n').map((l) => {
          const o = JSON.parse(l) as Json
          expect(Object.keys(o)).toEqual(['type', 'message'])
          expect(o.type).toBe('progress')
          return o.message as string
        })
      : (() => {
          const o = JSON.parse(out) as Json
          expect(Object.keys(o)).toEqual(['systemMessage'])
          return (o.systemMessage as string).split('\n')
        })()

describe('from the first operation to the end of the reply', { timeout: 120_000 }, () => {
  it.each(HOSTS)('%s: counts, reasons and hidden values, once, without the network', (host) => {
    const { before, after, end } = inputs(host)
    const [pre, post, stop] = subs(host)
    hook(pre, before('c1', 'ls'))
    hook(pre, before('c2', 'git push --force origin main'))
    hook(pre, before('c3', 'cat log'))
    const hidden = hook(post, after('c3', `token ${KEY}`))
    expect(hidden.out).toContain('hidden by Velar')

    const first = hook(stop, end)
    expect(first).toMatchObject({ status: 0, err: '' })
    expect(shown(host, first.out)).toEqual(['Velar: 3回見て、1回止めました。', '止めた: main やタグの上書き・削除・保護を弱める操作', '隠した: 出力の中の鍵やパスワード 1個'])
    // The same again, and a reply in which nothing was stopped.
    expect(hook(stop, end)).toEqual({ status: 0, out: '', err: '' })
    hook(pre, before('c4', 'ls'))
    expect(hook(stop, end)).toEqual({ status: 0, out: '', err: '' })
    // What was let through in between is not added later.
    hook(pre, before('c5', 'git push --force origin main'))
    expect(shown(host, hook(stop, end, 'en').out)).toEqual(['Velar: checked 1 operation, stopped 1.', 'Stopped: overwriting main or a tag, or deleting or unprotecting main'])

    expect(fs.existsSync(netLog) ? fs.readFileSync(netLog, 'utf8') : '').toBe('')
    const kept = fs.readdirSync(judgedFolder(home)).map((f) => fs.readFileSync(path.join(judgedFolder(home), f), 'utf8')).join('')
    expect(kept).not.toMatch(/ghp_|git push|origin|cat log/)
  })

  it('says nothing, ends with 0 and is not noticed, whatever comes in', () => {
    const { end } = inputs('claude-code')
    for (const payload of ['', '{', '[]', 'null', '{}', { ...end, session_id: 7 }, { ...end, session_id: '../../x' }, { ...end, stop_hook_active: true }, end]) {
      for (const sub of ['turn-end', 'codex-turn-end']) expect(hook(sub, payload), JSON.stringify(payload)).toEqual({ status: 0, out: '', err: '' })
    }
  })

  it('a record that cannot be read or written changes nothing', () => {
    const { before, end } = inputs('claude-code')
    fs.mkdirSync(path.join(home, '.velar'))
    fs.writeFileSync(judgedFolder(home), 'not a folder')
    expect(hook('pre-tool-use', before('c1', 'git push --force origin main')).status).toBe(2)
    expect(hook('turn-end', end)).toEqual({ status: 0, out: '', err: '' })
  })

  it('input that never ends: gone after three seconds, without a word', async () => {
    const child = spawn(process.execPath, [ENTRY, 'hook', 'turn-end'], { cwd: project, env: { ...process.env, HOME: home, USERPROFILE: home }, stdio: ['pipe', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (out += d))
    child.stdin.write('{"session_id":')
    const began = performance.now()
    const code = await new Promise((resolve) => child.on('close', resolve))
    expect([code, out]).toEqual([0, ''])
    expect(performance.now() - began).toBeGreaterThan(2_000)
  })
})

describe.skipIf(process.platform === 'win32')('a check that does not finish in time', { timeout: 60_000 }, () => {
  /** The operation, through the line that Velar writes, with the real limits. */
  const judge = (folder: string, command: string, env: NodeJS.ProcessEnv = {}) =>
    new Promise<{ code: number | null; err: string }>((resolve) => {
      const line = buildGuardedHookCommand(process.execPath, ENTRY, 'pre-tool-use', 'bash')
      const child = spawn('sh', ['-c', line], { cwd: folder, env: { ...notInAnAgent(), HOME: home, USERPROFILE: home, ...env }, stdio: ['pipe', 'ignore', 'pipe'] })
      let err = ''
      child.stderr.on('data', (d) => (err += d))
      child.stdin.end(JSON.stringify({ ...inputs('claude-code').before(command, command), cwd: folder }))
      child.on('close', (code) => resolve({ code, err }))
    })

  it('is counted apart from what a rule stopped, however the time went', async () => {
    // Judging that hangs: a named pipe that nobody writes to. No timer of JavaScript runs meanwhile, and a second thread ends the hook.
    const hangs = path.join(root, 'hangs')
    fs.mkdirSync(path.join(hangs, '.git'), { recursive: true })
    fs.writeFileSync(path.join(hangs, '.env'), 'NOT_A_SECRET=1\n')
    execFileSync('mkfifo', [path.join(hangs, '.gitignore')])
    // A computer so busy that the time is up when the hook has only just started: it still reads and judges.
    const busy = path.join(root, 'busy.cjs')
    fs.writeFileSync(busy, 'for (const end = Date.now() + 8500; Date.now() < end; );\n')
    const answers = await Promise.all([judge(hangs, 'git add -A'), judge(project, 'npm test', { NODE_OPTIONS: `--require "${busy}"` }), judge(project, 'git push --force origin main')])
    expect(answers.map((a) => a.code)).toEqual([2, 0, 2])
    expect(answers.map((a) => a.err.includes('the check did not finish in time'))).toEqual([true, false, false])
    expect(shown('claude-code', hook('turn-end', inputs('claude-code').end).out)).toEqual([
      'Velar: 3回見て、ルールで1回止めました。',
      '止めた: main やタグの上書き・削除・保護を弱める操作',
      '判定が間に合わず止めた: 1回。もう一度試せます',
    ])
  })
})

describe('counting', () => {
  const NOW = Date.parse('2026-12-29T00:10:00Z')
  let dir: string
  beforeEach(() => {
    dir = path.join(root, 'judged')
    fs.mkdirSync(dir)
  })
  const write = (day: string, ...rows: unknown[]) => fs.appendFileSync(path.join(dir, `${day}.jsonl`), rows.map((r) => (typeof r === 'string' ? r : JSON.stringify(r) + '\n')).join(''))
  const verdict = (i: string, v: string, r?: string, more: Json = {}) => ({ t: NOW, a: 'claude-code', s: 's-1', i, v, ...(r === undefined ? {} : { r }), ...more })
  const take = (agent: JudgedAgent = 'claude-code', session = 's-1') => {
    const t = takeTurn(agent, session, { dir, now: NOW })
    return t && { seen: t.seen, stopped: Object.fromEntries(t.stopped), ...(t.late > 0 ? { late: t.late } : {}), hidden: t.hidden }
  }

  it('only this session of this agent, also over midnight', () => {
    write('2026-12-27', verdict('old', 'critical', 'find-delete'))
    write('2026-12-28', verdict('1', 'critical', 'find-delete'), verdict('2', 'allow', ''))
    write('2026-12-29', verdict('3', 'critical', 'find-delete'), verdict('4', 'critical', 'npm-publish', { s: 's-2' }), verdict('5', 'critical', 'npm-publish', { a: 'codex' }), { t: NOW, a: 'claude-code', s: 's-1', h: 2 }, { t: NOW, a: 'claude-code', s: 's-2', h: 9 })
    expect(take()).toEqual({ seen: 3, stopped: { 'find-delete': 2 }, hidden: 2 })
    expect(take()).toEqual({ seen: 0, stopped: {}, hidden: 0 })
    expect(take('claude-code', 's-2')).toEqual({ seen: 1, stopped: { 'npm-publish': 1 }, hidden: 9 })
    expect(take('codex')).toEqual({ seen: 1, stopped: { 'npm-publish': 1 }, hidden: 0 })
  })

  it('a line that is still being written is counted next time, whole', () => {
    const line = JSON.stringify(verdict('2', 'critical', 'find-delete'))
    write('2026-12-29', verdict('1', 'warn', ''), line.slice(0, 40))
    expect(take()).toEqual({ seen: 1, stopped: {}, hidden: 0 })
    write('2026-12-29', line.slice(40) + '\n')
    expect(take()).toEqual({ seen: 1, stopped: { 'find-delete': 1 }, hidden: 0 })
  })

  it('leaves out what older versions noted, and lines that are none', () => {
    write('2026-12-29', verdict('1', 'critical'), verdict('2', 'start'), 'x s-1\n', '{"s":"s-1"\n', 'null\n', { a: 'claude-code', s: 's-1', h: 'many' }, { a: 'claude-code', s: 's-1', h: -3 })
    expect(take()).toEqual({ seen: 0, stopped: {}, hidden: 0 })
  })

  it('a hook that ran out of time after it had let the operation through stopped it; a stop keeps its reason', () => {
    write('2026-12-29', verdict('1', 'allow', ''), verdict('1', 'critical', NO_ANSWER_RULE_ID), verdict('2', 'critical', 'find-delete'), verdict('2', 'critical', NO_ANSWER_RULE_ID))
    expect(take()).toEqual({ seen: 2, stopped: { 'find-delete': 1 }, late: 1, hidden: 0 })
  })

  it('operations without an id are counted one by one', () => {
    write('2026-12-29', verdict('', 'critical', 'find-delete'), verdict('', 'allow', ''), verdict('', 'critical', 'find-delete'))
    expect(take()).toEqual({ seen: 3, stopped: { 'find-delete': 2 }, hidden: 0 })
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('says nothing when it cannot note what it counted', () => {
    write('2026-12-29', verdict('1', 'critical', 'find-delete'))
    fs.chmodSync(dir, 0o500)
    try {
      expect(() => take()).toThrow()
    } finally {
      fs.chmodSync(dir, 0o700)
    }
    expect(take()).toEqual({ seen: 1, stopped: { 'find-delete': 1 }, hidden: 0 })
  })

  it('what it notes of itself is readable by the owner only and goes with the old records', () => {
    write('2026-12-29', verdict('1', 'critical', 'find-delete'))
    take()
    const [state] = fs.readdirSync(dir).filter((f) => f.endsWith('.json'))
    expect(state).toMatch(/^reply-[0-9a-f]{16}\.json$/)
    if (process.platform !== 'win32') expect(fs.statSync(path.join(dir, state)).mode & 0o077).toBe(0)
    fs.utimesSync(path.join(dir, state), new Date(0), new Date(0))
    // The first line of a day cleans up.
    fs.rmSync(path.join(dir, '2026-12-29.jsonl'))
    startJudging('grok-build', { session_id: 'x', tool_use_id: 'y' }, dir)
    expect(fs.readdirSync(dir)).not.toContain(state)
  })

  it('the hidden values have no id of a call, so that nothing else takes them for one', () => {
    noteHidden('copilot-cli', SESSION, 3, dir)
    const [file] = fs.readdirSync(dir)
    expect(Object.keys(JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')))).toEqual(['t', 'a', 's', 'h'])
  })
})

describe('the words', () => {
  const turn = (seen: number, stopped: Record<string, number> = {}, hidden = 0, late = 0) => ({ seen, stopped: new Map(Object.entries(stopped)), late, hidden })

  it('nothing when nothing was stopped or hidden, and never more than three lines', () => {
    for (const l of ['ja', 'en'] as const) {
      expect(turnLines(turn(42), l)).toEqual([])
      expect(turnLines(turn(42, { 'find-delete': 1, 'npm-publish': 5, 'dd-write': 1, 'docker-push': 2, 'reverse-shell': 1 }, 4), l)).toHaveLength(3)
    }
  })

  it('what did not finish in time has a line of its own, and is not in the number of what a rule stopped', () => {
    expect(turnLines(turn(9, {}, 0, 2), 'ja')).toEqual(['Velar: 9回見て、ルールで止めたものはありません。', '判定が間に合わず止めた: 2回。もう一度試せます'])
    expect(turnLines(turn(9, {}, 0, 1), 'en')).toEqual(['Velar: checked 9 operations, stopped none by a rule.', 'Stopped because the check took too long: 1. You can try again'])
    // Still three lines when there is something of everything.
    expect(turnLines(turn(9, { 'find-delete': 1 }, 1, 2), 'ja')).toEqual(['Velar: 9回見て、ルールで1回止めました。', '止めた: 検索した物の一括削除。判定が間に合わず止めた: 2回。もう一度試せます', '隠した: 出力の中の鍵やパスワード 1個'])
    expect(turnLines(turn(9, { 'find-delete': 1 }, 1, 2), 'en')[1]).toBe('Stopped: deleting whatever a search finds. Stopped because the check took too long: 2. You can try again')
  })

  it('names three reasons, the most frequent first, and counts the others', () => {
    const t = turn(42, { 'find-delete': 1, 'npm-publish': 5, 'dd-write': 1, 'docker-push': 2, 'reverse-shell': 1 })
    expect(turnLines(t, 'ja')).toEqual(['Velar: 42回見て、10回止めました。', '止めた: パッケージの公開・取り消し・変更(5回)、コンテナのイメージやチャートの送信・削除(2回)、検索した物の一括削除、ほか2回'])
    expect(turnLines(t, 'en')).toEqual(['Velar: checked 42 operations, stopped 10.', 'Stopped: publishing, unpublishing or changing a package (5 times); pushing or deleting a container image or a chart (2 times); deleting whatever a search finds; 2 more'])
  })

  it('only something hidden', () => {
    expect(turnLines(turn(3, {}, 2), 'ja')).toEqual(['Velar: 3回見て、止めたものはありません。', '隠した: 出力の中の鍵やパスワード 2個'])
    expect(turnLines(turn(1, {}, 1), 'en')).toEqual(['Velar: checked 1 operation, stopped none.', 'Hidden: 1 key or password in the output of commands'])
  })

  it('there is a short name for every rule, also for one that is not in the list yet', () => {
    const ids = RULES.map((r) => r.id)
    expect(NAMED_RULES.filter((id) => !ids.includes(id))).toEqual(['hook-input-unreadable'])
    for (const r of RULES.filter((x) => x.riskLevel === 'critical')) {
      expect(shortName(r.id, 'ja').length, r.id).toBeLessThanOrEqual(30)
      expect(shortName(r.id, 'en'), r.id).toMatch(/^[\x20-\x7e]{1,60}$/)
    }
    expect(shortName('package-json-write', 'ja')).toBe('自動処理や部品の設定の変更')
    expect(shortName('user-prod-bucket', 'ja')).toBe('velar.yaml に書いたルール')
    for (const unknown of ['a-rule-of-tomorrow', '__proto__', 'constructor']) expect(shortName(unknown, 'en')).toBe('a dangerous operation')
  })
})

describe('switched off', () => {
  it('a hook that the agent still holds says nothing', async () => {
    const { before, end } = inputs('claude-code')
    vi.stubEnv('CLAUDE_PROJECT_DIR', project)
    const dir = path.join(root, 'judged')
    startJudging('claude-code', before('c1', ''), dir)('critical', 'find-delete')
    const out: string[] = []
    const run = () => hookTurnEndCommand({ input: Readable.from([JSON.stringify(end)]), write: (t) => out.push(t), dir })
    fs.mkdirSync(path.join(project, '.velar'))
    const setting = path.join(project, '.velar', 'settings.json')
    fs.writeFileSync(setting, '{"summary":"off"}')
    expect(await run()).toBe(0)
    expect(out).toEqual([])
    fs.rmSync(setting)
    expect(await run()).toBe(0)
    expect(out).toHaveLength(1)
  })
})
