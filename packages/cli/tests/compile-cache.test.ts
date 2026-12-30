/**
 * What Node.js keeps of the compiled hook (src/compile-cache.ts): where it lies,
 * that only the person can open it, and that the hook decides the same when it is
 * broken, cannot be written or does not exist. The copy that `velar init` makes,
 * in a temporary HOME. Commands are only judged.
 */
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import Module from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { compileCacheFolders } from '../src/compile-cache'
import { notInAnAgent } from './fixtures/not-in-an-agent'

const CLI = path.resolve(__dirname, '..', 'dist', 'index.js')
/** Node.js 22.1 and later. */
const HAS_IT = 'enableCompileCache' in Module
const posix = process.platform !== 'win32'
/** root opens everything. */
const asUser = posix && process.getuid!() !== 0

let home = ''
let project = ''
let entry = ''
/** ~/.velar/compile-cache, and the folder of this version in it. */
let all = ''
let own = ''

function env(more: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const { NODE_COMPILE_CACHE: _a, NODE_DISABLE_COMPILE_CACHE: _b, NODE_OPTIONS: _c, ...rest } = notInAnAgent()
  return { ...rest, HOME: home, USERPROFILE: home, VELAR_LANG: 'en', ...more }
}

beforeAll(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'velar-compiled-')))
  project = path.join(home, 'project')
  fs.mkdirSync(project)
  const init = spawnSync(process.execPath, [CLI, 'init', '--target', 'claude-code'], { cwd: project, env: env(), encoding: 'utf8' })
  expect(init.status, init.stderr).toBe(0)
  const vendor = path.join(home, '.velar', 'vendor')
  const [version] = fs.readdirSync(vendor)
  entry = path.join(vendor, version, 'node_modules', '@usevelar', 'cli', 'dist', 'index.js')
  all = path.join(home, '.velar', 'compile-cache')
  own = path.join(all, version)
}, 60_000)
afterAll(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 }))

const HOOKS = { 'claude-code': 'pre-tool-use', codex: 'codex-pre-tool-use' } as const
function hook(host: keyof typeof HOOKS, command: string, more?: NodeJS.ProcessEnv): { stopped: boolean; code: number | null; stderr: string } {
  const input = JSON.stringify({ session_id: 's', cwd: project, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'c', tool_input: { command } })
  const r = spawnSync(process.execPath, [entry, 'hook', HOOKS[host]], { cwd: project, env: env(more), input, encoding: 'utf8' })
  return { stopped: host === 'codex' ? /"permissionDecision":\s*"deny"/.test(r.stdout) : r.status === 2, code: r.status, stderr: r.stderr }
}

/** Both hooks, one operation that goes through and one that a rule stops. */
function judgesAsAlways(before: () => void = () => {}, more?: NodeJS.ProcessEnv): void {
  for (const host of Object.keys(HOOKS) as Array<keyof typeof HOOKS>) {
    before()
    expect(hook(host, 'git status', more), host).toEqual({ stopped: false, code: 0, stderr: '' })
    before()
    const stop = hook(host, 'git push --force origin main', more)
    expect(stop.stopped, host).toBe(true)
    // By the rule, not because the hook could not go on.
    expect(host === 'codex' || stop.stderr.includes('git-force-push-protected-branch'), stop.stderr).toBe(true)
  }
}

const files = (): string[] =>
  fs
    .readdirSync(all, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.join(e.parentPath, e.name))
    .sort()
const mode = (p: string) => (fs.statSync(p).mode & 0o777).toString(8)

/** Folders that a test has closed are opened again, and everything is gone. */
beforeEach(() => {
  if (fs.lstatSync(all, { throwIfNoEntry: false })?.isDirectory()) {
    fs.chmodSync(all, 0o700)
    for (const e of fs.readdirSync(all, { recursive: true, withFileTypes: true })) if (e.isDirectory()) fs.chmodSync(path.join(e.parentPath, e.name), 0o700)
  }
  fs.rmSync(all, { recursive: true, force: true })
})

describe('where it lies', () => {
  it.each([
    ['/home/u/.velar/vendor/0.8.0/node_modules/@usevelar/cli/dist/compile-cache.js', ['/home/u/.velar/compile-cache', '/home/u/.velar/compile-cache/0.8.0']],
    ['/home/u/.velar/vendor/0.8.0+73a98361dc68/node_modules/@usevelar/cli/dist/compile-cache.js', ['/home/u/.velar/compile-cache', '/home/u/.velar/compile-cache/0.8.0+73a98361dc68']],
    // Not made by `velar init`: no folder that the rules protect.
    ['/home/u/code/velar/packages/cli/dist/compile-cache.js', null],
    ['/home/u/.npm/_npx/1/node_modules/@usevelar/cli/dist/compile-cache.js', null],
    ['/home/u/my.velar/vendor/0.8.0/node_modules/@usevelar/cli/dist/compile-cache.js', null],
  ])('%s', (file, folders) => {
    expect(compileCacheFolders(file)?.map((f) => f.split(path.sep).join('/')) ?? null).toEqual(folders)
  })

  it.skipIf(!HAS_IT)('is made by the first hook, one folder for each version, only for the person, and read by the next', () => {
    judgesAsAlways()
    expect(fs.readdirSync(all)).toEqual([path.basename(own)])
    const first = files()
    expect(first.length).toBeGreaterThan(20)
    if (posix) expect([mode(all), mode(own)]).toEqual(['700', '700'])
    // What does not fit is written anew; what is taken stays as it is.
    const written = first.map((f) => fs.statSync(f).mtimeMs)
    judgesAsAlways()
    expect(files()).toEqual(first)
    expect(first.map((f) => fs.statSync(f).mtimeMs)).toEqual(written)
  })

  it.skipIf(!HAS_IT)('is where the running copy is, also when HOME names another folder', () => {
    const elsewhere = path.join(home, 'elsewhere')
    fs.mkdirSync(elsewhere)
    hook('claude-code', 'git status', { HOME: elsewhere, USERPROFILE: elsewhere })
    expect(files().length).toBeGreaterThan(20)
    expect(fs.existsSync(path.join(elsewhere, '.velar', 'compile-cache'))).toBe(false)
  })

  it.skipIf(!HAS_IT)('other commands of the CLI do not use it', () => {
    spawnSync(process.execPath, [entry, 'explain', 'git status'], { cwd: project, env: env() })
    expect(fs.existsSync(all)).toBe(false)
  })
})

describe.skipIf(!HAS_IT)('when it is broken, the hook decides as always and writes it anew', () => {
  const BROKEN: Record<string, (text: Buffer, i: number, texts: Buffer[]) => Buffer> = {
    'every file empty': () => Buffer.alloc(0),
    'every file cut in half': (b) => b.subarray(0, b.length >> 1),
    'every file full of something else': (b) => crypto.randomBytes(b.length),
    'one byte changed in the middle': (b) => {
      const c = Buffer.from(b)
      c[c.length >> 1] ^= 0xff
      return c
    },
    'one byte changed at the end': (b) => {
      const c = Buffer.from(b)
      c[c.length - 1] ^= 0xff
      return c
    },
    'every file holds what belongs to the next one': (_b, i, texts) => texts[(i + 1) % texts.length],
  }
  it.each(Object.entries(BROKEN))('%s', (_name, change) => {
    judgesAsAlways()
    const names = files()
    const texts = names.map((f) => fs.readFileSync(f))
    const breakAll = () => names.forEach((f, i) => fs.writeFileSync(f, change(texts[i], i, texts)))
    judgesAsAlways(breakAll)
    judgesAsAlways()
    const again = names.map((f) => fs.readFileSync(f).length)
    expect(again.filter((n, i) => n < texts[i].length / 2)).toEqual([])
  }, 30_000)
})

describe('when it cannot be written, the hook decides as always', () => {
  it('a file stands in its place', () => {
    fs.writeFileSync(all, 'x')
    judgesAsAlways()
    expect(fs.readFileSync(all, 'utf8')).toBe('x')
  })

  it.skipIf(!asUser)('the outer folder is closed', () => {
    fs.mkdirSync(all, { mode: 0o500 })
    judgesAsAlways()
    expect(fs.readdirSync(all)).toEqual([])
  })

  it.skipIf(!asUser)('the folder of the version is closed', () => {
    fs.mkdirSync(own, { recursive: true, mode: 0o700 })
    fs.chmodSync(own, 0o500)
    judgesAsAlways()
    expect(fs.readdirSync(own)).toEqual([])
  })

  it.skipIf(!asUser || !HAS_IT)('no file can be added or read any more', () => {
    judgesAsAlways()
    const [inner] = fs.readdirSync(own).map((d) => path.join(own, d))
    for (const f of files()) fs.chmodSync(f, 0o000)
    fs.chmodSync(inner, 0o500)
    judgesAsAlways()
  })
})

describe.skipIf(!posix)('a folder that others could have changed is not used', () => {
  it.each([['755', 0o755], ['770', 0o770], ['777', 0o777]])('others may open it: %s', (_name, open) => {
    for (const [dir, other] of [[all, own], [own, all]]) {
      fs.rmSync(all, { recursive: true, force: true })
      fs.mkdirSync(own, { recursive: true, mode: 0o700 })
      fs.chmodSync(dir, open)
      fs.chmodSync(other, 0o700)
      judgesAsAlways()
      expect(files()).toEqual([])
    }
  })

  it('it is a link to another folder', () => {
    const target = path.join(home, 'target')
    fs.mkdirSync(target, { mode: 0o700 })
    fs.symlinkSync(target, all)
    judgesAsAlways()
    expect(fs.readdirSync(target)).toEqual([])
  })
})

describe('Node.js without it', () => {
  const preload = (name: string, body: string) => {
    const file = path.join(home, `${name}.cjs`)
    fs.writeFileSync(file, body)
    return { NODE_OPTIONS: `--require ${file}` }
  }
  it('before 22.1 there is no such function: nothing is made', () => {
    judgesAsAlways(undefined, preload('without', "delete require('node:module').enableCompileCache"))
    expect(fs.existsSync(all)).toBe(false)
  })

  it('it throws', () => {
    judgesAsAlways(undefined, preload('throws', "require('node:module').enableCompileCache = () => { throw new Error('no') }"))
  })
})
