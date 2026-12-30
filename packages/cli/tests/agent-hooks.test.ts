import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { agentFile, findAgentHook, runAgentInit, runAgentUninstall, settleAgentHooks, type HookAgent } from '../src/agent-hooks'
import { agentChecks, asAgent, reasonFor } from '../src/agent-selftest'
import { agentInitCommand, agentTestCommand, agentUninstallCommand } from '../src/commands/agent-init'
import { runDoctor } from '../src/doctor'
import { runInit } from '../src/settings-merge'
import { runUninstall } from '../src/uninstall'

/** 0.6.0: the hook for Copilot CLI and Grok Build in projects without Claude Code. */
type Json = Record<string, any>

let dir: string
let vendorBaseDir: string
let fakeCli: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-agent-'))
  vendorBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-agent-vendor-'))
  fakeCli = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-agent-cli-'))
  fs.mkdirSync(path.join(fakeCli, 'dist'))
  fs.writeFileSync(path.join(fakeCli, 'package.json'), JSON.stringify({ name: '@usevelar/cli', version: '0.0.0-test' }))
  fs.writeFileSync(path.join(fakeCli, 'dist', 'index.js'), '// fake cli entry\n')
})
afterEach(() => {
  vi.restoreAllMocks()
  for (const d of [dir, vendorBaseDir, fakeCli]) fs.rmSync(d, { recursive: true, force: true })
})

const options = () => ({ vendorBaseDir, vendorCliRoot: fakeCli })
const read = (agent: HookAgent): Json => JSON.parse(fs.readFileSync(agentFile(dir, agent), 'utf8')) as Json
const write = (agent: HookAgent, value: unknown) => {
  fs.mkdirSync(path.dirname(agentFile(dir, agent)), { recursive: true })
  fs.writeFileSync(agentFile(dir, agent), typeof value === 'string' ? value : JSON.stringify(value))
}
const claudeInit = () => runInit(dir, { ...options(), claudeCodeVersion: '2.1.358' })
const claudeHooks = () => (JSON.parse(fs.readFileSync(path.join(dir, '.claude', 'settings.local.json'), 'utf8')) as Json).hooks as Json
const claudeCommand = () => claudeHooks().PreToolUse[0].hooks[0].command as string
/** Before an operation, after a command, and at the end of a reply. */
const claudeCommands = () => [claudeCommand(), ...['PostToolUse', 'PostToolUseFailure', 'Stop'].map((e) => claudeHooks()[e][0].hooks[0].command as string)]
/** Handlers of any agent file, flat. */
const commands = (agent: HookAgent): string[] =>
  Object.values(read(agent).hooks as Json).flat().flatMap((e: Json) => (e.hooks ?? [e]) as Json[]).map((h) => (h.bash ?? h.command) as string)

describe('installing', () => {
  it('copilot: one entry under preToolUse, for bash and for PowerShell, with a time limit', () => {
    expect(runAgentInit(dir, 'copilot', options())).toMatchObject({ state: 'installed', file: path.join(dir, '.github', 'copilot', 'settings.local.json') })
    const entries = read('copilot').hooks.preToolUse as Json[]
    expect(entries).toHaveLength(1)
    expect(Object.keys(entries[0]).sort()).toEqual(['bash', 'powershell', 'timeoutSec', 'type'])
    expect(entries[0]).toMatchObject({ type: 'command', timeoutSec: 60 })
    expect(entries[0].bash).toContain('hook pre-tool-use || {')
    expect(entries[0].powershell).toMatch(/^& ".*exit 2$/)
  })

  it('grok: failClosed, for every tool', () => {
    runAgentInit(dir, 'grok', options())
    const [group] = read('grok').hooks.PreToolUse as Json[]
    expect(group.matcher).toBeUndefined()
    expect(group.hooks).toHaveLength(1)
    expect(group.hooks[0]).toMatchObject({ type: 'command', timeout: 30, failClosed: true })
  })

  it.each(['copilot', 'grok'] as const)('%s: a second time changes nothing', (agent) => {
    runAgentInit(dir, agent, options())
    const before = fs.readFileSync(agentFile(dir, agent), 'utf8')
    expect(runAgentInit(dir, agent, options()).state).toBe('already')
    expect(fs.readFileSync(agentFile(dir, agent), 'utf8')).toBe(before)
    expect(fs.readdirSync(path.dirname(agentFile(dir, agent)))).toHaveLength(1)
  })

  it('keeps everything else in the file, and a copy of the file', () => {
    const mine = { type: 'command', bash: './mine.sh' }
    write('copilot', { theme: 'dark', hooks: { preToolUse: [mine], sessionStart: [mine] } })
    const r = runAgentInit(dir, 'copilot', options())
    expect(read('copilot')).toMatchObject({ theme: 'dark', hooks: { sessionStart: [mine] } })
    expect(read('copilot').hooks.preToolUse[0]).toEqual(mine)
    expect(JSON.parse(fs.readFileSync(r.backupPath as string, 'utf8'))).toEqual({ theme: 'dark', hooks: { preToolUse: [mine], sessionStart: [mine] } })
  })

  it.each([
    ['copilot', { hooks: { preToolUse: [{ type: 'command', bash: '"/old/node" "/h/.velar/vendor/0.5.9/node_modules/@usevelar/cli/dist/index.js" hook pre-tool-use' }] } }],
    ['grok', { hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: '"/old/node" "/h/.velar/vendor/0.5.9/node_modules/@usevelar/cli/dist/index.js" hook pre-tool-use' }] }] } }],
  ] as const)('%s: an older one is replaced, not doubled', (agent, old) => {
    write(agent, old)
    expect(runAgentInit(dir, agent, options()).state).toBe('upgraded')
    expect(commands(agent)).toHaveLength(agent === 'grok' ? 4 : 3)
    expect(commands(agent).join()).not.toContain('0.5.9')
  })

  it.each(['{ not json', '[]', { hooks: [] }, { hooks: { preToolUse: {} } }])('leaves a file alone that it cannot read: %j', (text) => {
    write('copilot', text)
    const before = fs.readFileSync(agentFile(dir, 'copilot'), 'utf8')
    expect(() => runAgentInit(dir, 'copilot', options())).toThrow()
    expect(fs.readFileSync(agentFile(dir, 'copilot'), 'utf8')).toBe(before)
  })
})

describe('one call for each operation', () => {
  it.skipIf(process.platform === 'win32')('grok: the command is the one in the settings of Claude Code, which Grok Build then runs once', () => {
    claudeInit()
    runAgentInit(dir, 'grok', options())
    expect(commands('grok')).toEqual(claudeCommands())
  })

  it('copilot: `velar init` takes its entry out, because Copilot CLI would run both', () => {
    runAgentInit(dir, 'copilot', options())
    claudeInit()
    expect(settleAgentHooks(dir, options()).join()).toContain('Copilot CLI')
    expect(findAgentHook(dir, 'copilot')).toBeNull()
    expect(fs.existsSync(path.join(dir, '.github'))).toBe(false)
  })

  it('grok: `velar init` gives it the same version', () => {
    runAgentInit(dir, 'grok', options())
    fs.writeFileSync(path.join(fakeCli, 'package.json'), JSON.stringify({ name: '@usevelar/cli', version: '0.0.1-test' }))
    claudeInit()
    settleAgentHooks(dir, options())
    expect(commands('grok')[0]).toContain('0.0.1-test')
  })

  it('nothing to settle without them', () => {
    claudeInit()
    expect(settleAgentHooks(dir, options())).toEqual([])
  })

  it.each(['copilot', 'grok'] as const)('%s: an old hook of Claude Code is brought up to date first', async (agent) => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    claudeInit()
    const file = path.join(dir, '.claude', 'settings.local.json')
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replaceAll('0.0.0-test', '0.0.0-old'))
    await agentInitCommand(dir, agent, [], { ...options(), configDir: vendorBaseDir })
    expect(claudeCommand()).toContain('0.0.0-test')
    if (agent === 'copilot') expect(findAgentHook(dir, 'copilot')).toBeNull()
    else if (process.platform !== 'win32') expect(commands('grok')).toEqual(claudeCommands())
  })
})

/** Runs an init command and gives back what it printed. */
async function initLines(agent: HookAgent): Promise<string> {
  const lines: string[] = []
  for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation((l: string) => void lines.push(l))
  await agentInitCommand(dir, agent, [], { ...options(), configDir: vendorBaseDir })
  return lines.join('\n')
}

describe('found in the review of 0.6.0', () => {
  it('setting up Copilot CLI beside Claude Code also brings the hook of Grok Build to the same version', async () => {
    claudeInit()
    runAgentInit(dir, 'grok', options())
    fs.writeFileSync(path.join(fakeCli, 'package.json'), JSON.stringify({ name: '@usevelar/cli', version: '0.0.1-test' }))
    await initLines('copilot')
    expect(claudeCommand()).toContain('0.0.1-test')
    expect(commands('grok')[0]).toContain('0.0.1-test')
  })

  it('the time limit that is printed is the one of the hook that runs', async () => {
    expect(await initLines('copilot')).toContain('after 60 seconds')
    claudeInit()
    const beside = await initLines('copilot')
    expect(beside).toContain('after 30 seconds')
    expect(beside).not.toContain('60 seconds')
  })

  it('onFailure stays in the hook of Claude Code when its version cannot be read', () => {
    const handler = () => (JSON.parse(fs.readFileSync(path.join(dir, '.claude', 'settings.local.json'), 'utf8')) as Json).hooks.PreToolUse[0].hooks[0] as Json
    claudeInit()
    expect(handler().onFailure).toBe('block')
    expect(runInit(dir, { ...options(), claudeCodeVersion: null }).hookFields.onFailure).toBe(true)
    expect(handler().onFailure).toBe('block')
    // A version that is known to be too old: the key goes, as before.
    runInit(dir, { ...options(), claudeCodeVersion: '2.1.200' })
    expect(handler().onFailure).toBeUndefined()
  })

  it.each(['copilot', 'grok'] as const)('%s: `velar uninstall` goes on when the file is not plain JSON, and says so', (agent) => {
    claudeInit()
    const text = '{\n  // mine\n  "theme": "dark"\n}\n'
    write(agent, text)
    const r = runUninstall(dir)
    expect(r).toMatchObject({ removedFromLocalSettings: true, removedVelarDir: true, agentFiles: [], unreadableAgentFiles: [path.relative(dir, agentFile(dir, agent)).replaceAll('\\', '/')] })
    expect(fs.readFileSync(agentFile(dir, agent), 'utf8')).toBe(text)
  })

  it.each(['copilot', 'grok'] as const)('%s: a command that is not the installed one is not reported as running', (agent) => {
    runAgentInit(dir, agent, options())
    const now = (JSON.parse(fs.readFileSync(path.join(dir, '.velar', `${agent}-install-receipt.json`), 'utf8')) as Json).vendorEntryPath as string
    const other = now.replaceAll('0.0.0-test', '0.0.0-old')
    fs.mkdirSync(path.dirname(other), { recursive: true })
    fs.writeFileSync(other, '// an old one\n')
    fs.writeFileSync(agentFile(dir, agent), fs.readFileSync(agentFile(dir, agent), 'utf8').replaceAll(JSON.stringify(now).slice(1, -1), JSON.stringify(other).slice(1, -1)))
    expect(findAgentHook(dir, agent)?.command).toContain('0.0.0-old')
    const checks = agentChecks(dir, () => ({ ok: true, exitCode: 0, elapsedMs: 1, stdout: '', stderr: '' }))
    expect(checks.find((c) => c.id === `${agent}-hook-executes`)).toMatchObject({ level: 'fail' })
    for (const m of ['log', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {})
    expect(agentTestCommand(dir, agent)).toBe(1)
  })

  it('copilot: disableAllHooks in the settings of the project is reported', async () => {
    write('copilot', { disableAllHooks: true })
    expect(await initLines('copilot')).toContain('disableAllHooks')
    expect(read('copilot').disableAllHooks).toBe(true)
    expect(agentChecks(dir, () => ({ ok: true, exitCode: 0, elapsedMs: 1, stdout: '', stderr: '' })).find((c) => c.id === 'copilot-hooks-off')).toMatchObject({ level: 'fail' })
    expect(agentTestCommand(dir, 'copilot')).toBe(1)
  })

  it.each(['copilot', 'grok'] as const)('%s: doctor tells a project with only this hook about a newer version', async (agent) => {
    runAgentInit(dir, agent, options())
    const receipt = path.join(dir, '.velar', `${agent}-install-receipt.json`)
    fs.writeFileSync(receipt, JSON.stringify({ ...(JSON.parse(fs.readFileSync(receipt, 'utf8')) as Json), cliVersion: '0.6.0' }))
    const { checks } = await runDoctor(dir, {
      selfTest: () => ({ ok: true, exitCode: 0, elapsedMs: 1, stdout: '', stderr: '' }),
      configDir: vendorBaseDir,
      checkVersion: true,
      versionFetchImpl: (async () => new Response(JSON.stringify({ version: '9.9.9' }), { status: 200 })) as unknown as typeof fetch,
    })
    const line = checks.find((c) => c.id === 'version-currency')
    expect(line?.message).toContain('9.9.9')
    expect(line?.message).toContain(`init --target ${agent}`)
  })
})

describe('taking it out', () => {
  it.each(['copilot', 'grok'] as const)('%s: file, empty folders and receipt go', (agent) => {
    runAgentInit(dir, agent, options())
    expect(runAgentUninstall(dir, agent)).toMatchObject({ removed: true, deletedFile: true })
    expect(fs.readdirSync(dir)).toEqual(['.velar'])
    expect(fs.readdirSync(path.join(dir, '.velar'))).toEqual([])
    expect(runAgentUninstall(dir, agent)).toMatchObject({ removed: false })
  })

  it('leaves what is not ours', () => {
    fs.mkdirSync(path.join(dir, '.github', 'workflows'), { recursive: true })
    const mine = { type: 'command', bash: './mine.sh' }
    write('copilot', { hooks: { preToolUse: [mine] }, theme: 'dark' })
    runAgentInit(dir, 'copilot', options())
    runAgentUninstall(dir, 'copilot')
    expect(read('copilot')).toEqual({ hooks: { preToolUse: [mine] }, theme: 'dark' })
    expect(fs.existsSync(path.join(dir, '.github', 'workflows'))).toBe(true)
  })

  it('`velar uninstall` takes both out', () => {
    runAgentInit(dir, 'copilot', options())
    runAgentInit(dir, 'grok', options())
    expect(runUninstall(dir)).toMatchObject({ nothingToDo: false, agentFiles: ['.github/copilot/settings.local.json', '.grok/hooks/velar.json'] })
    expect(fs.readdirSync(dir)).toEqual([])
  })

  it('says so when Claude Code\'s hook stays and is still run', () => {
    const lines: string[] = []
    vi.spyOn(console, 'log').mockImplementation((l: string) => void lines.push(l))
    claudeInit()
    runAgentInit(dir, 'grok', options())
    expect(agentUninstallCommand(dir, 'grok')).toBe(0)
    expect(lines.join('\n')).toContain('Grok Build still runs')
  })
})

describe('doctor', () => {
  it('nothing for a project without them', () => expect(agentChecks(dir)).toEqual([]))

  it('says when the hook is gone, although it was installed', () => {
    runAgentInit(dir, 'grok', options())
    fs.rmSync(agentFile(dir, 'grok'))
    expect(agentChecks(dir)).toMatchObject([{ id: 'grok-hook-registered', level: 'fail' }])
  })

  it('says when Copilot CLI would run two hooks', () => {
    runAgentInit(dir, 'copilot', options())
    claudeInit()
    expect(agentChecks(dir).map((c) => c.id)).toContain('copilot-hook-twice')
  })

  it('does not ask for Claude Code in a project that has only these', async () => {
    runAgentInit(dir, 'copilot', options())
    const { checks } = await runDoctor(dir, { selfTest: () => ({ ok: true, exitCode: 0, elapsedMs: 1, stdout: '', stderr: '' }), configDir: vendorBaseDir })
    expect(checks.filter((c) => c.level === 'fail')).toEqual([])
    expect(checks.map((c) => c.id)).toEqual(expect.arrayContaining(['claude-code', 'copilot-hook-registered', 'copilot-hook-executes']))
  })
})

const dist = path.resolve(__dirname, '../dist/index.js')
describe.skipIf(!fs.existsSync(dist))('with the built CLI', () => {
  const real = () => ({ vendorBaseDir, configDir: vendorBaseDir })
  const quiet = () => {
    const lines: string[] = []
    for (const m of ['log', 'error'] as const) vi.spyOn(console, m).mockImplementation((l: string) => void lines.push(l))
    return lines
  }

  it.each(['copilot', 'grok'] as const)('%s: init proves that it stops, and with what reason', async (agent) => {
    const lines = quiet()
    expect(await agentInitCommand(dir, agent, [], real())).toBe(0)
    expect(lines.join('\n')).toMatch(/velar test: 7\/7 checks passed/)
    expect(agentTestCommand(dir, agent)).toBe(0)
  }, 30_000)

  it.skipIf(process.platform === 'win32').each(['copilot', 'grok'] as const)('%s: a hook that cannot start is a refusal too', async (agent) => {
    quiet()
    await agentInitCommand(dir, agent, [], real())
    const command = commands(agent)[0]
    const input = asAgent(agent, JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ls' } }))
    const run = (c: string) => spawnSync('/bin/sh', ['-c', c], { input, cwd: dir, encoding: 'utf8' })
    expect(run(command)).toMatchObject({ status: 0, stdout: '' })
    const broken = run(command.replaceAll(process.execPath, '/nowhere/node'))
    expect(broken.status).toBe(2)
    expect(broken.stderr).toContain('could not start')
    if (agent === 'copilot') expect(reasonFor(agent, broken.stdout)).toContain('could not start')
  }, 30_000)

  it('copilot: beside Claude Code nothing is added, and the test runs through its hook', async () => {
    const lines = quiet()
    runInit(dir, { vendorBaseDir })
    expect(await agentInitCommand(dir, 'copilot', [], real())).toBe(0)
    expect(findAgentHook(dir, 'copilot')).toBeNull()
    expect(lines.join('\n')).toMatch(/7\/7 checks passed/)
  }, 30_000)
})
