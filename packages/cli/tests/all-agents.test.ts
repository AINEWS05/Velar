import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { agentStatuses, lastRuns, shownTime, statusLevel, type AgentStatusOptions } from '../src/agent-status'
import { AGENTS, findAgents, findProgram, readVersion, agentById, type AgentId } from '../src/agents'
import { findAgentHook, findClaudeHookFile } from '../src/agent-hooks'
import { runCodexInit } from '../src/codex-hooks-merge'
import { initCommand } from '../src/commands/init'
import { testCommand } from '../src/commands/test'
import { runDoctor } from '../src/doctor'
import { setUpLine, setUpOthers } from '../src/init-agents'
import { runInit } from '../src/settings-merge'
import { runUninstall } from '../src/uninstall'

/** 0.7.0: `velar init` for every agent of the machine, one line for each in `velar doctor`, and all of it taken back by `velar uninstall`. */
const CLI_ROOT = path.resolve(__dirname, '..')
const CLI = path.join(CLI_ROOT, 'dist', 'index.js')
const ALL: AgentId[] = ['claude-code', 'codex', 'copilot', 'grok-build']
const posix = process.platform !== 'win32'

let root: string
let dir: string
let logs: string[]
beforeAll(() => {
  if (!fs.existsSync(CLI)) throw new Error('run `pnpm build` first')
})
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-all-'))
  dir = path.join(root, 'project')
  fs.mkdirSync(dir)
  logs = []
  for (const k of ['log', 'warn', 'error'] as const) vi.spyOn(console, k).mockImplementation((m?: unknown) => void logs.push(String(m)))
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 })
})

// The copy goes into the (temporary) home folder: a hook is started from nowhere else (hook-trust.ts).
const vendor = () => ({ vendorCliRoot: CLI_ROOT })
const init = (agents: AgentId[], argv: string[] = []) => initCommand(dir, argv, { ...vendor(), configDir: path.join(root, 'config'), agents, codexVersion: '0.180.0' })
const at = (...p: string[]) => path.join(dir, ...p)
const put = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(at(file)), { recursive: true })
  fs.writeFileSync(at(file), text)
}
/** Every file of the project with what it holds. */
function files(folder = dir): Record<string, string> {
  const out: Record<string, string> = {}
  for (const e of fs.readdirSync(folder, { withFileTypes: true })) {
    const full = path.join(folder, e.name)
    if (e.isDirectory()) {
      out[path.relative(dir, full) + '/'] = ''
      Object.assign(out, files(full))
    } else out[path.relative(dir, full)] = fs.readFileSync(full, 'utf8')
  }
  return out
}
const withoutLog = (f: Record<string, string>) => Object.fromEntries(Object.entries(f).filter(([k]) => !k.startsWith('.velar')))
const count = (text: string, word: string) => text.split(word).length - 1

const CLAUDE = '.claude/settings.local.json'
const CODEX = '.codex/hooks.json'
const COPILOT = '.github/copilot/settings.local.json'
const GROK = '.grok/hooks/velar.json'

describe('velar init', { timeout: 60_000 }, () => {
  it('sets up all four in one go, says for each where, and ends with the one thing left to do', async () => {
    expect(await init(ALL)).toBe(0)
    for (const f of [CLAUDE, CODEX, GROK]) expect(fs.existsSync(at(f)), f).toBe(true)
    const line = (label: string) => logs.filter((l) => /^[✔✖－] /.test(l) && l.includes(label) && l.includes(':'))
    expect(line('Claude Code').some((l) => l.includes(CLAUDE))).toBe(true)
    expect(line('Codex CLI').some((l) => l.includes(CODEX))).toBe(true)
    expect(line('GitHub Copilot CLI').some((l) => l.includes('同じ操作で2回動かない'))).toBe(true)
    expect(line('Grok Build').some((l) => l.includes(GROK))).toBe(true)
    expect(logs.at(-1)).toContain('次にやることは1つです')
    expect(logs.at(-1)).toContain('codex を起動')
  })

  it('no operation is checked twice: Copilot CLI has one hook to run, Grok Build the same command in both files', async () => {
    await init(ALL)
    expect(fs.existsSync(at(COPILOT))).toBe(false)
    expect(findClaudeHookFile(dir)).toBe(at(CLAUDE))
    if (posix) expect(findAgentHook(dir, 'grok')?.command).toBe(JSON.parse(fs.readFileSync(at(CLAUDE), 'utf8')).hooks.PreToolUse[0].hooks[0].command)
  })

  it('without Claude Code, each of the others gets its own, and nothing is written for Claude Code', async () => {
    expect(await init(['codex', 'copilot', 'grok-build'])).toBe(0)
    expect(Object.keys(files()).filter((f) => !f.endsWith('/') && !f.startsWith('.velar')).sort()).toEqual([CODEX, COPILOT, GROK].sort())
    expect(logs.filter((l) => l.startsWith('－ Claude Code'))).toHaveLength(1)
  })

  it('leaves alone what is not on this machine', async () => {
    expect(await init(['claude-code'])).toBe(0)
    expect(Object.keys(withoutLog(files())).filter((f) => !f.endsWith('/'))).toEqual([CLAUDE])
    expect(logs.filter((l) => l.startsWith('－ '))).toHaveLength(3)
    expect(logs.at(-1)).not.toContain('Codex')
  })

  it('finds none: Claude Code as before, and says so', async () => {
    expect(await init([])).toBe(0)
    expect(fs.existsSync(at(CLAUDE))).toBe(true)
    expect(logs.join('\n')).toContain('見つかりませんでした')
  })

  it('a second time changes no file of an agent', async () => {
    await init(ALL)
    const before = withoutLog(files())
    logs.length = 0
    expect(await init(ALL)).toBe(0)
    expect(withoutLog(files())).toEqual(before)
    expect(logs.filter((l) => l.includes('もう入っています'))).toHaveLength(3)
  })

  it('a file it cannot read stops only that agent, is left alone, and the exit code says so', async () => {
    put(CODEX, '{ not json')
    expect(await init(ALL)).toBe(1)
    expect(fs.readFileSync(at(CODEX), 'utf8')).toBe('{ not json')
    for (const f of [CLAUDE, GROK]) expect(fs.existsSync(at(f)), f).toBe(true)
    expect(logs.some((l) => l.startsWith('✖ Codex CLI'))).toBe(true)
  })

  it('the same for the file of Claude Code: Copilot CLI then gets a hook of its own', async () => {
    put(CLAUDE, '{ not json')
    expect(await init(ALL)).toBe(1)
    expect(fs.readFileSync(at(CLAUDE), 'utf8')).toBe('{ not json')
    for (const f of [CODEX, COPILOT, GROK]) expect(fs.existsSync(at(f)), f).toBe(true)
  })

  it('--target claude-code: only that one, and what the others have here is brought up to date', async () => {
    expect(await init(ALL, ['--target', 'claude-code'])).toBe(0)
    expect(Object.keys(withoutLog(files())).filter((f) => !f.endsWith('/'))).toEqual([CLAUDE])
  })

  it('Windows: Grok Build runs the hook of Claude Code alone when that one blocks on a failure, and gets its own otherwise', () => {
    const options = { ...vendor(), platform: 'win32' as const, gitBashPath: null }
    runInit(dir, { ...options, claudeCodeVersion: '2.1.358' })
    expect(setUpOthers(dir, ['grok-build'], options).find((s) => s.id === 'grok-build')).toMatchObject({ state: 'through-claude', file: CLAUDE })
    expect(fs.existsSync(at(GROK))).toBe(false)
    fs.rmSync(at(CLAUDE))
    runInit(dir, { ...options, claudeCodeVersion: '2.1.200' })
    expect(setUpOthers(dir, ['grok-build'], options).find((s) => s.id === 'grok-build')).toMatchObject({ state: 'installed', file: GROK })
  })

  it('one line for each, in both languages', () => {
    for (const language of ['ja', 'en'] as const) {
      for (const state of ['installed', 'upgraded', 'already', 'through-claude', 'not-found', 'failed'] as const) expect(setUpLine({ id: 'codex', state, file: CODEX, error: 'x' }, language)).not.toMatch(/\n|undefined/)
    }
  })
})

describe('what was there before', { timeout: 60_000 }, () => {
  /** Hooks of the person or of other tools, written by hand: odd spaces, no newline at the end, Windows line ends. */
  const MINE: Record<string, string> = {
    [CLAUDE]: '{"permissions": {"allow": ["Bash(ls:*)"]},\n   "hooks": {"PreToolUse": [{"matcher": "Bash", "hooks": [{"type": "command", "command": "./mine.sh"}]}]}}',
    [CODEX]: '{ "hooks": { "PreToolUse": [ { "matcher": "*", "hooks": [ { "type": "command", "command": "./mine.sh" } ] } ], "Stop": [] } }\n\n',
    [COPILOT]: '{\r\n\t"hooks": {\r\n\t\t"preToolUse": [{ "type": "command", "bash": "./mine.sh" }]\r\n\t}\r\n}\r\n',
    [GROK]: '{"hooks":{"PreToolUse":[{"hooks":[{"type":"command","command":"./mine.sh"}]}]}}',
    '.grok/hooks/other.json': '{"hooks":{}}',
    'README.md': 'x\n',
  }

  it.each([
    ['all four', ALL],
    ['without Claude Code', ['codex', 'copilot', 'grok-build'] as AgentId[]],
  ])('%s: hooks of others stay, and uninstall gives every file back byte for byte', async (_name, agents) => {
    for (const [f, text] of Object.entries(MINE)) put(f, text)
    const before = files()
    expect(await init(agents)).toBe(0)
    for (const f of [CLAUDE, CODEX, COPILOT, GROK]) expect(count(fs.readFileSync(at(f), 'utf8'), './mine.sh'), f).toBe(1)
    await init(agents)
    runUninstall(dir)
    expect(files()).toEqual(before)
  })

  it('from an older Velar to this one, then uninstall: the file of before the first init', () => {
    put(CLAUDE, MINE[CLAUDE])
    const older = path.join(root, 'older')
    fs.mkdirSync(path.join(older, 'dist'), { recursive: true })
    fs.writeFileSync(path.join(older, 'package.json'), JSON.stringify({ name: '@usevelar/cli', version: '0.0.1' }))
    fs.writeFileSync(path.join(older, 'dist', 'index.js'), '//\n')
    runInit(dir, { ...vendor(), vendorCliRoot: older, claudeCodeVersion: '2.1.358' })
    runInit(dir, { ...vendor(), claudeCodeVersion: '2.1.358' })
    expect(fs.readdirSync(at('.claude')).length).toBe(3)
    runUninstall(dir)
    expect(files()).toEqual({ '.claude/': '', [path.join('.claude', 'settings.local.json')]: MINE[CLAUDE] })
  })

  it('changed by the person since: the change stays, and so do the copies', async () => {
    put(CODEX, MINE[CODEX])
    await init(['codex'])
    const now = JSON.parse(fs.readFileSync(at(CODEX), 'utf8'))
    now.mine = 'new'
    fs.writeFileSync(at(CODEX), JSON.stringify(now))
    const r = runUninstall(dir)
    const left = JSON.parse(fs.readFileSync(at(CODEX), 'utf8'))
    expect(left.mine).toBe('new')
    expect(JSON.stringify(left)).toContain('./mine.sh')
    expect(JSON.stringify(left)).not.toContain('codex-pre-tool-use')
    expect(r.backupPaths.every((p) => fs.existsSync(p))).toBe(true)
    expect(fs.readdirSync(at('.codex')).length).toBe(3)
  })

  it('nothing was there: nothing is left', async () => {
    await init(ALL)
    runUninstall(dir)
    expect(files()).toEqual({})
  })
})
