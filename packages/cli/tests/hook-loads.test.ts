import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * A hook is a new process for every operation, and most of its time is loading
 * files (2026-12-28). zod alone took a third of it, and no hook checks a schema.
 */
const ENTRY = path.resolve(__dirname, '..', 'dist', 'index.js')

function loadedFor(command: string): string[] {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-loads-'))
  try {
    const list = path.join(dir, 'list.json')
    const preload = path.join(dir, 'preload.cjs')
    fs.writeFileSync(preload, `process.on('exit', () => require('node:fs').writeFileSync(${JSON.stringify(list)}, JSON.stringify(Object.keys(require.cache))))\n`)
    const input = JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's', cwd: dir, tool_use_id: 'x', tool_name: 'Bash', tool_input: { command } })
    const r = spawnSync(process.execPath, ['--require', preload, ENTRY, 'hook', 'pre-tool-use'], { cwd: dir, input, encoding: 'utf8', env: { ...process.env, HOME: dir, USERPROFILE: dir }, timeout: 40_000 })
    expect(r.status).toBe(0)
    return (JSON.parse(fs.readFileSync(list, 'utf8')) as string[]).map((f) => f.replace(/\\/g, '/'))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
}

describe('what the hook before an operation loads', { timeout: 60_000 }, () => {
  it('no zod, and the rarely needed parts of the rules only when a command needs them', () => {
    // zod/v4/locales/index is an empty entry of zod-locales-stub.ts.
    const usual = loadedFor('git status && npm test')
    expect(usual.some((f) => f.endsWith('/rules/dist/rules.js'))).toBe(true)
    expect(usual.filter((f) => /\/zod\/(?!v4\/locales\/index)|\/(?:hooks-off|started-tool|env-wildcard|powershell-analysis)\.js$/.test(f))).toEqual([])
    expect(loadedFor('claude -p x').some((f) => f.endsWith('/rules/dist/hooks-off.js'))).toBe(true)
    expect(loadedFor('cat *.md').some((f) => f.endsWith('/rules/dist/env-wildcard.js'))).toBe(true)
  })
})
