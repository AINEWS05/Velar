import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { hookPostToolUseCommand } from '../src/commands/hook-post-tool-use'
import { hookPreToolUseCommand } from '../src/commands/hook-pre-tool-use'
import { hookSessionEndCommand } from '../src/commands/hook-session-end'
import { denyOutput, hookHost, writeDeny } from '../src/hook-host'

/**
 * 0.6.0: the refusal must reach the model of the agent that asked, and the log
 * must name that agent. The fields are the ones measured on 2026-12-26 with
 * Claude Code 2.1.358, Copilot CLI 1.0.129 and Grok Build 1.0.116.
 */
type Call = (command: string) => Record<string, unknown>

const CLAUDE: Call = (command) => ({ session_id: 's', transcript_path: '/t.jsonl', cwd: '/p', permission_mode: 'default', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, tool_use_id: 'u' })
const COPILOT_OWN: Call = (command) => ({ sessionId: 's', timestamp: 1, cwd: '/p', toolCallId: 'c', toolName: 'bash', toolArgs: { command } })
const COPILOT_TEXT: Call = (command) => ({ sessionId: 's', timestamp: 1, cwd: '/p', toolCallId: 'c', toolName: 'bash', toolArgs: JSON.stringify({ command }) })
const COPILOT_AS_CLAUDE: Call = (command) => ({ hook_event_name: 'PreToolUse', session_id: 's', timestamp: 1, cwd: '/p', tool_use_id: 'c', tool_name: 'Bash', tool_input: { command } })
const GROK: Call = (command) => ({
  hookEventName: 'pre_tool_use', hook_event_name: 'PreToolUse', sessionId: 's', session_id: 's', transcript_path: '/t', cwd: '/p', workspaceRoot: '/p',
  toolName: 'run_terminal_command', tool_name: 'run_terminal_command', toolInput: { command }, tool_input: { command }, toolInputTruncated: false, timestamp: 'x',
})

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-host-'))
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

async function run(payload: unknown) {
  const out: string[] = []
  const err: string[] = []
  const code = await hookPreToolUseCommand({ input: Readable.from([JSON.stringify(payload)]), cwd: dir, config: null, warn: (m) => err.push(m), out: (m) => out.push(m) })
  const log = path.join(dir, '.velar', 'events.jsonl')
  const events = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { agentName: string; decision: string }) : []
  return { code, out: out.join(''), err: err.join(''), event: events.at(-1) }
}

describe('which agent asked', () => {
  it.each([
    ['claude-code', CLAUDE],
    ['copilot-cli', COPILOT_OWN],
    ['copilot-cli', COPILOT_TEXT],
    ['copilot-cli', COPILOT_AS_CLAUDE],
    ['grok-build', GROK],
  ] as const)('%s', (host, call) => expect(hookHost(call('ls'))).toBe(host))

  it('an input that says nothing is taken as Claude Code: the exit code and stderr count', () => expect(hookHost({})).toBe('claude-code'))
})

describe('the refusal and the log', () => {
  it.each([
    ['copilot-cli', COPILOT_OWN],
    ['copilot-cli', COPILOT_TEXT],
    ['copilot-cli', COPILOT_AS_CLAUDE],
  ] as const)('%s: one JSON object on stdout with the reason, and exit 2', async (host, call) => {
    const r = await run(call('terraform destroy'))
    expect(r.code).toBe(2)
    const json = JSON.parse(r.out) as Record<string, unknown>
    expect(json.permissionDecision).toBe('deny')
    expect(json.permissionDecisionReason).toContain('Velar')
    expect(r.err).toContain(json.permissionDecisionReason as string)
    expect(r.event).toMatchObject({ agentName: host, decision: 'blocked' })
  })

  it('grok-build: its own fields', async () => {
    const r = await run(GROK('terraform destroy'))
    expect(r.code).toBe(2)
    const json = JSON.parse(r.out) as Record<string, unknown>
    expect(json.decision).toBe('deny')
    expect(json.reason).toContain('Velar')
    expect(r.event).toMatchObject({ agentName: 'grok-build', decision: 'blocked' })
  })

  /**
   * Grok Build 2.0 (measured with 2.0.25 on 2026-12-27, docs/adapters/grok.md)
   * has a tool that runs a script. The hook gets the script first, and then
   * each operation of the script by itself, in the form of the usual tools.
   */
  it('grok-build 2.0: a script passes as a tool that is not known, what it does is judged', async () => {
    const call = (tool: string, input: unknown) => ({ ...GROK(''), toolName: tool, tool_name: tool, toolInput: input, tool_input: input, permissionMode: 'bypassPermissions', transcriptPath: '/t' })
    const script = await run(call('Execute', { code: "console.log(await host.read('.env'))" }))
    expect(script.code).toBe(0)
    expect(script.event).toMatchObject({ agentName: 'grok-build' })
    const inside = await run({ ...call('read_file', { target_file: path.join(dir, '.env') }), resolvedPath: path.join(dir, '.env') })
    expect(inside.code).toBe(2)
    expect(JSON.parse(inside.out)).toMatchObject({ decision: 'deny' })
    expect(inside.event).toMatchObject({ agentName: 'grok-build', decision: 'blocked' })
  })

  it('claude-code: nothing on stdout, as before', async () => {
    const r = await run(CLAUDE('terraform destroy'))
    expect(r).toMatchObject({ code: 2, out: '', event: { agentName: 'claude-code', decision: 'blocked' } })
    expect(r.err).toContain('Velar')
  })

  it.each([
    ['copilot-cli', COPILOT_OWN],
    ['grok-build', GROK],
    ['claude-code', CLAUDE],
  ] as const)('%s: an ordinary command says nothing and runs', async (host, call) => {
    expect(await run(call('git status'))).toMatchObject({ code: 0, out: '', event: { agentName: host, decision: 'allowed' } })
  })

  it.each([
    ['copilot-cli', { sessionId: 's', timestamp: 1, toolName: 'bash', toolArgs: '{"comm' }],
    ['grok-build', { hookEventName: 'pre_tool_use', toolName: 'run_terminal_command', toolInput: { command: 'ls' }, toolInputTruncated: true }],
  ])('%s: an input that cannot be read is refused with a reason too', async (host, payload) => {
    const r = await run(payload)
    expect(r.code).toBe(2)
    expect(r.out).toContain('hook-input-unreadable')
    expect(r.event).toMatchObject({ agentName: host, decision: 'blocked' })
  })

  it('stays out of the record for `velar coverage`, which reads the logs of Claude Code and Codex', async () => {
    const judgedLogs = () => fs.readdirSync(os.homedir(), { recursive: true }).map(String).filter((f) => f.includes('judged'))
    const before = judgedLogs()
    await run(COPILOT_OWN('git status'))
    await run(GROK('git status'))
    expect(judgedLogs()).toEqual(before)
  })

  it('a stdout that is closed does not change the refusal', () => {
    const closed = () => {
      throw new Error('EPIPE')
    }
    expect(() => writeDeny('copilot-cli', 'r', closed)).not.toThrow()
    expect(denyOutput('claude-code', 'r')).toBeNull()
  })
})

describe('the hooks that only look on belong to Claude Code', () => {
  it.each([
    ['copilot-cli', COPILOT_AS_CLAUDE],
    ['grok-build', GROK],
  ] as const)('%s: they say and write nothing', async (_host, call) => {
    const warnings: string[] = []
    const input = () => Readable.from([JSON.stringify({ ...call('git push --force origin main'), hook_event_name: 'PostToolUse' })])
    expect(await hookPostToolUseCommand({ input: input(), cwd: dir, config: null })).toBe(0)
    expect(await hookSessionEndCommand({ input: input(), warn: (m) => warnings.push(m) })).toBe(0)
    expect(warnings).toEqual([])
    expect(fs.readdirSync(dir)).toEqual([])
  })
})
