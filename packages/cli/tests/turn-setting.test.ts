/** `velar init --summary on|off` (0.8.0): the hook for the end of a reply in the files of the four agents, what doctor says of it, and that uninstall takes all of it. */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { evaluate } from '@usevelar/rules'
import { agentFile, runAgentInit } from '../src/agent-hooks'
import { classifyPayload } from '../src/classify'
import { isVelarCodexTurnEndHookHandler, runCodexInit } from '../src/codex-hooks-merge'
import { codexLeftToDo } from '../src/codex-next-step'
import { runDoctor } from '../src/doctor'
import { buildQuietHookCommand } from '../src/hook-launch'
import { readInstallReceipt, CODEX_RECEIPT_FILE_NAME } from '../src/install-receipt'
import { isVelarTurnEndCommand, runInit } from '../src/settings-merge'
import { setUpSummary, summaryIsOn } from '../src/turn-setting'
import { runUninstall } from '../src/uninstall'

type Json = Record<string, any>
let dir: string
let vendorBaseDir: string
let fakeCli: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-summary-'))
  vendorBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-summary-vendor-'))
  fakeCli = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-summary-cli-'))
  fs.mkdirSync(path.join(fakeCli, 'dist'))
  fs.writeFileSync(path.join(fakeCli, 'package.json'), JSON.stringify({ name: '@usevelar/cli', version: '0.0.0-test' }))
  fs.writeFileSync(path.join(fakeCli, 'dist', 'index.js'), '// fake cli entry\n')
})
afterEach(() => {
  vi.restoreAllMocks()
  for (const d of [dir, vendorBaseDir, fakeCli]) fs.rmSync(d, { recursive: true, force: true })
})

const options = () => ({ vendorBaseDir, vendorCliRoot: fakeCli })
const CLAUDE = path.join('.claude', 'settings.local.json')
const CODEX = path.join('.codex', 'hooks.json')
const read = (file: string): Json => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as Json
const claude = () => runInit(dir, { ...options(), claudeCodeVersion: '2.1.358' })
const codex = () => runCodexInit(dir, { ...options(), codexVersion: '0.180.0' })
/** A person at a terminal, whoever runs the tests. */
const set = (value: string, env: NodeJS.ProcessEnv = {}) => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  return setUpSummary(['--summary', value], dir, 'ja', env)
}

describe('the hook in the files of the agents', () => {
  it('Claude Code: one group under Stop, that waits 5 seconds and ends with 0 whatever happens', () => {
    claude()
    expect(read(CLAUDE).hooks.Stop).toEqual([{ hooks: [{ type: 'command', command: expect.stringMatching(/^"[^"]+" "[^"]+" hook turn-end 2>\/dev\/null \|\| exit 0$/), timeout: 5 }] }])
    expect(claude().alreadyInstalled).toBe(true)
  })

  it('Codex, Copilot CLI and Grok Build: the same under their names', () => {
    codex()
    runAgentInit(dir, 'copilot', options())
    runAgentInit(dir, 'grok', options())
    expect(read(CODEX).hooks.Stop).toEqual([{ hooks: [{ type: 'command', command: expect.stringMatching(/^"[^"]+" "[^"]+" hook codex-turn-end 2>\/dev\/null \|\| exit 0$/), commandWindows: expect.stringMatching(/^& "[^"]+" "[^"]+" hook codex-turn-end 2>\$null; exit 0$/), timeout: 5 }] }])
    const copilot = JSON.parse(fs.readFileSync(agentFile(dir, 'copilot'), 'utf8')).hooks.agentStop
    expect(copilot).toEqual([{ type: 'command', bash: expect.stringMatching(/^"[^"]+" "[^"]+" hook turn-end 2>\/dev\/null \|\| exit 0$/), powershell: expect.stringMatching(/^& .* hook turn-end 2>\$null; exit 0$/), timeoutSec: 5 }])
    expect(JSON.parse(fs.readFileSync(agentFile(dir, 'grok'), 'utf8')).hooks.Stop[0].hooks[0]).toMatchObject({ timeout: 5 })
  })

  it('is recognised in every form it is written in, and one of another tool is not', () => {
    const entry = '/h/.velar/vendor/0.8.0/node_modules/@usevelar/cli/dist/index.js'
    for (const form of ['bash', 'powershell'] as const) {
      expect(isVelarTurnEndCommand(buildQuietHookCommand('/n/node', entry, 'turn-end', form))).toBe(true)
      const own = buildQuietHookCommand('/n/node', entry, 'codex-turn-end', form)
      expect([isVelarCodexTurnEndHookHandler({ command: own }), isVelarCodexTurnEndHookHandler({ commandWindows: own })]).toEqual([true, true])
    }
    // On Windows Grok Build gets the bare line (agent-hooks.ts).
    expect(isVelarTurnEndCommand(`"/n/node" "${entry}" hook turn-end`)).toBe(true)
    for (const other of ['mytool hook turn-end', `"/n/node" "${entry}" hook turn-end && rm x`, `"/n/node" "${entry}" hook codex-turn-end`]) expect(isVelarTurnEndCommand(other)).toBe(false)
  })

  it.skipIf(process.platform === 'win32')('a Velar or a node that is gone is not noticed at the end of a reply', () => {
    for (const node of [process.execPath, '/no/such/node']) {
      const r = spawnSync('sh', ['-c', buildQuietHookCommand(node, '/no/such/index.js', 'turn-end', 'bash')], { encoding: 'utf8' })
      expect([r.status, r.stdout, r.stderr], node).toEqual([0, '', ''])
    }
  })
})

describe('--summary off', () => {
  it('takes the hook out of all files, leaves the others and those of other tools, and is kept by the next init', () => {
    const mine = { hooks: [{ type: 'command', command: './mine.sh' }] }
    fs.mkdirSync(path.join(dir, '.claude'))
    fs.writeFileSync(path.join(dir, CLAUDE), JSON.stringify({ hooks: { Stop: [mine] } }))
    const all = () => {
      claude()
      codex()
      runAgentInit(dir, 'grok', options())
    }
    all()
    expect(read(CLAUDE).hooks.Stop).toHaveLength(2)
    expect(set('off')).toBe(true)
    for (let k = 0; k < 2; k++) {
      all()
      expect(read(CLAUDE).hooks.Stop).toEqual([mine])
      expect(read(CLAUDE).hooks.PreToolUse).toHaveLength(1)
      expect(read(CODEX).hooks).not.toHaveProperty('Stop')
      expect(JSON.parse(fs.readFileSync(agentFile(dir, 'grok'), 'utf8')).hooks).not.toHaveProperty('Stop')
    }
    expect(set('on')).toBe(true)
    all()
    expect(read(CLAUDE).hooks.Stop).toHaveLength(2)
    expect(read(CODEX).hooks.Stop).toHaveLength(1)
    expect(fs.existsSync(path.join(dir, '.velar', 'settings.json'))).toBe(false)
  })

  it('another value, and an AI agent that wants it off, change nothing', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    for (const [value, env] of [['maybe', {}], ['', {}], ['off', { CLAUDECODE: '1' }], ['off', { AI_AGENT: 'x' }]] as const) expect(set(value, env)).toBe(false)
    expect(error).toHaveBeenCalledTimes(4)
    expect(fs.readdirSync(dir)).toEqual([])
    expect(summaryIsOn(dir)).toBe(true)
    // To have it on takes nothing away from the person.
    expect(set('on', { CLAUDECODE: '1' })).toBe(true)
  })

  it('an agent that writes the setting itself is stopped by the rules', () => {
    const calls = [
      { tool_name: 'Write', tool_input: { file_path: path.join(dir, '.velar', 'settings.json'), content: '{}' } },
      { tool_name: 'Bash', tool_input: { command: 'echo {} > .velar/settings.json' } },
    ]
    for (const c of calls) expect(evaluate(classifyPayload({ ...c, cwd: dir }).operation)).toMatchObject({ riskLevel: 'critical', ruleId: 'velar-self-protection' })
  })

  it('says how it is, in both languages, and how to change it', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    for (const language of ['ja', 'en'] as const) {
      setUpSummary(['--summary=on'], dir, language, {})
      setUpSummary(['--summary=off'], dir, language, {})
    }
    const said = log.mock.calls.map((c) => String(c[0]))
    expect(said.map((s) => /--summary (on|off)/.exec(s)?.[1])).toEqual(['off', 'on', 'off', 'on'])
    expect(said[0]).toMatch(/[ぁ-ん]/)
    expect(said[2]).toMatch(/^✔ [\x20-\x7e]+$/)
  })
})

describe('uninstall', () => {
  it('takes the hook and the setting, and gives the file back as it was', () => {
    const before = '{\n\t"hooks": { "Stop": [ { "hooks": [ { "type": "command", "command": "./mine.sh" } ] } ] }\n}\n'
    fs.mkdirSync(path.join(dir, '.claude'))
    fs.writeFileSync(path.join(dir, CLAUDE), before)
    claude()
    codex()
    runAgentInit(dir, 'grok', options())
    set('off')
    set('on')
    set('off')
    runUninstall(dir)
    expect(fs.readFileSync(path.join(dir, CLAUDE), 'utf8')).toBe(before)
    expect(fs.readdirSync(dir)).toEqual(['.claude'])
    expect(fs.readdirSync(path.join(dir, '.claude'))).toEqual(['settings.local.json'])
  })

  it('leaves nothing where nothing was', () => {
    claude()
    codex()
    runAgentInit(dir, 'copilot', options())
    runAgentInit(dir, 'grok', options())
    runUninstall(dir)
    expect(fs.readdirSync(dir)).toEqual([])
  })
})

describe('Codex asks for the trust of each hook', () => {
  it('a change of this one leaves the hook before an operation in effect', async () => {
    expect(codex()).toMatchObject({ gateUnchanged: false })
    const since = readInstallReceipt(path.join(dir, '.velar'), CODEX_RECEIPT_FILE_NAME)?.hookSince
    expect(since).toBeTruthy()
    set('off')
    expect(codex()).toMatchObject({ alreadyInstalled: false, upgraded: true, gateUnchanged: true })
    set('on')
    const again = codex()
    expect(again).toMatchObject({ alreadyInstalled: false, gateUnchanged: true })
    expect(readInstallReceipt(path.join(dir, '.velar'), CODEX_RECEIPT_FILE_NAME)?.hookSince).toBe(since)
    expect(read(CODEX).hooks.Stop.flatMap((g: Json) => g.hooks).filter(isVelarCodexTurnEndHookHandler)).toHaveLength(1)
    // A hook that has just been written is not trusted; that needs no question.
    expect(await codexLeftToDo(dir, { ...again, gateUnchanged: false }, 'ja')).toContain('まだ Codex には効いていません')
  })
})

describe('velar doctor', () => {
  const check = async (language: 'ja' | 'en', codexTrust: 'trusted' | 'untrusted' | null = 'trusted') => {
    const r = await runDoctor(dir, { checkVersion: false, claudeCodeVersion: '2.1.358', codexVersion: '0.180.0', codexTrust, found: [], language, configDir: vendorBaseDir, vendorBaseDir, selfTest: () => ({ ok: true, exitCode: 0, elapsedMs: 1, stdout: '' }) as never })
    return r.checks.filter((c) => c.id === 'reply-summary')
  }

  it('on, off, missing, and not trusted by Codex', async () => {
    expect(await check('en')).toEqual([])
    claude()
    codex()
    expect(await check('en')).toEqual([{ id: 'reply-summary', level: 'pass', message: expect.stringMatching(/reply: on .*--summary off/) }])
    expect(await check('ja')).toEqual([{ id: 'reply-summary', level: 'pass', message: expect.stringMatching(/入っています.*--summary off/) }])
    expect(await check('en', 'untrusted')).toEqual([{ id: 'reply-summary', level: 'warn', message: expect.stringContaining('/hooks') }])
    expect(await check('en', null)).toEqual([{ id: 'reply-summary', level: 'warn', message: expect.stringContaining('could not be asked') }])

    const settings = read(CLAUDE)
    delete settings.hooks.Stop
    fs.writeFileSync(path.join(dir, CLAUDE), JSON.stringify(settings))
    expect(await check('en')).toEqual([{ id: 'reply-summary', level: 'warn', message: expect.stringMatching(/\.claude\/settings\.local\.json has no hook.*velar init/) }])

    set('off')
    expect(await check('ja')).toEqual([{ id: 'reply-summary', level: 'pass', message: expect.stringMatching(/切ってあります.*--summary on/) }])
  })

  it('only Copilot CLI', async () => {
    runAgentInit(dir, 'copilot', options())
    expect(await check('en')).toMatchObject([{ level: 'pass' }])
  })
})
