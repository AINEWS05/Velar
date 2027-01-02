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
import { CODEX_RECEIPT_FILE_NAME, readInstallReceipt, writeInstallReceipt } from '../src/install-receipt'
import { standInCopy } from './fixtures/stand-in-copy'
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

const vendor = () => ({ vendorBaseDir: path.join(os.homedir(), '.velar', 'vendor'), vendorCliRoot: CLI_ROOT })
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

describe('velar doctor, a line for each agent', { timeout: 60_000 }, () => {
  const versions = { 'claude-code': '2.1.358', codex: '0.180.0', copilot: '1.0.129', 'grok-build': '1.0.116' }
  const statuses = async (more: Partial<AgentStatusOptions> = {}) => Object.fromEntries((await agentStatuses(dir, { language: 'ja', found: ALL, versions, ...more })).map((s) => [s.id, s]))
  const event = (agentName: string, ms: number) => {
    fs.mkdirSync(at('.velar'), { recursive: true })
    fs.appendFileSync(at('.velar', 'events.jsonl'), JSON.stringify({ timestamp: new Date(ms).toISOString(), agentName, decision: 'allowed' }) + '\n')
  }

  it('nothing installed: says that nothing is checked, and what to run', async () => {
    const s = await statuses()
    for (const id of ALL) expect(s[id]).toMatchObject({ state: 'not-installed', line: expect.stringMatching(/効いていません。直し方: velar init$/) })
  })

  it('not on this machine', async () => {
    const s = await statuses({ found: [] })
    for (const id of ALL) expect(s[id].state).toBe('absent')
  })

  it('not on this machine, while there is a hook that it would read: not found, as `velar init` says', async () => {
    await init(['claude-code'])
    const s = await statuses({ found: ['claude-code'] })
    expect(s['claude-code'].state).toBe('not-yet')
    for (const id of ['codex', 'copilot', 'grok-build'] as const) {
      expect(s[id].state, id).toBe('absent')
      expect(s[id].line).toMatch(/: このパソコンに見つかりません$/)
      expect(statusLevel(s[id])).toBe('pass')
    }
    const en = await statuses({ found: ['claude-code'], language: 'en' })
    expect(en['grok-build'].line).toBe('Grok Build: not found on this computer')
  })

  it('taken off this machine after it was set up: not found, whatever is left of its hook, and when it last ran', async () => {
    await init(ALL)
    event('codex', Date.parse('2026-12-27T00:00:00Z'))
    fs.rmSync(at(CODEX))
    const s = await statuses({ found: ['claude-code'] })
    expect(s.codex).toMatchObject({ state: 'absent', line: `Codex CLI: このパソコンに見つかりません。最後に動いた時刻 ${shownTime(Date.parse('2026-12-27T00:00:00Z'))}` })
    expect(s['grok-build'].line).toBe('Grok Build: このパソコンに見つかりません')
  })

  it('installed and never run: "not in effect yet", with what to do', async () => {
    await init(ALL)
    const s = await statuses({ codexTrust: 'trusted' })
    for (const id of ALL) {
      expect(s[id].state, id).toBe('not-yet')
      expect(s[id].line).toMatch(/まだ効いていません.*動いた記録.*直し方: /)
      expect(statusLevel(s[id])).toBe('warn')
    }
  })

  it('after a real operation of each: in effect, with the version and the time', async () => {
    await init(ALL)
    const now = Date.now() + 1000
    for (const a of AGENTS) event(a.logName, now)
    const s = await statuses({ codexTrust: 'trusted' })
    for (const id of ALL) {
      expect(s[id].state, id).toBe('works')
      expect(s[id].line).toContain(`${versions[id]}: 入っています。効いています。最後に動いた時刻 ${shownTime(now)}`)
    }
  })

  it('one agent has run, which shows nothing about the others', async () => {
    await init(ALL)
    event('claude-code', Date.now())
    const s = await statuses({ codexTrust: null })
    expect(ALL.map((id) => s[id].state)).toEqual(['works', 'not-yet', 'not-yet', 'not-yet'])
  })

  it.each([
    ['untrusted', 'まだ信頼されていません'],
    ['modified', 'もう一度信頼が要ります'],
    ['disabled', '切られています'],
    ['not-loaded', 'フォルダがまだ信頼されていないか'],
  ] as const)('Codex says %s: not in effect, whatever the log holds', async (codexTrust, why) => {
    await init(['codex'])
    event('codex', Date.now() + 1000)
    const { codex } = await statuses({ codexTrust })
    expect(codex.state).toBe('skipped')
    expect(codex.line).toContain(why)
    expect(codex.line).toContain('Trust all and continue')
    expect(statusLevel(codex)).toBe('fail')
  })

  it('Codex ran before the hook was changed: that says nothing about the new one', async () => {
    runCodexInit(dir, { ...vendor(), codexVersion: '0.172.0' })
    event('codex', Date.now())
    expect((await statuses({ codexTrust: null })).codex.state).toBe('works')
    await new Promise((r) => setTimeout(r, 5))
    expect(runCodexInit(dir, { ...vendor(), codexVersion: '0.180.0' }).upgraded).toBe(true)
    expect((await statuses({ codexTrust: null })).codex.state).toBe('not-yet')
    // Running init again without a change does not make it new.
    event('codex', Date.now() + 5)
    await new Promise((r) => setTimeout(r, 10))
    runCodexInit(dir, { ...vendor(), codexVersion: '0.180.0' })
    expect((await statuses({ codexTrust: null })).codex.state).toBe('works')
  })

  it('a hook that is gone from the settings, or switched off', async () => {
    await init(ALL)
    fs.rmSync(at(CODEX))
    fs.rmSync(at(CLAUDE))
    const s = await statuses()
    expect(s.codex).toMatchObject({ state: 'skipped' })
    expect(s['claude-code']).toMatchObject({ state: 'skipped' })
    await init(ALL)
    put(COPILOT, '{"disableAllHooks": true}')
    expect((await statuses()).copilot).toMatchObject({ state: 'skipped', line: expect.stringContaining('disableAllHooks') })
  })

  it('is part of the result and of its ok', async () => {
    await init(ALL)
    const doctor = (codexTrust: 'trusted' | 'untrusted') => runDoctor(dir, { ...vendor(), checkVersion: false, claudeCodeVersion: '2.1.358', configDir: root, found: ALL, versions, codexTrust, language: 'en' })
    const good = await doctor('trusted')
    expect(good.agents.map((a) => a.id)).toEqual(ALL)
    expect(good.ok).toBe(true)
    const bad = await doctor('untrusted')
    expect(bad.ok).toBe(false)
    expect(bad.agents[1].line).toMatch(/NOT in effect yet.*To fix: start codex/)
  })

  it('a log that is cut off or not there', () => {
    expect(lastRuns(at('.velar')).size).toBe(0)
    event('codex', 1000)
    fs.appendFileSync(at('.velar', 'events.jsonl'), '{"timestamp":"20')
    expect([...lastRuns(at('.velar'))]).toEqual([['codex', 1000]])
  })
})

describe('velar test', { timeout: 60_000 }, () => {
  it('runs the dangerous calls through the hook of every agent that has its own', async () => {
    await init(['codex', 'copilot', 'grok-build'])
    logs.length = 0
    expect(await testCommand(dir, { offline: true, configDir: root })).toBe(0)
    expect(logs.filter((l) => /^✔ .*: 7\/7 checks passed/.test(l))).toHaveLength(3)
    // The hook was replaced by one that lets everything through.
    const receipt = readInstallReceipt(at('.velar'), CODEX_RECEIPT_FILE_NAME)!
    writeInstallReceipt(at('.velar'), { ...receipt, ...standInCopy('process.exit(0)\n') }, CODEX_RECEIPT_FILE_NAME)
    logs.length = 0
    expect(await testCommand(dir, { offline: true, configDir: root })).toBe(1)
    expect(logs.join('\n')).toContain('✖ Codex CLI: 1/7')
  })
})

describe.skipIf(!posix)('finding the agents', { timeout: 60_000 }, () => {
  const bin = () => path.join(root, 'bin')
  const program = (name: string, prints: string, folder = bin()) => {
    fs.mkdirSync(folder, { recursive: true })
    fs.writeFileSync(path.join(folder, name), `#!/bin/sh\necho '${prints}'\n`, { mode: 0o755 })
  }
  const PRINTS: Record<string, string> = { claude: '2.1.358 (Claude Code)', codex: 'codex-cli 0.180.0', copilot: 'GitHub Copilot CLI 1.0.129.', grok: 'grok 1.0.116 (d45bc0d81417) [stable]' }

  it('on PATH, in ~/.local/bin, and Claude Code by its folder', () => {
    const env = { PATH: bin(), HOME: path.join(root, 'home') }
    expect(findAgents(env)).toEqual([])
    for (const [name, prints] of Object.entries(PRINTS)) program(name, prints)
    expect(findAgents(env)).toEqual(ALL)
    fs.rmSync(bin(), { recursive: true })
    program('grok', PRINTS.grok, path.join(root, 'home', '.local', 'bin'))
    fs.mkdirSync(path.join(root, 'home', '.claude'))
    expect(findAgents(env)).toEqual(['claude-code', 'grok-build'])
  })

  it('never the current folder, nor a file that cannot run', () => {
    fs.writeFileSync(path.join(root, 'codex'), 'x')
    expect(findProgram('codex', { PATH: `:.:${root}`, HOME: root })).toBeNull()
  })

  it('reads each version', async () => {
    vi.stubEnv('PATH', `${bin()}:/usr/bin:/bin`)
    for (const [name, prints] of Object.entries(PRINTS)) program(name, prints)
    expect(await Promise.all(AGENTS.map((a) => readVersion(a)))).toEqual(['2.1.358', '0.180.0', '1.0.129', '1.0.116'])
    program('grok', 'something else')
    expect(await readVersion(agentById('grok-build'))).toBeNull()
    vi.unstubAllEnvs()
  })

  it('the built CLI, with stand-ins for the four on PATH: init, doctor, uninstall, and nothing is left', () => {
    for (const [name, prints] of Object.entries(PRINTS)) program(name, prints)
    const run = (...args: string[]) =>
      spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: 'utf8', timeout: 40_000, env: { PATH: `${bin()}:/usr/bin:/bin`, HOME: path.join(root, 'home'), VELAR_LANG: 'en' } })
    fs.mkdirSync(path.join(root, 'home'))
    put('README.md', 'x')
    const r = run('init')
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(r.stdout.trimEnd()).toMatch(/Trust all and continue"[\s\S]*━$/)
    const doctor = run('doctor')
    // Nothing has run yet, and nobody could say whether Codex trusts the hook: not in effect, and no failure.
    expect(doctor.stdout.split('\n').slice(0, 4).every((l) => /^⚠ .*NOT in effect yet/.test(l)), doctor.stdout).toBe(true)
    expect(doctor.status, doctor.stdout).toBe(0)
    expect(run('uninstall').status).toBe(0)
    expect(files()).toEqual({ 'README.md': 'x' })
  })
})
