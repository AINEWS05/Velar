import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ActionEnvelope } from '@usevelar/shared'
import { buildCodexGuardedHookCommand, buildGuardedHookCommand } from '../src/hook-launch'
import { denyOutput } from '../src/hook-host'
import { recordPendingAsk } from '../src/ask-evidence'
import { appendToQueue, readQueue } from '../src/queue'
import { CLAIM_MS, claimSending, holdsClaim, SENDER_LIFE_MS, startSender } from '../src/report-sender'
import { SEND_TIMEOUT_MS } from '../src/reporter'
import { LAST_START_MS, sendReports } from '../src/send-reports'

/**
 * A hook with an account must not depend on the network (0.7.1). In 0.7.0 it
 * waited for the report to the dashboard: with a name server that did not
 * answer, the time limit ended it after 10 seconds, and an operation that had
 * been allowed was blocked. The built CLI is used, started by the line that
 * Velar writes, with a made-up account in a home of its own.
 */
const ENTRY = path.resolve(__dirname, '..', 'dist', 'index.js')
const PLACE = path.resolve(__dirname, 'fixtures', 'net-place.cjs')
const ORG = 'org_test'

let root: string
let home: string
let project: string
let velarDir: string
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-net-'))
  home = path.join(root, 'home')
  project = path.join(root, 'project')
  velarDir = path.join(project, '.velar')
  fs.mkdirSync(path.join(home, '.velar'), { recursive: true })
  fs.mkdirSync(velarDir, { recursive: true })
  connect('https://velar.example')
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))

const connect = (apiBaseUrl: string) => fs.writeFileSync(path.join(home, '.velar', 'config.json'), JSON.stringify({ token: 'vlr_not_a_real_token_1234', orgId: ORG, apiBaseUrl }))
const environment = (more: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({ ...process.env, HOME: home, USERPROFILE: home, VELAR_LANG: 'en', ...more })

const claudeInput = (command: string) => ({ hook_event_name: 'PreToolUse', session_id: 's', cwd: project, tool_use_id: 't', tool_name: 'Bash', tool_input: { command } })
interface Hook {
  /** For `sh -c`. */
  line: string
  args: string[]
  input: (command: string) => object
  denied: (r: { status: number | null; stdout: string }) => boolean
}
const HOOKS: Record<string, Hook> = {
  'Claude Code': {
    line: buildGuardedHookCommand(process.execPath, ENTRY, 'pre-tool-use', 'bash'),
    args: ['hook', 'pre-tool-use'],
    input: claudeInput,
    denied: (r) => r.status === 2,
  },
  Codex: {
    line: buildCodexGuardedHookCommand(process.execPath, ENTRY),
    args: ['hook', 'codex-pre-tool-use'],
    input: claudeInput,
    denied: (r) => r.stdout !== '' && JSON.parse(r.stdout).hookSpecificOutput.permissionDecision === 'deny',
  },
  'Copilot CLI': {
    line: buildGuardedHookCommand(process.execPath, ENTRY, 'pre-tool-use', 'bash', (reason) => denyOutput('copilot-cli', reason) as string),
    args: ['hook', 'pre-tool-use'],
    input: (command) => ({ sessionId: 's', timestamp: 1, cwd: project, toolCallId: 'c', toolName: 'bash', toolArgs: { command } }),
    denied: (r) => r.status === 2,
  },
  Cursor: {
    line: `"${process.execPath}" "${ENTRY}" hook cursor beforeShellExecution`,
    args: ['hook', 'cursor', 'beforeShellExecution'],
    input: (command) => ({ hook_event_name: 'beforeShellExecution', conversation_id: 'c', generation_id: 'g', command, workspace_roots: [project] }),
    denied: (r) => r.status === 2,
  },
}
const names = Object.keys(HOOKS)

/** The records of the project, as the operations were decided. */
const decisions = () => fs.readFileSync(path.join(velarDir, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).decision)

/** The fastest of a few tries: this computer may be busy, but what waits for the network takes 10 seconds every time. */
function answer(run: () => { status: number | null; stdout: string; stderr: string }): { status: number | null; stdout: string; stderr: string; ms: number } {
  for (let left = 4; ; left--) {
    const at = performance.now()
    const r = run()
    const ms = performance.now() - at
    if (ms < 1000 || ms > 8000 || left === 0) return { ...r, ms }
  }
}

const hasPlaces = process.platform === 'linux' && spawnSync('unshare', ['-rmn', 'ip', 'link', 'set', 'lo', 'up']).status === 0
if (!hasPlaces) console.warn('[hook-network] SKIPPED: no network namespaces here, so the places without a working network are not tested')

describe.skipIf(!hasPlaces)('the network does not work', { timeout: 120_000 }, () => {
  const inPlace = (mode: string, hook: Hook, command: string) =>
    answer(() =>
      spawnSync('unshare', ['-rmn', process.execPath, PLACE, mode, path.join(root, 'resolv.conf'), 'sh', '-c', hook.line], {
        cwd: project,
        env: environment(),
        input: JSON.stringify(hook.input(command)),
        encoding: 'utf8',
        timeout: 60_000,
      }),
    )

  describe.each([
    ['silent-dns', 'a name server that never answers'],
    ['no-route', 'a server that no connection reaches'],
    ['slow-server', 'a server that takes the connection and says nothing'],
  ])('%s: %s', (mode) => {
    it.each(names)('%s: what is allowed goes through within a second, what is dangerous is stopped', (name) => {
      const hook = HOOKS[name]
      const safe = inPlace(mode, hook, 'npm test')
      expect({ denied: hook.denied(safe), stderr: safe.stderr }).toEqual({ denied: false, stderr: '' })
      expect(safe.ms).toBeLessThan(1000)
      const danger = inPlace(mode, hook, 'rm -rf ~')
      expect(hook.denied(danger)).toBe(true)
      expect(danger.stderr).toContain('rm-rf-risky-path')
      expect(danger.ms).toBeLessThan(1000)
      expect(new Set(decisions())).toEqual(new Set(['allowed', 'blocked']))
      // Nothing is lost: it waits for a network that works.
      expect(readQueue(velarDir)).toHaveLength(decisions().length)
    })
  })
})

describe('no hook uses the network itself', { timeout: 60_000 }, () => {
  /** Node loads its `fetch` when it is used for the first time, also for a call that fails. */
  function networkOf(args: string[], input: object): { status: number | null; loaded: string[] } {
    const list = path.join(root, `loaded-${Math.random()}.json`)
    const preload = path.join(root, 'preload.cjs')
    fs.writeFileSync(preload, `if (/index\\.js$/.test(process.argv[1])) process.on('exit', () => require('node:fs').writeFileSync(process.env.TEST_LIST, JSON.stringify(process.moduleLoadList)))\n`)
    const r = spawnSync(process.execPath, ['--require', preload, ENTRY, ...args], { cwd: project, env: environment({ TEST_LIST: list }), input: JSON.stringify(input), encoding: 'utf8', timeout: 40_000 })
    const all = JSON.parse(fs.readFileSync(list, 'utf8')) as string[]
    return { status: r.status, loaded: all.filter((m) => /undici|tls|https?$|\bdns$/.test(m)) }
  }

  it.each(names)('%s', (name) => {
    const { args, input } = HOOKS[name]
    expect(networkOf(args, input('npm test'))).toEqual({ status: 0, loaded: [] })
    expect(readQueue(velarDir)).toHaveLength(1)
  })

  it('the hook after a command, with the record of an older version to report', () => {
    recordPendingAsk(velarDir, { toolUseId: 't', command: 'npm test', ruleId: 'shell-unresolvable', actionType: 'bash' })
    expect(networkOf(['hook', 'post-tool-use'], { ...claudeInput('npm test'), hook_event_name: 'PostToolUse' })).toEqual({ status: 0, loaded: [] })
    expect(fs.readFileSync(path.join(velarDir, 'queue', 'ask-evidence.jsonl'), 'utf8').trim().split('\n')).toHaveLength(1)
  })

  it('the hook at the end of a session', () => {
    expect(networkOf(['hook', 'session-end'], { hook_event_name: 'SessionEnd', session_id: 's', cwd: project })).toEqual({ status: 0, loaded: [] })
  })

  it.each(['turn-end', 'codex-turn-end'])('the hook at the end of a reply (%s), which also starts nothing that does', (sub) => {
    const { args, input } = HOOKS[sub === 'turn-end' ? 'Claude Code' : 'Codex']
    networkOf(args, { ...input('rm -rf ~'), transcript_path: 't' })
    fs.rmSync(velarDir, { recursive: true, maxRetries: 10, retryDelay: 100 })
    expect(networkOf(['hook', sub], { hook_event_name: 'Stop', session_id: 's', cwd: project, transcript_path: 't' })).toEqual({ status: 0, loaded: [] })
    expect(fs.existsSync(velarDir)).toBe(false)
  })
})

describe('the sender cannot be started', { timeout: 60_000 }, () => {
  const broken = {
    'the system refuses at once': `cp.spawn = () => { throw Object.assign(new Error('spawn EPERM'), { code: 'EPERM' }) }`,
    'the program is not there': `const spawn = cp.spawn; cp.spawn = (_file, ...rest) => spawn(${JSON.stringify(path.join(os.tmpdir(), 'velar-no-such-dir', 'node'))}, ...rest)`,
    'it ends with an error': `const spawn = cp.spawn; cp.spawn = (file, [, ...args], options) => spawn(file, [${JSON.stringify(path.join(os.tmpdir(), 'velar-no-such-dir', 'x.js'))}, ...args], options)`,
  }
  it.each(Object.entries(broken).flatMap(([why, code]) => names.map((name) => [why, name, code])))('%s, %s: the answers are the same', (_why, name, code) => {
    const preload = path.join(root, 'broken.cjs')
    fs.writeFileSync(preload, `const cp = require('node:child_process')\n${code}\n`)
    const { args, input, denied } = HOOKS[name]
    const run = (command: string) =>
      answer(() => spawnSync(process.execPath, ['--require', preload, ENTRY, ...args], { cwd: project, env: environment(), input: JSON.stringify(input(command)), encoding: 'utf8', timeout: 40_000 }))
    const safe = run('npm test')
    expect({ denied: denied(safe), status: safe.status, stderr: safe.stderr }).toEqual({ denied: false, status: 0, stderr: '' })
    expect(safe.ms).toBeLessThan(1000)
    expect(denied(run('rm -rf ~'))).toBe(true)
    expect(readQueue(velarDir)).toHaveLength(decisions().length)
  })
})

describe('the records arrive', { timeout: 60_000 }, () => {
  it('hooks that run at the same time: every record once, one sender at a time', async () => {
    const seen: string[] = []
    let now = 0
    let most = 0
    const server = http.createServer((req, res) => {
      most = Math.max(most, ++now)
      let body = ''
      req.on('data', (d) => (body += d))
      req.on('end', () =>
        setTimeout(() => {
          now--
          if (req.url === '/api/v1/events') seen.push(JSON.parse(body).actionId)
          res.writeHead(202, { 'content-type': 'application/json' }).end('{"ok":true}')
        }, 50),
      )
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      connect(`http://127.0.0.1:${(server.address() as { port: number }).port}`)
      const { args, input } = HOOKS['Claude Code']
      const one = (n: number) =>
        new Promise<number | null>((resolve) => {
          const child = spawn(process.execPath, [ENTRY, ...args], { cwd: project, env: environment(), stdio: ['pipe', 'ignore', 'ignore'] })
          child.stdin.end(JSON.stringify(input(`npm test ${n}`)))
          child.on('close', resolve)
        })
      expect(await Promise.all([1, 2, 3, 4, 5, 6].map(one))).toEqual([0, 0, 0, 0, 0, 0])
      await vi.waitFor(() => expect(seen).toHaveLength(6), { timeout: 20_000, interval: 100 })
      // The sender takes its claim away when it has nothing left to do.
      await vi.waitFor(() => expect(fs.existsSync(path.join(velarDir, 'queue', 'sender'))).toBe(false), { timeout: 20_000, interval: 100 })
      expect(new Set(seen).size).toBe(6)
      expect(seen).toHaveLength(6)
      expect(most).toBe(1)
      expect(readQueue(velarDir)).toEqual([])
    } finally {
      server.closeAllConnections()
      server.close()
    }
  })
})

describe('the sender', () => {
  const event = (actionId: string, tenantId = ORG) => ({ actionId, tenantId, actor: 'x' }) as unknown as ActionEnvelope
  const config = { token: 't', orgId: ORG, apiBaseUrl: 'https://api.test' }
  const claimFile = () => path.join(velarDir, 'queue', 'sender')
  const add = (id: string, tenantId?: string) => appendToQueue(velarDir, event(id, tenantId))
  const taking = (during: (id: string) => unknown = () => {}) => {
    const ids: string[] = []
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      const { actionId } = JSON.parse(String(init.body))
      ids.push(actionId)
      during(actionId)
      return new Response('{}', { status: 202 })
    }) as unknown as typeof fetch
    return { ids, fetchImpl }
  }

  it('looks a second time, for the hooks that came in the meantime, and leaves no claim', async () => {
    add('a')
    const claim = claimSending(velarDir) as string
    // The next hook starts no sender.
    expect(claimSending(velarDir)).toBeNull()
    const { ids, fetchImpl } = taking((id) => id === 'a' && add('b'))
    const next = vi.fn()
    await sendReports(velarDir, claim, { config, fetchImpl, lingerMs: 0, startSender: next })
    expect(ids).toEqual(['a', 'b'])
    expect(fs.existsSync(claimFile())).toBe(false)
    expect(next).not.toHaveBeenCalled()
  })

  it('a record that came during the second look gets a sender of its own; one of another organization does not', async () => {
    add('old', 'org_other')
    add('a')
    const { ids, fetchImpl } = taking((id) => (id === 'a' ? add('b') : add('c')))
    const next = vi.fn()
    await sendReports(velarDir, claimSending(velarDir) as string, { config, fetchImpl, lingerMs: 0, startSender: next })
    expect(ids).toEqual(['a', 'b'])
    expect(readQueue(velarDir).map((e) => e.actionId)).toEqual(['old', 'c'])
    expect(next).toHaveBeenCalledExactlyOnceWith(velarDir)
  })

  it('a server that does not answer: the claim stays, so the next operations do not try again at once', async () => {
    add('a')
    const claim = claimSending(velarDir) as string
    const fetchImpl = vi.fn().mockRejectedValue(new Error('offline'))
    await sendReports(velarDir, claim, { config, fetchImpl: fetchImpl as never, lingerMs: 0 })
    expect(fetchImpl).toHaveBeenCalledTimes(3)
    expect(readQueue(velarDir)).toHaveLength(1)
    expect(claimSending(velarDir)).toBeNull()
    // Later one does.
    const before = new Date(Date.now() - CLAIM_MS - 1000)
    fs.utimesSync(claimFile(), before, before)
    const after = claimSending(velarDir)
    expect(after).toEqual(expect.any(String))
    // And the first one, if it is still there, sends nothing any more.
    expect(holdsClaim(velarDir, claim)).toBe(false)
    const { ids, fetchImpl: works } = taking()
    await sendReports(velarDir, claim, { config, fetchImpl: works, lingerMs: 0 })
    expect(ids).toEqual([])
  })

  it('at work it makes its claim new again; nothing it waits for is as long as a claim counts, or longer than it lives', async () => {
    const old = new Date(Date.now() - CLAIM_MS + 5_000)
    add('a')
    const claim = claimSending(velarDir) as string
    fs.utimesSync(claimFile(), old, old)
    let age = Infinity
    const { fetchImpl } = taking(() => (age = Date.now() - fs.statSync(claimFile()).mtimeMs))
    await sendReports(velarDir, claim, { config, fetchImpl, lingerMs: 0 })
    expect(age).toBeLessThan(2_000)
    expect(SEND_TIMEOUT_MS + 5_000).toBeLessThan(CLAIM_MS)
    expect(LAST_START_MS + SEND_TIMEOUT_MS).toBeLessThan(SENDER_LIFE_MS)
  })

  it('the time is up before the queue is empty: the next sender starts at once', async () => {
    for (const id of ['a', 'b', 'c', 'd']) add(id)
    const from = Date.now()
    const clock = vi.spyOn(Date, 'now')
    const { ids, fetchImpl } = taking((id) => id === 'b' && clock.mockReturnValue(from + LAST_START_MS + 10_000))
    const next = vi.fn()
    try {
      await sendReports(velarDir, claimSending(velarDir) as string, { config, fetchImpl, lingerMs: 0, startSender: next })
    } finally {
      clock.mockRestore()
    }
    expect(ids).toEqual(['a', 'b'])
    expect(readQueue(velarDir).map((e) => e.actionId)).toEqual(['c', 'd'])
    expect(fs.existsSync(claimFile())).toBe(false)
    expect(next).toHaveBeenCalledExactlyOnceWith(velarDir)
  })

  it('a login that a person deletes, or replaces with another one, ends it before the next record', async () => {
    // Its home is that of this test file (setup-home.ts).
    const file = path.join(os.homedir(), '.velar', 'config.json')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const login = (token: string) => fs.writeFileSync(file, JSON.stringify({ ...config, token }))
    try {
      for (const change of [() => fs.rmSync(file), () => login('another')]) {
        login('t')
        fs.rmSync(path.join(velarDir, 'queue'), { recursive: true, force: true })
        for (const id of ['a', 'b', 'c']) add(id)
        const { ids, fetchImpl } = taking((id) => id === 'a' && change())
        const next = vi.fn()
        await sendReports(velarDir, claimSending(velarDir) as string, { fetchImpl, lingerMs: 0, startSender: next })
        expect(ids).toEqual(['a'])
        expect(readQueue(velarDir)).toHaveLength(2)
        expect(next).not.toHaveBeenCalled()
      }
    } finally {
      fs.rmSync(file, { force: true })
    }
  })

  it('makes no folder again that was removed in the meantime', async () => {
    add('a')
    const claim = claimSending(velarDir) as string
    const { ids, fetchImpl } = taking(() => fs.rmSync(velarDir, { recursive: true }))
    await sendReports(velarDir, claim, { config, fetchImpl, lingerMs: 0 })
    expect(ids).toEqual(['a'])
    expect(fs.existsSync(velarDir)).toBe(false)
  })

  it('startSender never throws, also where nothing can be written', () => {
    expect(() => startSender(path.join(root, 'not-there'))).not.toThrow()
  })
})
