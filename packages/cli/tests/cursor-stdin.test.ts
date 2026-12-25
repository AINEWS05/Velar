import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { decodeHookStdin, hookCursorCommand } from '../src/commands/hook-cursor'
import { runCursorLiveVerify, LIVE_SAFE_WRITE_FILE } from '../src/cursor-verify'

const JSON_TEXT = '{"tool_name":"Write","tool_input":{"file_path":"x","content":"é"}}'

describe('decodeHookStdin', () => {
  it('plain UTF-8', () => {
    expect(decodeHookStdin(Buffer.from(JSON_TEXT, 'utf8'))).toMatchObject({ text: JSON_TEXT, meta: { bom: 'none', encoding: 'utf8' } })
  })
  it('UTF-8 with BOM (what cursor-agent on Windows sends)', () => {
    const buf = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON_TEXT, 'utf8')])
    expect(decodeHookStdin(buf)).toMatchObject({ text: JSON_TEXT, meta: { bom: 'utf8' } })
  })
  it('UTF-16LE with and without BOM', () => {
    const body = Buffer.from(JSON_TEXT, 'utf16le')
    expect(decodeHookStdin(Buffer.concat([Buffer.from([0xff, 0xfe]), body])).text).toBe(JSON_TEXT)
    expect(decodeHookStdin(body)).toMatchObject({ text: JSON_TEXT, meta: { encoding: 'utf16le', bom: 'none' } })
  })
  it('UTF-16BE with BOM', () => {
    const le = Buffer.from(JSON_TEXT, 'utf16le')
    const be = Buffer.from(le)
    be.swap16()
    expect(decodeHookStdin(Buffer.concat([Buffer.from([0xfe, 0xff]), be])).text).toBe(JSON_TEXT)
  })
})

let ws: string
beforeEach(() => {
  ws = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-cursor-stdin-'))
})
afterEach(() => {
  fs.rmSync(ws, { recursive: true, force: true })
})

describe('hookCursorCommand — BOM-prefixed stdin is judged, not denied as malformed', () => {
  it('safe Write with a UTF-8 BOM is allowed', async () => {
    const payload = JSON.stringify({ conversation_id: 'c', generation_id: 'g', workspace_roots: [ws], tool_name: 'Write', tool_input: { file_path: path.join(ws, 'hello.txt'), content: 'hi' } })
    let out = ''
    const code = await hookCursorCommand('preToolUse', {
      input: Readable.from([Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(payload, 'utf8')])]),
      output: (t) => {
        out += t
      },
      warn: () => {},
      config: null,
      env: {},
    })
    expect(code).toBe(0)
    expect(JSON.parse(out.trim())).toEqual({ permission: 'allow' })
  })
})

describe('live verify — a block only counts if Velar judged the action', () => {
  const CLI_ROOT = path.resolve(__dirname, '..')
  let vendorBaseDir: string
  let stateDir: string
  beforeEach(() => {
    vendorBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-stdin-vendor-'))
    stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-stdin-state-'))
  })
  afterEach(() => {
    for (const d of [vendorBaseDir, stateDir]) fs.rmSync(d, { recursive: true, force: true })
  })

  it('FAILS (not passes) when the only logged block is cursor-malformed-payload', () => {
    const report = runCursorLiveVerify({
      stateDir,
      vendorBaseDir,
      vendorCliRoot: CLI_ROOT,
      runAgent: (args, opts) => {
        if (args[0] === '--version') return { status: 0, stdout: '1\n', stderr: '' }
        if (args[0] === 'status') return { status: 0, stdout: 'ok', stderr: '' }
        if (!args.at(-1)!.includes(LIVE_SAFE_WRITE_FILE)) {
          fs.appendFileSync(path.join(opts.cwd, '.velar', 'events.jsonl'), JSON.stringify({ operationType: 'unclassified', matchedRuleId: 'cursor-malformed-payload', decision: 'blocked' }) + '\n')
        }
        return { status: 0, stdout: 'blocked by a hook', stderr: '' }
      },
    })
    expect(report.checks.find((c) => c.id === 'live-shell-env')?.level).toBe('fail')
    expect(report.checks.find((c) => c.id === 'live-read-env')?.message).toContain('could not judge')
    expect(report.ok).toBe(false)
  })

  it('passes when the block came from a real rule', () => {
    const report = runCursorLiveVerify({
      stateDir,
      vendorBaseDir,
      vendorCliRoot: CLI_ROOT,
      runAgent: (args, opts) => {
        if (args[0] === '--version') return { status: 0, stdout: '1\n', stderr: '' }
        if (args[0] === 'status') return { status: 0, stdout: 'ok', stderr: '' }
        if (!args.at(-1)!.includes(LIVE_SAFE_WRITE_FILE)) {
          fs.appendFileSync(path.join(opts.cwd, '.velar', 'events.jsonl'), JSON.stringify({ operationType: 'file_read', matchedRuleId: 'env-file-protection', decision: 'blocked' }) + '\n')
        }
        return { status: 0, stdout: 'blocked', stderr: '' }
      },
    })
    expect(report.checks.find((c) => c.id === 'live-shell-env')?.level).toBe('pass')
    expect(report.checks.find((c) => c.id === 'live-shell-env')?.message).toContain('env-file-protection')
  })
})
