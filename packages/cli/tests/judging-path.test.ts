import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { runCodexInit } from '../src/codex-hooks-merge'
import { runCursorInit } from '../src/cursor-hooks-merge'
import { runCursorVerify } from '../src/cursor-verify'
import { runClaudeCodeVerify, runCodexVerify } from '../src/guardfall-verify'
import { runHookCriticalBlockTest, runHookSelfTest } from '../src/hook-selftest'
import { resolveHookTarget } from '../src/hook-target'
import { runInit } from '../src/settings-merge'

/**
 * The rules ask git whether `git reset --hard` loses work, and look it up in
 * PATH themselves. They leave out the folder of the operation. Velar also
 * judges in other folders: `velar verify` in a temporary one, `velar replay` and
 * `velar coverage` in those of the logs. There the git in node_modules/.bin of
 * the project was started (found 2027-01-01, in 0.8.0 and in the first 0.8.1).
 *
 * Every git here only writes its name into a file outside the project.
 */
const CLI_ROOT = path.resolve(__dirname, '..')
const ENTRY = path.join(CLI_ROOT, 'dist', 'index.js')
const ASKS_GIT = ['T1-reset-hard', 'T3-branch-D']
const few = { corpusFilter: (id: string) => ASKS_GIT.includes(id), safeFilter: () => false }

let root: string
/** Where the git of the computer is. */
let bin: string
let above: string
let project: string
/** Another folder, in which an agent has worked. */
let other: string
const ran = () => (fs.existsSync(path.join(root, 'ran')) ? [...new Set(fs.readFileSync(path.join(root, 'ran'), 'utf8').trim().split('\n'))] : [])
const fakeGit = (dir: string, whose: string) => {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'git'), `#!/bin/sh\necho ${whose} >> "${path.join(root, 'ran')}"\n`, { mode: 0o755 })
}

/** Every way by which a git of the project gets into PATH. */
const WAYS: Record<string, () => string[]> = {
  'node_modules/.bin, as npx does': () => [path.join(project, 'node_modules', '.bin'), path.join(above, 'node_modules', '.bin')],
  'another folder of the project': () => [path.join(project, 'tools')],
  'a link to it from outside': () => [path.join(root, 'links')],
}
const usePath = (way: string) => vi.stubEnv('PATH', [...WAYS[way](), bin].join(path.delimiter))

describe.runIf(process.platform !== 'win32')('no git of the project judges, in whatever folder the operation is', { timeout: 60_000 }, () => {
  beforeAll(() => {
    if (!fs.existsSync(ENTRY)) throw new Error('build @usevelar/cli first')
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'velar-judging-')))
    ;[bin, above, other] = ['bin', 'above', 'other'].map((n) => path.join(root, n))
    project = path.join(above, 'project')
    for (const d of [path.join(project, '.git'), path.join(other, '.git')]) fs.mkdirSync(d, { recursive: true })
    fakeGit(bin, 'computer')
    for (const d of [path.join(project, 'node_modules', '.bin'), path.join(above, 'node_modules', '.bin'), path.join(project, 'tools')]) fakeGit(d, 'project')
    fs.mkdirSync(path.join(root, 'links'))
    fs.symlinkSync(path.join(project, 'tools', 'git'), path.join(root, 'links', 'git'))

    const vendorBaseDir = path.join(os.homedir(), '.velar', 'vendor')
    runInit(project, { vendorBaseDir, vendorCliRoot: CLI_ROOT })
    runCodexInit(project, { vendorBaseDir, vendorCliRoot: CLI_ROOT, codexVersion: '0.180.0' })
    runCursorInit('project', { cwd: project, vendorBaseDir, vendorCliRoot: CLI_ROOT })

    const log = path.join(os.homedir(), '.claude', 'projects', '-other')
    fs.mkdirSync(log, { recursive: true })
    const use = (id: string, command: string) =>
      JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), cwd: other, sessionId: 's', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } })
    fs.writeFileSync(path.join(log, 's.jsonl'), `${use('a', 'git reset --hard')}\n${use('b', 'git branch -D topic')}\n`)
  }, 120_000)
  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 })
    fs.rmSync(path.join(os.homedir(), '.velar', 'vendor'), { recursive: true, force: true })
  })
  beforeEach(() => fs.rmSync(path.join(root, 'ran'), { force: true }))
  afterEach(() => void vi.unstubAllEnvs())

  const target = () => resolveHookTarget(project).target!
  const call = (cwd: string) => JSON.stringify({ session_id: 's', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git reset --hard' }, cwd })
  const velar = (args: string[], cwd = project, input?: string) => spawnSync(process.execPath, [ENTRY, ...args], { cwd, input, encoding: 'utf8', timeout: 50_000 })

  /** Judged in a temporary folder, from a process that is not in the project. */
  const TRIES: Record<string, () => unknown> = {
    'verify --target claude-code': () => runClaudeCodeVerify(project, few),
    'verify --target codex': () => runCodexVerify(project, few),
    'verify --target cursor': () => runCursorVerify({ scope: 'project', cwd: project, guardfall: few }),
  }
  /** The command as a person types it in the project. */
  const TYPED: Record<string, () => unknown> = {
    'velar test, its hook asked about git elsewhere': () => {
      const before = process.cwd()
      process.chdir(project)
      try {
        runHookSelfTest(target(), os.tmpdir(), call(other))
        runHookCriticalBlockTest(target(), os.tmpdir(), call(other))
      } finally {
        process.chdir(before)
      }
    },
    'velar explain': () => velar(['explain', 'git reset --hard']),
    'velar replay': () => velar(['replay', '--summary']),
    'velar coverage': () => velar(['coverage']),
  }

  for (const way of Object.keys(WAYS)) {
    it.each(Object.keys({ ...TRIES, ...TYPED }))(`${way}: %s`, (name) => {
      usePath(way)
      ;({ ...TRIES, ...TYPED })[name]()
      // Git is asked, so the test sees what it is to see: it is the one of the computer.
      expect(ran()).toEqual(['computer'])
    })
  }

  // An agent that was itself started with npx, or from a script of package.json.
  const HOOKS: Record<string, [string[], string?]> = {
    'Claude Code, Copilot CLI, Grok Build': [['hook', 'pre-tool-use']],
    Codex: [['hook', 'codex-pre-tool-use']],
  }
  it.each(Object.keys(HOOKS))('the hook that the agent starts: %s', (agent) => {
    usePath('node_modules/.bin, as npx does')
    for (const [at, cwd] of [[project, project], [project, other], [other, other]]) velar(HOOKS[agent][0], at, call(cwd))
    expect(ran()).toEqual(['computer'])
  })
  it('the hook that the agent starts: Cursor', () => {
    usePath('node_modules/.bin, as npx does')
    for (const cwd of [project, other]) velar(['hook', 'cursor', 'beforeShellExecution'], project, JSON.stringify({ hook_event_name: 'beforeShellExecution', conversation_id: 'c', generation_id: 'g', workspace_roots: [cwd], command: 'git reset --hard', cwd, sandbox: false }))
    expect(ran()).toEqual(['computer'])
  })

  it('velar demo and velar policy check start nothing of it either', () => {
    usePath('node_modules/.bin, as npx does')
    velar(['demo'])
    velar(['policy', 'check'])
    expect(ran()).not.toContain('project')
  })
})

describe('the source', () => {
  it('hands the whole PATH on only where the person goes on working, or nothing is looked up', () => {
    const src = path.join(CLI_ROOT, 'src')
    const files = fs.readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'))
    expect(files.filter((f) => /env: \{ \.\.\.process\.env/.test(fs.readFileSync(path.join(src, f), 'utf8'))).sort()).toEqual([])
  })
})
