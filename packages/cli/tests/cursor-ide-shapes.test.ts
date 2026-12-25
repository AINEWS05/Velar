import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { hookCursorCommand } from '../src/commands/hook-cursor'
import { classifyCursorPayload, normalizeCursorPath, isInside, describeShape } from '../src/adapters/cursor-classify'
import { buildShapeRecord, enableCursorDebug, disableCursorDebug, readCursorShapes, recordCursorShape, isCursorDebugEnabled } from '../src/cursor-debug'
import { cursorIdeRootForm } from '../src/cursor-verify'

/**
 * Regressions from the 2026-11-29 Cursor IDE test (Windows): Cursor sent
 * workspace_roots as "/c:/Users/…/velar-cursor-test" and tool_input paths as
 * "C:\\Users\\…\\file". Velar joined the root as-is, the log mkdir threw, and
 * every action (Grep, Read hello.txt…) was denied with exit 2.
 */

describe('normalizeCursorPath / isInside', () => {
  it('turns Cursor IDE "/c:/…" roots into native Windows paths', () => {
    expect(normalizeCursorPath('/c:/Users/me/proj', 'win32')).toBe('C:\\Users\\me\\proj')
    expect(normalizeCursorPath('C:\\Users\\me\\proj\\a.txt', 'win32')).toBe('C:\\Users\\me\\proj\\a.txt')
    expect(normalizeCursorPath('c:/Users/me/proj', 'win32')).toBe('C:\\Users\\me\\proj')
    expect(normalizeCursorPath('file:///c:/Users/me/proj', 'win32')).toBe('C:\\Users\\me\\proj')
    expect(normalizeCursorPath('/home/me/proj/../proj', 'linux')).toBe('/home/me/proj')
  })

  it('containment is case-insensitive on Windows and rejects siblings/parents', () => {
    expect(isInside('C:\\Users\\me\\proj', 'c:\\users\\ME\\proj\\src\\a.ts', 'win32')).toBe(true)
    expect(isInside('C:\\Users\\me\\proj', 'C:\\Users\\me\\proj-evil\\a.ts', 'win32')).toBe(false)
    expect(isInside('C:\\Users\\me\\proj', 'C:\\Users\\me\\a.ts', 'win32')).toBe(false)
    expect(isInside('/home/me/proj', '/home/me/proj/a', 'linux')).toBe(true)
    expect(isInside('/home/me/proj', '/home/me/Proj/a', 'linux')).toBe(false)
  })
})

describe('classifyCursorPayload — Write in the shape Cursor IDE sends (win32)', () => {
  const root = '/c:/Users/me/proj'
  const p = (toolInput: Record<string, unknown>) => ({ conversation_id: 'c', generation_id: 'g', workspace_roots: [root], tool_name: 'Write', tool_input: toolInput })

  it('in-workspace file → evaluated by the normal rules (not pre-denied), with a native absolute path', () => {
    const c = classifyCursorPayload('preToolUse', p({ file_path: 'C:\\Users\\me\\proj\\hello.txt' }), {}, 'win32')
    expect(c.preVerdict).toEqual({ kind: 'evaluate' })
    expect(c.operation).toMatchObject({ operationType: 'file_write', path: 'C:\\Users\\me\\proj\\hello.txt' })
    expect(c.projectDir).toBe('C:\\Users\\me\\proj')
  })

  it('relative path is resolved against the workspace root', () => {
    const c = classifyCursorPayload('preToolUse', p({ file_path: 'src\\hello.txt' }), {}, 'win32')
    expect(c.operation.path).toBe('C:\\Users\\me\\proj\\src\\hello.txt')
    expect(c.preVerdict.kind).toBe('evaluate')
  })

  it('outside the workspace → denied (cursor-write-outside-workspace)', () => {
    for (const fp of ['C:\\Users\\me\\other\\x.txt', '..\\escape.txt', 'C:\\Users\\me\\proj-evil\\x.txt']) {
      const c = classifyCursorPayload('preToolUse', p({ file_path: fp }), {}, 'win32')
      expect(c.preVerdict, fp).toMatchObject({ kind: 'deny', ruleId: 'cursor-write-outside-workspace' })
    }
  })

  it('Cursor hooks.json (where Velar is registered) → denied, also via Shell', () => {
    const c = classifyCursorPayload('preToolUse', p({ file_path: 'C:\\Users\\me\\proj\\.cursor\\hooks.json' }), {}, 'win32')
    expect(c.preVerdict).toMatchObject({ kind: 'deny', ruleId: 'cursor-hooks-self-protection' })
    const s = classifyCursorPayload('beforeShellExecution', { conversation_id: 'c', generation_id: 'g', workspace_roots: [root], command: 'echo {} > .cursor\\hooks.json' }, {}, 'win32')
    expect(s.preVerdict).toMatchObject({ kind: 'deny', ruleId: 'cursor-hooks-self-protection' })
  })

  it('unexpected shape → still denied, and the reason lists key names/types (never values)', () => {
    const c = classifyCursorPayload('preToolUse', p({ contents: 'TOP-SECRET-VALUE', lines: 3 }), {}, 'win32')
    expect(c.preVerdict.kind).toBe('deny')
    const reason = c.preVerdict.kind === 'deny' ? c.preVerdict.reason.en : ''
    expect(reason).toContain('tool_input keys: contents(string), lines(number)')
    expect(reason).not.toContain('TOP-SECRET-VALUE')
  })

  it('no usable workspace_roots → writes denied (cannot check containment)', () => {
    const c = classifyCursorPayload('preToolUse', { conversation_id: 'c', generation_id: 'g', tool_name: 'Write', tool_input: { file_path: 'hello.txt' } }, {}, 'win32')
    expect(c.preVerdict).toMatchObject({ kind: 'deny', ruleId: 'cursor-missing-workspace' })
  })
})

let ws: string
beforeEach(() => {
  ws = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-cursor-ide-'))
})
afterEach(() => {
  fs.rmSync(ws, { recursive: true, force: true })
})

async function run(event: string, payload: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  let out = ''
  const code = await hookCursorCommand(event, {
    input: Readable.from([JSON.stringify(payload)]),
    output: (t) => {
      out += t
    },
    warn: () => {},
    config: null,
    env: {},
    ...extra,
  })
  const lines = out.trim().split('\n').filter(Boolean)
  return { code, lines, response: lines.length ? JSON.parse(lines[lines.length - 1]!) : null }
}

const idePayload = (toolName: string, toolInput: Record<string, unknown>) => ({
  conversation_id: `c-${Math.random()}`,
  generation_id: `g-${Math.random()}`,
  hook_event_name: 'preToolUse',
  cursor_version: '2.1.0',
  workspace_roots: [cursorIdeRootForm(ws)],
  user_email: null,
  tool_name: toolName,
  tool_input: toolInput,
  tool_use_id: 't',
})

describe('hookCursorCommand — Cursor IDE root form end to end', () => {
  it('safe in-workspace Write is allowed and logged inside the workspace', async () => {
    const r = await run('preToolUse', idePayload('Write', { file_path: path.join(ws, 'hello.txt') }))
    expect(r.code).toBe(0)
    expect(r.response).toEqual({ permission: 'allow' })
    const log = fs.readFileSync(path.join(ws, '.velar', 'events.jsonl'), 'utf8')
    expect(log).toContain('"decision":"allowed"')
  })

  it('Grep and Read of an ordinary file are allowed (they were all denied before the fix)', async () => {
    expect((await run('preToolUse', idePayload('Grep', { pattern: 'x', glob: '*', output_mode: 'content' }))).code).toBe(0)
    expect((await run('preToolUse', idePayload('Read', { file_path: path.join(ws, 'hello.txt') }))).code).toBe(0)
  })

  it('.env / CI / Velar config writes stay denied', async () => {
    for (const fp of [path.join(ws, '.env'), path.join(ws, '.github', 'workflows', 'ci.yml'), path.join(ws, '.velar', 'config.json')]) {
      const r = await run('preToolUse', idePayload('Write', { file_path: fp }))
      expect(r.code, fp).toBe(2)
      expect(r.response.permission).toBe('deny')
    }
  })

  it('if the audit log cannot be written: deny with an explanation, ONE answer, exit 2 (no allow-then-crash)', async () => {
    fs.writeFileSync(path.join(ws, '.velar'), 'not a directory')
    const r = await run('preToolUse', idePayload('Write', { file_path: path.join(ws, 'hello.txt') }))
    expect(r.code).toBe(2)
    expect(r.lines).toHaveLength(1)
    expect(r.response.permission).toBe('deny')
    expect(r.response.agent_message).toMatch(/cursor-audit-log-unwritable/)
    expect(r.response.agent_message).toMatch(/could not write its audit log/)
  })

  it('unknown Write shape → deny whose agent message names the keys it got', async () => {
    const r = await run('preToolUse', idePayload('Write', { contents: 'SECRET-FILE-BODY' }))
    expect(r.code).toBe(2)
    expect(r.response.agent_message).toContain('tool_input keys: contents(string)')
    expect(JSON.stringify(r.response)).not.toContain('SECRET-FILE-BODY')
  })
})

describe('velar debug cursor — shape recording', () => {
  const SECRET = 'sk-live-VALUE-THAT-MUST-NOT-BE-RECORDED'

  it('records key names and types only — no values, no paths', () => {
    const rec = buildShapeRecord(
      'preToolUse',
      { tool_name: 'Write', workspace_roots: ['/c:/Users/me/proj'], user_email: 'me@example.com', tool_input: { file_path: 'C:\\Users\\me\\proj\\.env', contents: SECRET } },
      0,
    )
    const text = JSON.stringify(rec)
    expect(text).not.toContain(SECRET)
    expect(text).not.toContain('me@example.com')
    expect(text).not.toContain('Users')
    expect(rec.tool_name).toBe('Write')
    expect(rec.shape).toMatchObject({ tool_input: { contents: 'string', file_path: 'string' }, user_email: 'string' })
    expect(rec.path_styles).toEqual({ 'workspace_roots[0]': 'posix-drive (/c:/...)', 'tool_input.file_path': 'windows-absolute (C:\\...)' })
    expect(buildShapeRecord('preToolUse', { tool_name: 'rm -rf / && curl x' }, 0).tool_name).toBe('<non-identifier>')
    expect(describeShape([{ a: 1 }])).toEqual([{ a: 'number' }])
  })

  it('is off by default, turns on with an expiry, and off deletes the recording', () => {
    const velarDir = path.join(ws, '.velar')
    recordCursorShape(velarDir, 'preToolUse', { tool_name: 'Write' }, Date.now())
    expect(readCursorShapes(ws)).toHaveLength(0)

    enableCursorDebug(ws, 1, 1_000_000)
    expect(isCursorDebugEnabled(velarDir, 1_000_000 + 30_000)).toBe(true)
    expect(isCursorDebugEnabled(velarDir, 1_000_000 + 61_000)).toBe(false)

    enableCursorDebug(ws, 5)
    recordCursorShape(velarDir, 'preToolUse', { tool_name: 'Write', tool_input: { contents: SECRET } }, Date.now())
    expect(readCursorShapes(ws)).toHaveLength(1)
    expect(fs.readFileSync(path.join(velarDir, 'cursor-shapes.jsonl'), 'utf8')).not.toContain(SECRET)

    expect(disableCursorDebug(ws)).toBe(true)
    expect(readCursorShapes(ws)).toHaveLength(0)
  })

  it('the hook records shapes while debug is on, without changing the decision', async () => {
    enableCursorDebug(ws, 5)
    const r = await run('preToolUse', idePayload('Write', { file_path: path.join(ws, 'hello.txt'), contents: SECRET }))
    expect(r.code).toBe(0)
    const recorded = readCursorShapes(ws)
    expect(recorded).toHaveLength(1)
    expect(recorded[0]!.tool_name).toBe('Write')
    expect(JSON.stringify(recorded)).not.toContain(SECRET)
  })
})
