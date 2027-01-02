import { spawn } from 'node:child_process'
import fs from 'node:fs'
import Module from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

/**
 * `velar init` stays inside the terminal (2026-12-25): it opens no browser,
 * uses no network, asks nothing and waits for nobody. The built CLI runs as a
 * real process, in a temporary HOME, with its stdin left open.
 */
const ENTRY = path.resolve(__dirname, '..', 'dist', 'index.js')
const PRELOAD = path.resolve(__dirname, 'fixtures', 'no-network.cjs').replace(/\\/g, '/')

let root: string
let home: string
let project: string
let netLog: string

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-offline-'))
  home = path.join(root, 'home')
  project = path.join(root, 'project')
  netLog = path.join(root, 'net.log')
  fs.mkdirSync(path.join(home, '.velar'), { recursive: true })
  fs.mkdirSync(project)
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }))

function run(args: string[], env: Record<string, string> = {}): Promise<{ code: number | null; out: string; lines: string[] }> {
  return new Promise((resolve) => {
    const { VELAR_LANG: _lang, LC_ALL: _all, LC_MESSAGES: _messages, ...inherited } = process.env
    const child = spawn(process.execPath, [ENTRY, ...args], {
      cwd: project,
      env: {
        ...inherited,
        // Without `claude`, `codex` and the like: what they do is not what is measured here.
        ...(process.platform === 'win32' ? {} : { PATH: '/usr/bin:/bin' }),
        HOME: home,
        USERPROFILE: home,
        LANG: 'en_US.UTF-8',
        NODE_OPTIONS: `--require "${PRELOAD}"`,
        VELAR_TEST_NET_LOG: netLog,
        ...env,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let out = ''
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (out += d))
    const timer = setTimeout(() => child.kill(), 40_000)
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code, out, lines: out.trimEnd().split('\n') })
    })
  })
}

const attempts = () => (fs.existsSync(netLog) ? fs.readFileSync(netLog, 'utf8').trim().split('\n') : [])
const connect = () =>
  fs.writeFileSync(path.join(home, '.velar', 'config.json'), JSON.stringify({ token: 'vlr_not_a_real_token_1234', orgId: 'org_test', apiBaseUrl: 'http://127.0.0.1:45999' }))
const queued = () =>
  fs
    .readFileSync(path.join(project, '.velar', 'queue', 'lifecycle-pending.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l).eventType)

describe('velar init uses no network', { timeout: 120_000 }, () => {
  it.each([[['init']], [['init', '--manual']]])('%s, without an account', async (args) => {
    const r = await run(args)
    expect(attempts()).toEqual([])
    expect(r.code).toBe(0)
    // The recorder was really in place, in init and in the hooks it starts.
    expect(fs.readFileSync(netLog + '.loaded', 'utf8').trim().split('\n').length).toBeGreaterThan(5)
    expect(r.out).not.toMatch(/browser|Waiting for|Org ID:|Ingest Token/i)
    expect(r.lines.at(-1)).toBe('To connect to the dashboard, run velar login (if you used npx: npx @usevelar/cli login).')
    // init runs the hook once to test it, and Node.js (22.1 and later) keeps what it compiled then. The key signs the receipts (hook-trust.ts).
    expect(fs.readdirSync(path.join(home, '.velar')).sort()).toEqual([...('enableCompileCache' in Module ? ['compile-cache'] : []), 'record-key', 'vendor'])
  })

  it('init, connected: what there is to report waits in the queue', async () => {
    connect()
    const r = await run(['init'])
    expect(attempts()).toEqual([])
    expect(r.code).toBe(0)
    expect(r.out).toContain('Connected to Velar (org org_test)')
    expect(r.out).not.toContain('velar login')
    expect(queued()).toEqual(['test_pass', 'init_success'])
  })

  it('init with a token given on the command line saves it, and connects to nothing', async () => {
    const r = await run(['init', '--token', 'vlr_not_a_real_token_1234', '--org-id', 'org_test'])
    expect(attempts()).toEqual([])
    expect(r.code).toBe(0)
    expect(JSON.parse(fs.readFileSync(path.join(home, '.velar', 'config.json'), 'utf8')).orgId).toBe('org_test')
  })

  it('init with only half of a token pair says so and asks nothing', async () => {
    const r = await run(['init', '--token', 'vlr_not_a_real_token_1234'])
    expect(attempts()).toEqual([])
    expect(r.code).toBe(0)
    expect(r.out).toContain('--token and --org-id are needed together')
    expect(fs.existsSync(path.join(home, '.velar', 'config.json'))).toBe(false)
  })

  it.each([[['codex-init']], [['init', '--target', 'cursor']]])('%s, connected', async (args) => {
    connect()
    const r = await run(args)
    expect(attempts()).toEqual([])
    expect(r.out).toContain('installed in')
  })

  it('the recorder does see a command that connects', async () => {
    connect()
    expect((await run(['init'])).code).toBe(0)
    await run(['test'])
    expect(attempts()).not.toEqual([])
  })
})
