import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { codexDenyJson, emitCodexDeny, resetCodexDenyForTests } from '../src/codex-deny'
import { buildCodexGuardedHookCommand } from '../src/hook-launch'
import { CODEX_LAUNCH_FAILURE_DENY_JSON, isVelarCodexHookHandler } from '../src/codex-hooks-merge'

/**
 * fix/codex-deny-protocol (2026-12-20): Velar's Codex deny is JSON
 * `permissionDecision: "deny"` on stdout + exit 0, on every path — the hook's
 * own decision, a crash (hook-fail-closed.ts) and a hook that cannot start
 * (the launch guard below). Measured on Linux with Codex 0.179.0: exit 1 or
 * exit 127 from the hook let Bash and apply_patch run; the guard stopped them.
 */

function parseDeny(stdout: string) {
  const lines = stdout.trim().split('\n').filter(Boolean)
  expect(lines).toHaveLength(1)
  return JSON.parse(lines[0]).hookSpecificOutput
}

describe('codexDenyJson / emitCodexDeny', () => {
  beforeEach(() => resetCodexDenyForTests())

  it('is the documented PreToolUse deny shape', () => {
    expect(JSON.parse(codexDenyJson('why'))).toEqual({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'why' } })
  })

  it('writes once per process: a second deny is never appended (two objects would not parse)', () => {
    const out: string[] = []
    expect(emitCodexDeny('first', (s) => out.push(s))).toBe(true)
    expect(emitCodexDeny('second', (s) => out.push(s))).toBe(true)
    expect(out).toHaveLength(1)
    expect(parseDeny(out.join('')).permissionDecisionReason).toBe('first')
  })

  it('returns false when stdout cannot be written, so the caller falls back to exit 2', () => {
    expect(
      emitCodexDeny('x', () => {
        throw new Error('EPIPE')
      }),
    ).toBe(false)
  })

  it('the launch-failure deny has no single quote (it sits inside sh single quotes)', () => {
    expect(CODEX_LAUNCH_FAILURE_DENY_JSON).not.toContain("'")
    expect(JSON.parse(CODEX_LAUNCH_FAILURE_DENY_JSON).hookSpecificOutput.permissionDecision).toBe('deny')
  })
})

describe.skipIf(process.platform === 'win32')('Codex launch guard through sh', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-codex-guard-'))
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))
  const script = (name: string, body: string) => {
    const p = path.join(dir, `${name}.js`)
    fs.writeFileSync(p, body)
    return p
  }
  const allow = script('allow', 'process.exit(0)')
  const deny = script('deny', `process.stdout.write(${JSON.stringify(codexDenyJson('Velar blocked this operation (x).') + '\n')}); process.exit(0)`)
  const crash = script('crash', 'process.exit(1)')
  const oldDeny = script('old-deny', 'process.stderr.write("blocked\\n"); process.exit(2)')

  function run(executable: string, entry: string) {
    const cmd = buildCodexGuardedHookCommand(executable, entry, CODEX_LAUNCH_FAILURE_DENY_JSON)
    return spawnSync('sh', ['-c', cmd], { input: '{}', encoding: 'utf8' })
  }

  it('allow: exit 0, nothing on stdout', () => {
    const r = run(process.execPath, allow)
    expect(r.status).toBe(0)
    expect(r.stdout).toBe('')
  })

  it("Velar's own deny passes through untouched (one JSON object, exit 0)", () => {
    const r = run(process.execPath, deny)
    expect(r.status).toBe(0)
    expect(parseDeny(r.stdout).permissionDecisionReason).toBe('Velar blocked this operation (x).')
    expect(r.stderr).toBe('')
  })

  it.each([
    ['the hook crashed (exit 1)', () => [process.execPath, crash]],
    ['Velar answered exit 2 (could not write its JSON)', () => [process.execPath, oldDeny]],
    ['node is gone (exit 127)', () => [path.join(dir, 'gone', 'node'), allow]],
    ['the CLI is gone', () => [process.execPath, path.join(dir, 'gone.js')]],
  ])('%s: JSON deny on stdout, exit 0, and a message', (_why, paths) => {
    const [exe, entry] = paths()
    const r = run(exe, entry)
    expect(r.status).toBe(0)
    expect(parseDeny(r.stdout).permissionDecision).toBe('deny')
    expect(r.stderr).toMatch(/Velar hook could not start in this environment, or gave no answer in time \(exit \d+\)/)
  })

  it('every form is recognised as the Velar Codex hook (upgrade, uninstall, verify)', () => {
    const guarded = buildCodexGuardedHookCommand('/n', '/v', CODEX_LAUNCH_FAILURE_DENY_JSON)
    expect(isVelarCodexHookHandler({ command: guarded })).toBe(true)
    expect(isVelarCodexHookHandler({ command: '"/n" "/v" hook codex-pre-tool-use' })).toBe(true)
    expect(isVelarCodexHookHandler({ command: '"/n" "/v" hook pre-tool-use' })).toBe(false)
    expect(isVelarCodexHookHandler({ command: '"/n" "/v" hook pre-tool-use || { c=$?; exit 2; }' })).toBe(false)
  })
})
