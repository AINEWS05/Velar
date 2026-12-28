import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { agentFile, runAgentInit, runAgentUninstall } from '../src/agent-hooks'
import { removeVelarCodexHooks, runCodexInit } from '../src/codex-hooks-merge'
import { hookPostToolUseCommand } from '../src/commands/hook-post-tool-use'
import { hideInResult, type OutputHost } from '../src/output-hiding'

/**
 * 0.7.0: keys and passwords in the output of a command, in the form of each
 * agent. The shapes are the ones measured on 2026-12-27 with Claude Code
 * 2.1.358, Codex 0.179.0, Copilot CLI 1.0.129 and Grok Build 1.0.116
 * (docs/adapters/output.md). Every value is made here, at run time.
 */
type Json = Record<string, any>

const CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'
const random = (n: number) => Array.from(crypto.randomBytes(n), (b) => CHARS[b % CHARS.length]).join('')
let token = ''
let printed = ''
let dir = ''
let extra: string[] = []
beforeEach(() => {
  token = 'ghp_' + random(36)
  printed = `region: tokyo\nGITHUB_TOKEN=${token}\nworkers: 4\n`
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-hide-'))
  extra = []
})
afterEach(() => {
  for (const d of [dir, ...extra]) fs.rmSync(d, { recursive: true, force: true })
})

const PAYLOADS: Record<OutputHost, () => Json> = {
  'claude-code': () => ({ hook_event_name: 'PostToolUse', session_id: 's', transcript_path: '/t', tool_name: 'Bash', tool_input: { command: 'cat a' }, tool_response: { stdout: printed, stderr: '', interrupted: false, isImage: false } }),
  'codex': () => ({ hook_event_name: 'PostToolUse', session_id: 's', tool_name: 'Bash', tool_input: { command: 'cat a' }, tool_response: printed }),
  'copilot-cli': () => ({ sessionId: 's', timestamp: 1, toolName: 'bash', toolArgs: { command: 'cat a' }, toolResult: { resultType: 'success', textResultForLlm: printed } }),
  'grok-build': () => ({ hookEventName: 'post_tool_use', hook_event_name: 'PostToolUse', toolName: 'run_terminal_command', toolResult: { type: 'Bash', exit_code: 0, output_for_prompt: printed }, tool_response: { type: 'Bash', exit_code: 0, output_for_prompt: printed } }),
}
const HOSTS = Object.keys(PAYLOADS) as OutputHost[]

async function run(payload: Json | string, host?: OutputHost): Promise<{ code: number; out: string }> {
  let out = ''
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload)
  const code = await hookPostToolUseCommand({ input: Readable.from([text]), cwd: dir, config: null, host, write: (s) => void (out += s) })
  return { code, out }
}

it('a variable that an agent was started with does not switch the hiding off', async () => {
  process.env.VELAR_HOOK_SELF_TEST = '1'
  try {
    for (const host of HOSTS) {
      const { out } = await run(PAYLOADS[host](), host)
      expect(out, host).toContain('[hidden by Velar: github-token]')
      expect(out, host).not.toContain(token)
    }
  } finally {
    delete process.env.VELAR_HOOK_SELF_TEST
  }
})

const hiddenLog = () => path.join(dir, '.velar', 'hidden.jsonl')

describe('the answer in the form of each agent', () => {
  const hidden = () => printed.replace(token, '[hidden by Velar: github-token]')

  it('Claude Code: the same shape, with only the text changed', () => {
    const { answer } = hideInResult(PAYLOADS['claude-code'](), 'claude-code')
    const { hookSpecificOutput: o } = JSON.parse(answer as string)
    expect(o.hookEventName).toBe('PostToolUse')
    expect(o.updatedToolOutput).toEqual({ stdout: hidden(), stderr: '', interrupted: false, isImage: false })
    expect(o.additionalContext).toContain('do not write these notes into a file')
  })

  it('Codex: a "block" whose reason is the output', () => {
    const o = JSON.parse(hideInResult(PAYLOADS['codex'](), 'codex').answer as string)
    expect(o.decision).toBe('block')
    expect(o.reason).toContain('The command has run.')
    expect(o.reason.endsWith(hidden())).toBe(true)
  })

  it('Copilot CLI: modifiedResult, from both ways it writes the input', () => {
    const own = JSON.parse(hideInResult(PAYLOADS['copilot-cli'](), 'copilot-cli').answer as string)
    expect(own.modifiedResult).toEqual({ resultType: 'success', textResultForLlm: hidden() })
    const other = { hook_event_name: 'PostToolUse', timestamp: 'x', tool_name: 'Bash', tool_result: { result_type: 'success', text_result_for_llm: printed } }
    expect(JSON.parse(hideInResult(other, 'copilot-cli').answer as string).modifiedResult).toEqual(own.modifiedResult)
    // A command that failed must not look like one that worked.
    const failed = { ...PAYLOADS['copilot-cli'](), toolResult: { resultType: 'failure', textResultForLlm: printed } }
    expect(JSON.parse(hideInResult(failed, 'copilot-cli').answer as string).modifiedResult).toEqual({ resultType: 'failure', textResultForLlm: hidden() })
  })

  it('Grok Build: its own shape, sent back', () => {
    const { hookSpecificOutput: o } = JSON.parse(hideInResult(PAYLOADS['grok-build'](), 'grok-build').answer as string)
    expect(o.updatedToolOutput).toEqual({ type: 'Bash', exit_code: 0, output_for_prompt: hidden() })
  })

  it.each(HOSTS)('%s: the value is nowhere in the answer, and without one there is no answer', (host) => {
    expect(hideInResult(PAYLOADS[host](), host).answer).not.toContain(token)
    printed = 'region: tokyo\nworkers: 4\n'
    expect(hideInResult(PAYLOADS[host](), host)).toEqual({ answer: null, counts: {} })
  })

  it('a failed command: only Grok Build takes another text', () => {
    const failed = { hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', error: `Exit code 3\n${printed}` }
    for (const host of ['claude-code', 'codex', 'copilot-cli'] as const) expect(hideInResult(failed, host)).toEqual({ answer: null, counts: { 'github-token': 1 } })
    const o = JSON.parse(hideInResult(failed, 'grok-build').answer as string).hookSpecificOutput
    expect(o).toEqual({ hookEventName: 'PostToolUseFailure', updatedToolOutput: `Exit code 3\n${hidden()}` })
  })
})

describe('the hook', () => {
  it.each(HOSTS)('%s: answers, exits 0 and records the kind, not the value', async (host) => {
    const { code, out } = await run(PAYLOADS[host](), host === 'codex' ? host : undefined)
    expect(code).toBe(0)
    expect(out.endsWith('\n')).toBe(true)
    expect(() => JSON.parse(out)).not.toThrow()
    expect(out).not.toContain(token)
    const raw = fs.readFileSync(hiddenLog(), 'utf8')
    const line = JSON.parse(raw)
    expect(Object.keys(line).sort()).toEqual(['agentName', 'chain', 'kinds', 'passedOn', 'timestamp'])
    expect(line).toMatchObject({ agentName: host, kinds: { 'github-token': 1 }, passedOn: false })
    // No four characters of the value either.
    for (let k = 4; k + 4 <= token.length; k += 4) expect(raw.replace(/"mac":"\w+"/, '')).not.toContain(token.slice(k, k + 4))
  })

  it('says in the record when the original was passed on', async () => {
    const { out } = await run({ hook_event_name: 'PostToolUseFailure', session_id: 's', transcript_path: '/t', tool_name: 'Bash', tool_input: { command: 'cat a' }, error: printed })
    expect(out).toBe('')
    expect(JSON.parse(fs.readFileSync(hiddenLog(), 'utf8')).passedOn).toBe(true)
  })

  it('writes nothing for ordinary output and for input it cannot read', async () => {
    printed = 'ok 12 tests\nsha256 ' + crypto.randomBytes(32).toString('hex') + '\n'
    for (const p of [...HOSTS.map((h) => PAYLOADS[h]()), '', '{oops', 'null', '[1]']) expect(await run(p)).toEqual({ code: 0, out: '' })
    expect(fs.existsSync(path.join(dir, '.velar'))).toBe(false)
  })

  it('a long output comes back whole', async () => {
    printed = printed + 'line of a long log, nothing special here\n'.repeat(40_000)
    const { out } = await run(PAYLOADS['claude-code']())
    const { stdout } = JSON.parse(out).hookSpecificOutput.updatedToolOutput
    expect(stdout).toHaveLength(printed.length - token.length + '[hidden by Velar: github-token]'.length)
  })
})

describe('installing the hook after a command', () => {
  let options: { vendorBaseDir: string; vendorCliRoot: string }
  beforeEach(() => {
    const vendorBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-hide-vendor-'))
    const vendorCliRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-hide-cli-'))
    fs.mkdirSync(path.join(vendorCliRoot, 'dist'))
    fs.writeFileSync(path.join(vendorCliRoot, 'package.json'), JSON.stringify({ name: '@usevelar/cli', version: '0.0.0-test' }))
    fs.writeFileSync(path.join(vendorCliRoot, 'dist', 'index.js'), '// fake cli entry\n')
    options = { vendorBaseDir, vendorCliRoot }
    extra = [vendorBaseDir, vendorCliRoot]
  })
  const read = (file: string): Json => JSON.parse(fs.readFileSync(file, 'utf8')) as Json

  it('Copilot CLI: its shells, and nothing that blocks', () => {
    runAgentInit(dir, 'copilot', options)
    const [entry, ...others] = read(agentFile(dir, 'copilot')).hooks.postToolUse as Json[]
    expect(others).toEqual([])
    expect(Object.keys(entry).sort()).toEqual(['bash', 'matcher', 'powershell', 'timeoutSec', 'type'])
    expect(entry.bash).toMatch(/ hook post-tool-use$/)
    expect(entry.powershell).toMatch(/^& ".* hook post-tool-use$/)
    const matcher = new RegExp(`^(?:${entry.matcher as string})$`)
    for (const tool of ['bash', 'powershell', 'read_bash', 'write_bash', 'read_powershell']) expect(matcher.test(tool)).toBe(true)
    for (const tool of ['view', 'edit', 'stop_bash', 'bash2']) expect(matcher.test(tool)).toBe(false)
  })

  it('Grok Build: without failClosed', () => {
    runAgentInit(dir, 'grok', options)
    const { hooks } = read(agentFile(dir, 'grok'))
    // It has an event of its own for a command that failed.
    expect(hooks.PostToolUseFailure).toEqual(hooks.PostToolUse)
    const [group, ...others] = hooks.PostToolUse as Json[]
    expect(others).toEqual([])
    expect(group).toMatchObject({ matcher: 'Bash', hooks: [{ type: 'command', timeout: 30 }] })
    expect(group.hooks[0].failClosed).toBeUndefined()
    expect(group.hooks[0].command).toMatch(/hook post-tool-use$/)
  })

  it.each([
    ['copilot', 'postToolUse', { type: 'command', bash: './mine.sh' }],
    ['copilot', 'postToolUse', { type: 'command', bash: 'acme-audit hook post-tool-use' }],
    ['grok', 'PostToolUse', { matcher: 'Write', hooks: [{ type: 'command', command: './mine.sh' }] }],
    ['grok', 'PostToolUseFailure', { matcher: 'Bash', hooks: [{ type: 'command', command: 'acme-audit hook post-tool-use' }] }],
  ] as const)("%s: another tool's hook stays, also when Velar is taken out", (agent, event, mine) => {
    fs.mkdirSync(path.dirname(agentFile(dir, agent)), { recursive: true })
    fs.writeFileSync(agentFile(dir, agent), JSON.stringify({ hooks: { [event]: [mine] } }))
    runAgentInit(dir, agent, options)
    expect(read(agentFile(dir, agent)).hooks[event]).toHaveLength(2)
    expect(read(agentFile(dir, agent)).hooks[event][0]).toEqual(mine)
    expect(runAgentUninstall(dir, agent).removed).toBe(true)
    expect(read(agentFile(dir, agent))).toEqual({ hooks: { [event]: [mine] } })
  })

  it('Codex: added to an install of 0.6.0, once, and taken out again', () => {
    const first = runCodexInit(dir, { ...options, codexVersion: '0.179.0' })
    const written = read(first.hooksPath)
    expect(written.hooks.PostToolUse).toHaveLength(1)
    expect(written.hooks.PostToolUse[0]).toMatchObject({ matcher: 'Bash', hooks: [{ type: 'command', timeout: 15 }] })
    expect(written.hooks.PostToolUse[0].hooks[0].command).toMatch(/hook codex-post-tool-use$/)
    expect(runCodexInit(dir, { ...options, codexVersion: '0.179.0' }).alreadyInstalled).toBe(true)
    // As 0.6.0 left it.
    const { PostToolUse: _post, ...older } = written.hooks
    fs.writeFileSync(first.hooksPath, JSON.stringify({ hooks: older }))
    expect(runCodexInit(dir, { ...options, codexVersion: '0.179.0' }).upgraded).toBe(true)
    expect(read(first.hooksPath)).toEqual(written)
    expect(JSON.stringify(removeVelarCodexHooks(written).settings)).not.toContain('codex-p')
  })
})
