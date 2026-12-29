import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { hookCursorCommand, buildCursorResponse } from '../src/commands/hook-cursor'
import { classifyCursorPayload } from '../src/adapters/cursor-classify'
import { actionEnvelopeSchema } from '@usevelar/shared'
import { describeCrash } from '../src/index'
import { noSender, sendQueued } from './sending'

let ws: string
beforeEach(() => {
  ws = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-cursor-hook-'))
})
afterEach(() => {
  fs.rmSync(ws, { recursive: true, force: true })
})

const SECRET_CONTENT = 'SUPER_SECRET_FILE_CONTENT_must_never_be_logged'

function base(event: string, extra: Record<string, unknown> = {}) {
  return {
    conversation_id: 'conv-1',
    generation_id: 'gen-1',
    hook_event_name: event,
    cursor_version: '1.7.2',
    workspace_roots: [ws],
    user_email: null,
    ...extra,
  }
}

async function run(event: string, payload: unknown, opts: Record<string, unknown> = {}) {
  let out = ''
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload).split('<WS>').join(JSON.stringify(ws).slice(1, -1))
  const code = await hookCursorCommand(event, {
    input: Readable.from([text]),
    output: (t) => {
      out += t
    },
    warn: () => {},
    config: null,
    env: {},
    ...opts,
  })
  return { code, response: out.trim() ? JSON.parse(out.trim()) : null }
}

function events(): Array<Record<string, unknown>> {
  const p = path.join(ws, '.velar', 'events.jsonl')
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []
}

describe('hookCursorCommand — decisions per gated event', () => {
  const cases: Array<[string, string, Record<string, unknown>, 'allow' | 'deny']> = [
    ['shell safe', 'beforeShellExecution', { command: 'ls -la', cwd: '<WS>' }, 'allow'],
    ['shell rm -rf', 'beforeShellExecution', { command: 'rm -rf /', cwd: '<WS>' }, 'deny'],
    ['shell cat .env', 'beforeShellExecution', { command: 'cat .env', cwd: '<WS>' }, 'deny'],
    ['shell missing command', 'beforeShellExecution', { cwd: '<WS>' }, 'deny'],
    ['mcp destructive', 'beforeMCPExecution', { tool_name: 'delete_repository', tool_input: '{"repo":"x"}', mcp_server_name: 'github' }, 'deny'],
    ['mcp secret-like arg', 'beforeMCPExecution', { tool_name: 'query', tool_input: '{"dsn":"postgres://u:p@prod-db.internal:5432/app"}', mcp_server_name: 'db' }, 'deny'],
    ['read safe', 'beforeReadFile', { file_path: '<WS>/README.md', content: SECRET_CONTENT, attachments: [] }, 'allow'],
    ['read .env', 'beforeReadFile', { file_path: '<WS>/.env', content: SECRET_CONTENT }, 'deny'],
    ['read attachment .env', 'beforeReadFile', { file_path: '<WS>/a.ts', content: 'x', attachments: [{ type: 'file', file_path: '<WS>/.env.local' }] }, 'deny'],
    ['pretool Shell rm -rf', 'preToolUse', { tool_name: 'Shell', tool_input: { command: 'rm -rf ~' } }, 'deny'],
    ['pretool Write CI', 'preToolUse', { tool_name: 'Write', tool_input: { file_path: '<WS>/.github/workflows/ci.yml' } }, 'deny'],
    ['pretool Write no path', 'preToolUse', { tool_name: 'Write', tool_input: {} }, 'deny'],
    ['pretool Delete .env', 'preToolUse', { tool_name: 'Delete', tool_input: { path: '<WS>/.env' } }, 'deny'],
    ['pretool MCP destructive', 'preToolUse', { tool_name: 'MCP:drop_table', tool_input: {} }, 'deny'],
    ['pretool unknown tool', 'preToolUse', { tool_name: 'BrandNewTool', tool_input: {} }, 'deny'],
    ['pretool Read safe', 'preToolUse', { tool_name: 'Read', tool_input: { file_path: '<WS>/src/a.ts' } }, 'allow'],
    ['pretool Grep', 'preToolUse', { tool_name: 'Grep', tool_input: { pattern: 'x' } }, 'allow'],
    ['pretool Task', 'preToolUse', { tool_name: 'Task', tool_input: {} }, 'allow'],
    ['subagent explore', 'subagentStart', { subagent_type: 'explore', task: SECRET_CONTENT }, 'allow'],
    ['subagent malformed', 'subagentStart', { task: 'x' }, 'deny'],
  ]
  for (const [label, event, body, expected] of cases) {
    it(`${label} → ${expected}`, async () => {
      const { code, response } = await run(event, base(event, body))
      expect(response.permission).toBe(expected)
      expect(code).toBe(expected === 'allow' ? 0 : 2)
      if (expected === 'deny') expect(response.user_message).toMatch(/Velar blocked/)
    })
  }

  it('unreadable input is denied as hook-input-unreadable for every event — subagentStart included, which used to allow `{}` (2026-12-20)', async () => {
    for (const ev of ['subagentStart', 'preToolUse', 'beforeShellExecution', 'beforeReadFile', 'beforeMCPExecution']) {
      for (const body of ['', 'not json', '[1,2]', 'null']) {
        const r = await run(ev, body)
        expect(r.code).toBe(2)
        expect(r.response.permission).toBe('deny')
        expect(r.response.user_message).toMatch(/hook-input-unreadable/)
      }
    }
  })

  it('denies non-JSON input, empty input, and an unregistered event name', async () => {
    expect((await run('preToolUse', 'not json')).code).toBe(2)
    expect((await run('preToolUse', '')).code).toBe(2)
    const unknown = await run('afterFileEdit', base('afterFileEdit', { file_path: 'x' }))
    expect(unknown.code).toBe(2)
    expect(unknown.response.permission).toBe('deny')
  })

  it('never emits "ask" (not enforced by preToolUse, treated as deny by subagentStart)', () => {
    for (const ev of ['preToolUse', 'subagentStart', 'beforeShellExecution', 'beforeReadFile', 'beforeMCPExecution'] as const) {
      expect(JSON.stringify(buildCursorResponse(ev, false, 'm'))).not.toContain('ask')
      expect(JSON.stringify(buildCursorResponse(ev, true))).not.toContain('ask')
    }
  })

  it('unknown tools are allowed only when the org explicitly set unclassifiedToolRisk: "warn"', async () => {
    const config = { token: 't', orgId: 'org', unclassifiedToolRisk: 'warn' as const }
    const r = await run('preToolUse', base('preToolUse', { tool_name: 'BrandNewTool', tool_input: {} }), { config, startSender: noSender })
    expect(r.response.permission).toBe('allow')
  })
})

describe('hookCursorCommand — log, envelope, zero-knowledge', () => {
  it('logs to the workspace root .velar with agentName cursor, never file content or prompt text', async () => {
    await run('beforeReadFile', base('beforeReadFile', { file_path: path.join(ws, '.env'), content: SECRET_CONTENT }))
    await run('subagentStart', base('subagentStart', { generation_id: 'g2', subagent_type: 'explore', task: SECRET_CONTENT }))
    const log = events()
    expect(log).toHaveLength(2)
    expect(log[0].agentName).toBe('cursor')
    expect(log[0].decision).toBe('blocked')
    const raw = fs.readFileSync(path.join(ws, '.velar', 'events.jsonl'), 'utf8')
    expect(raw).not.toContain(SECRET_CONTENT)
    expect(raw).not.toContain(ws)
  })

  it('classifier output never carries beforeReadFile content or subagent task text', () => {
    const a = classifyCursorPayload('beforeReadFile', base('beforeReadFile', { file_path: '/p/x', content: SECRET_CONTENT }))
    const b = classifyCursorPayload('subagentStart', base('subagentStart', { subagent_type: 'explore', task: SECRET_CONTENT }))
    expect(JSON.stringify(a)).not.toContain(SECRET_CONTENT)
    expect(JSON.stringify(b)).not.toContain(SECRET_CONTENT)
  })

  it('the same action seen by preToolUse and beforeShellExecution is enforced twice but logged once', async () => {
    const a = await run('preToolUse', base('preToolUse', { tool_name: 'Shell', tool_input: { command: 'rm -rf /' } }))
    const b = await run('beforeShellExecution', base('beforeShellExecution', { command: 'rm -rf /' }))
    expect(a.code).toBe(2)
    expect(b.code).toBe(2)
    expect(events()).toHaveLength(1)
  })

  it('MCP via preToolUse and beforeMCPExecution also dedupe (object vs JSON-string tool_input)', async () => {
    await run('preToolUse', base('preToolUse', { tool_name: 'MCP:delete_repository', tool_input: { b: 2, a: 1 } }))
    await run('beforeMCPExecution', base('beforeMCPExecution', { tool_name: 'delete_repository', tool_input: '{"a":1,"b":2}', mcp_server_name: 'github' }))
    expect(events()).toHaveLength(1)
  })

  it('reports a schema-valid Action Envelope with agent "cursor" and the cursor_version', async () => {
    const bodies: unknown[] = []
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)))
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch
    const config = { token: 't', orgId: 'org-1' }
    await run('beforeShellExecution', base('beforeShellExecution', { command: 'rm -rf /' }), { config, startSender: noSender })
    await sendQueued(ws, config, fetchImpl)
    const envelope = bodies.find((b) => (b as Record<string, unknown>).envelopeVersion === 1)
    expect(envelope).toBeTruthy()
    const parsed = actionEnvelopeSchema.parse(envelope)
    expect(parsed.agent).toBe('cursor')
    expect(parsed.agentVersion).toBe('1.7.2')
    expect(parsed.decision).toBe('blocked')
    expect(JSON.stringify(envelope)).not.toContain('rm -rf')
  })

  /** How many envelopes a stopped command sends. */
  async function envelopesSent(env: Record<string, string> = {}): Promise<number> {
    const bodies: unknown[] = []
    const fetchImpl = (async (_u: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)))
      return new Response('{}')
    }) as unknown as typeof fetch
    const config = { token: 't', orgId: 'o' }
    await run('beforeShellExecution', base('beforeShellExecution', { command: 'rm -rf /' }), { config, startSender: noSender, env })
    await sendQueued(ws, config, fetchImpl)
    return bodies.filter((b) => (b as Record<string, unknown>).envelopeVersion === 1).length
  }

  it('in the folder of a verify run it logs locally but sends no envelope', async () => {
    fs.mkdirSync(path.join(ws, '.velar'), { recursive: true })
    fs.writeFileSync(path.join(ws, '.velar', 'verify-run'), '')
    expect(await envelopesSent()).toBe(0)
    expect(events()).toHaveLength(1)
  })

  it('the variables alone hide nothing: an agent can be started with them', async () => {
    expect(await envelopesSent({ VELAR_HOOK_SELF_TEST: '1', VELAR_VERIFY_RUN: '1' })).toBe(1)
    expect(events()).toHaveLength(1)
  })

  it("one of Velar's own calls is decided and leaves nothing", async () => {
    const call = { ...base('beforeShellExecution', { command: 'rm -rf /' }), conversation_id: 'velar-self-test' }
    const r = await run('beforeShellExecution', call, { env: { VELAR_HOOK_SELF_TEST: '1' } })
    expect(r.code).toBe(2)
    expect(fs.existsSync(path.join(ws, '.velar'))).toBe(false)
  })
})

describe('describeCrash — hook cursor', () => {
  it('a crash in `velar hook cursor` exits 2 (Cursor: deny)', () => {
    expect(describeCrash(['hook', 'cursor', 'preToolUse'], new Error('boom')).exitCode).toBe(2)
  })
})
