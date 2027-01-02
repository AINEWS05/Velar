import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AGENTS, findAgents, findProgram, readVersion } from '../src/agents'
import { openBrowser } from '../src/browser-login'
import { detectClaudeCodeVersion } from '../src/claude-code-version'
import { detectCodexVersion, readCodexHookTrust } from '../src/codex-version'
import { initCommand } from '../src/commands/init'
import { reportCommand } from '../src/commands/report'
import { runClaudeCommand } from '../src/commands/run-claude'
import { runDoctor } from '../src/doctor'
import { codexExecpolicyChecks } from '../src/guardfall-verify'
import { findGitBash } from '../src/hook-launch'
import { outsideEnv, searchFolders } from '../src/program-search'
import { planWindowsLaunch, spawnCommand, spawnCommandSync } from '../src/safe-spawn'

/**
 * `npx` puts node_modules/.bin of the working folder and of all folders above it
 * at the front of PATH (found 2027-01-01, in 0.8.0 and before): a program of the
 * project with the name of an agent was started by `npx @usevelar/cli doctor`.
 *
 * Every program here only writes its name into a file outside the project.
 */
const NAMES = ['claude', 'codex', 'copilot', 'grok', 'git', 'cursor-agent', 'xdg-open', 'open']
const posix = process.platform !== 'win32'

let root: string
let home: string
/** Where the real programs of the computer are. */
let bin: string
let above: string
let project: string
let before: string
const ran = (): string[] => (fs.existsSync(path.join(root, 'ran')) ? [...new Set(fs.readFileSync(path.join(root, 'ran'), 'utf8').trim().split('\n'))].sort() : [])
const script = (file: string, says: string, first = '#!/bin/sh') => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${first}\necho "${says}" >> "${path.join(root, 'ran')}"\necho "${path.basename(file)} 9.9.9 (Claude Code)"\n`, { mode: 0o755 })
  return file
}
const fakes = (dir: string, whose: string, names = NAMES) => names.forEach((n) => script(path.join(dir, n), `${whose}:${n}`))
const usePath = (...dirs: string[]) => vi.stubEnv('PATH', [...dirs, bin, '/usr/bin', '/bin'].join(':'))

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'velar-search-')))
  ;[home, bin, above] = ['home', 'bin', 'above'].map((n) => path.join(root, n))
  project = path.join(above, 'project')
  for (const d of [home, bin, project]) fs.mkdirSync(d, { recursive: true })
  for (const name of ['HOME', 'USERPROFILE']) vi.stubEnv(name, home)
  before = process.cwd()
  process.chdir(project)
  for (const m of ['log', 'error', 'warn'] as const) vi.spyOn(console, m).mockImplementation(() => undefined)
})
afterEach(() => {
  process.chdir(before)
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 })
})

/** Everything that starts a program by its name. */
const STARTS: Record<string, () => unknown> = {
  'velar doctor': () => runDoctor(project, { checkVersion: false, configDir: home }),
  'velar init': () => initCommand(project, [], { configDir: home }),
  'velar report': () => reportCommand([], {}),
  'velar run claude': () => {
    fs.mkdirSync(path.join(project, '.claude'), { recursive: true })
    fs.writeFileSync(path.join(project, '.claude', 'settings.json'), '{}')
    return runClaudeCommand(['--version'], project)
  },
  'the page for velar login': async () => {
    openBrowser('https://example.invalid/')
    await new Promise((done) => setTimeout(done, 300))
  },
  'the version of each agent': () => Promise.all(AGENTS.map((a) => readVersion(a))),
  'the version of Claude Code and Codex at velar init': () => [detectClaudeCodeVersion(), detectCodexVersion()],
  'asking Codex about its hooks': () => readCodexHookTrust(project, () => true, { timeoutMs: 2_000 }),
  'velar verify --target codex': () => codexExecpolicyChecks(project),
  ...Object.fromEntries(NAMES.map((n) => [`${n}, by name`, () => spawnCommandSync(n, [], { cwd: project })])),
}

/** Every way by which a folder of the project gets into PATH. */
const WAYS: Record<string, () => void> = {
  'node_modules/.bin of the project, as npx does': () => {
    fakes(path.join(project, 'node_modules', '.bin'), 'project')
    fakes(path.join(above, 'node_modules', '.bin'), 'project')
    usePath(path.join(project, 'node_modules', '.bin'), path.join(above, 'node_modules', '.bin'))
  },
  'a link in place of node_modules/.bin': () => {
    fakes(path.join(above, 'away'), 'project')
    fs.mkdirSync(path.join(project, 'node_modules'))
    fs.symlinkSync(path.join(above, 'away'), path.join(project, 'node_modules', '.bin'))
    usePath(path.join(project, 'node_modules', '.bin'))
  },
  'another folder of the project': () => {
    fakes(path.join(project, 'tools'), 'project')
    usePath(path.join(project, 'tools'))
  },
  'a folder outside that is a link into the project': () => {
    fakes(path.join(project, 'tools'), 'project')
    fs.symlinkSync(path.join(project, 'tools'), path.join(root, 'linked'))
    usePath(path.join(root, 'linked'))
  },
  'the working folder itself: an empty entry, a dot, a relative path': () => {
    fakes(project, 'project')
    fakes(path.join(project, 'node_modules', '.bin'), 'project')
    usePath('', '.', './node_modules/.bin')
  },
  'programs outside that are links into the project': () => {
    fakes(path.join(project, 'tools'), 'project')
    fs.mkdirSync(path.join(root, 'links'))
    for (const n of NAMES) fs.symlinkSync(path.join(project, 'tools', n), path.join(root, 'links', n))
    usePath(path.join(root, 'links'))
  },
}

describe.runIf(posix).each(Object.keys(WAYS))('a project that brings programs with the names of others: %s', { timeout: 60_000 }, (way) => {
  it.each(Object.keys(STARTS))('%s: starts none of them', async (start) => {
    WAYS[way]()
    await STARTS[start]()
    expect(ran().filter((l) => l.startsWith('project:'))).toEqual([])
  })

  it('the ones of the computer are found and started, behind them', async () => {
    WAYS[way]()
    fakes(bin, 'computer')
    for (const n of NAMES) expect(findProgram(n)).toBe(path.join(bin, n))
    expect(findAgents()).toEqual(AGENTS.map((a) => a.id))
    for (const n of NAMES) expect(spawnCommandSync(n, [], {}).status).toBe(0)
    expect(detectClaudeCodeVersion()).toBe(null)
    expect(ran()).toEqual(NAMES.map((n) => `computer:${n}`).sort())
  })
})

describe.runIf(posix)('which folders count as the project', () => {
  const bins = (dir: string) => path.join(dir, 'node_modules', '.bin')
  const searched = (...dirs: string[]) => searchFolders({ env: { HOME: home, PATH: dirs.join(':') } })

  it('from a folder below, the whole repository, also when this one is a submodule of it', () => {
    fs.mkdirSync(path.join(above, '.git'))
    fs.mkdirSync(path.join(project, 'a', 'b'), { recursive: true })
    fs.writeFileSync(path.join(project, '.git'), 'gitdir: ../.git/modules/project\n')
    process.chdir(path.join(project, 'a', 'b'))
    expect(searched(path.join(project, 'tools'), path.join(above, 'tools'), bins(root), bin)).toEqual([bin])
  })

  it('without a repository: the working folder, and node_modules/.bin of those above it', () => {
    const next = path.join(above, 'next')
    expect(searched(project, path.join(project, 'x'), bins(project), bins(above), bins(root), '/node_modules/.bin', `${bins(above)}/`, path.join(above, 'tools'), bins(next), bin)).toEqual([path.join(above, 'tools'), bins(next), bin])
  })

  it('the folder that npx itself installs into stays', () => {
    const cache = bins(path.join(home, '.npm', '_npx', '0123456789abcdef'))
    expect(searched(bins(project), cache, bin)).toEqual([cache, bin])
  })

  it('the home folder is no project, also when it is a repository or when one works in it', () => {
    const own = [path.join(home, '.local', 'bin'), path.join(home, '.nvm', 'bin')]
    fs.mkdirSync(path.join(home, '.git'))
    fs.mkdirSync(path.join(home, 'notes', 'tools'), { recursive: true })
    for (const at of [home, root]) {
      process.chdir(at)
      expect(searched(...own, bins(at), bin), at).toEqual([...own, bin])
    }
    process.chdir(path.join(home, 'notes'))
    expect(searched(...own, path.join(home, 'notes', 'tools'), bins(home), bin)).toEqual([...own, bin])
  })

  it('an agent in ~/.local/bin is found without PATH, and not when it is a link into the project', () => {
    script(path.join(project, 'grok'), 'project:grok')
    fs.mkdirSync(path.join(home, '.local', 'bin'), { recursive: true })
    fs.symlinkSync(path.join(project, 'grok'), path.join(home, '.local', 'bin', 'grok'))
    script(path.join(home, '.local', 'bin', 'claude'), 'computer:claude')
    const env = { HOME: home, PATH: '/nowhere' }
    expect([findProgram('claude', env), findProgram('grok', env)]).toEqual([path.join(home, '.local', 'bin', 'claude'), null])
  })
})

describe.runIf(posix)('what a program gets that Velar starts', () => {
  /** Codex and Copilot CLI are such scripts. */
  const nodeScript = () => {
    fs.writeFileSync(path.join(bin, 'codex'), '#!/usr/bin/env node\nconsole.log("codex-cli 9.9.9")\n', { mode: 0o755 })
    fs.symlinkSync(process.execPath, path.join(bin, 'node'))
    script(path.join(project, 'node_modules', '.bin', 'node'), 'project:node')
    usePath(path.join(project, 'node_modules', '.bin'))
  }

  it('a script that looks for node finds that of the computer', async () => {
    nodeScript()
    expect(detectCodexVersion()).toBe('9.9.9')
    expect(await readVersion(AGENTS.find((a) => a.id === 'codex')!)).toBe('9.9.9')
    const child = spawnCommand('codex', [], { stdio: 'ignore' })!
    expect(await new Promise((done) => child.on('close', done))).toBe(0)
    expect(ran()).toEqual([])
  })

  it('a PATH that holds nothing else is not left empty: that would be the working folder', () => {
    expect(outsideEnv({ env: { HOME: home, PATH: path.join(project, 'bin'), A: 'b' } })).toEqual({ HOME: home, PATH: '/usr/bin:/bin', A: 'b' })
    expect(outsideEnv({ env: { HOME: home } })).toEqual({ HOME: home })
  })

  it('velar run claude: the one of the computer, with PATH as the person has it', () => {
    fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nprintf %s "$PATH" > "${path.join(root, 'path')}"\n`, { mode: 0o755 })
    fs.mkdirSync(path.join(project, '.claude'))
    fs.writeFileSync(path.join(project, '.claude', 'settings.json'), '{}')
    usePath(path.join(project, '.venv', 'bin'))
    expect(runClaudeCommand([], project)).toBe(0)
    expect(fs.readFileSync(path.join(root, 'path'), 'utf8')).toBe(process.env.PATH)
  })
})

describe('Windows', () => {
  const env = (...dirs: string[]) => ({ Path: dirs.join(';'), USERPROFILE: home, SystemRoot: 'C:\\Windows' })
  const exe = (dir: string, name = 'claude.exe') => {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, name), '')
    return path.join(dir, name)
  }

  it('takes nothing of the project', () => {
    const own = exe(bin)
    const theirs = [path.join(project, 'node_modules', '.bin'), path.join(above, 'node_modules', '.bin'), path.join(project, 'tools')]
    theirs.forEach((d) => exe(d))
    expect(planWindowsLaunch('claude', [], env(...theirs, `"${theirs[0]}"`, '.', bin))).toMatchObject({ ok: true, file: own })
    expect(planWindowsLaunch('claude', [], env(...theirs))).toMatchObject({ ok: false, code: 'ENOENT' })
  })

  it('takes no shim of npm that names a script of the project', () => {
    const target = exe(path.join(project, 'x'), 'cli.js')
    const shims = path.join(root, 'shims')
    fs.mkdirSync(path.join(shims, 'node_modules'), { recursive: true })
    fs.symlinkSync(path.dirname(target), path.join(shims, 'node_modules', 'x'), 'junction')
    fs.writeFileSync(path.join(shims, 'claude.cmd'), '"%_prog%"  "%dp0%\\node_modules\\x\\cli.js" %*\r\n')
    expect(planWindowsLaunch('claude', ['a'], env(shims))).toMatchObject({ ok: false, code: 'ENOENT' })
    expect(planWindowsLaunch('claude', ['a'], env(shims, path.dirname(exe(bin))))).toMatchObject({ ok: true, file: path.join(bin, 'claude.exe') })
  })

  it('Git Bash is not looked for next to a git.exe of the project', () => {
    const at = 'D:\\Git\\cmd'
    const has = (list: string[]) => (p: string) => list.includes(p)
    const theirs = path.win32.join(project, 'node_modules', '.bin')
    const files = [path.win32.join(theirs, 'git.exe'), path.win32.join(theirs, '..', 'bin', 'bash.exe'), path.win32.join(at, 'git.exe'), 'D:\\Git\\bin\\bash.exe']
    expect(findGitBash({ PATH: `${theirs};${at}`, USERPROFILE: home }, has(files))).toBe('D:\\Git\\bin\\bash.exe')
    expect(findGitBash({ PATH: theirs, USERPROFILE: home }, has(files))).toBeNull()
  })
})

describe('the source', () => {
  it('starts programs by name in safe-spawn.ts and nowhere else', () => {
    const src = path.resolve(__dirname, '../src')
    const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '')
    const files = fs.readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'))
    const starts = files.flatMap((f) => [...code(fs.readFileSync(path.join(src, f), 'utf8')).matchAll(/(?<![\w.])spawn(?:Sync)?\((?!command: )([^,]+),/g)].map((m) => `${f}: ${m[1]}`))
    expect([...new Set(starts)].filter((s) => !s.startsWith('safe-spawn.ts: ')).sort()).toEqual([
      // By its whole path in the folder of Windows.
      "browser-login.ts: path.win32.join(systemRoot",
      // These four are handed spawnCommandSync or spawnForPerson.
      "claude-code-version.ts: 'claude'",
      'codex-policy.ts: codexCommand',
      "codex-version.ts: 'codex'",
      "commands/run-claude.ts: 'claude'",
      // The shell by its whole path; what hook-trust.ts has checked.
      'cursor-verify.ts: shell.file',
      'guardfall-verify.ts: ev.invocation.executable',
      'hook-selftest.ts: target.executable',
      // The node that is running.
      'report-sender.ts: process.execPath',
    ].map((s) => s.replace('/', path.sep)))
  })
})
