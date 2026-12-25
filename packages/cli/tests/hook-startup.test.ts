import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

// Startup cost of a hook process (2026-12-03): checked against the BUILT CLI
// (dist), the way Claude Code / Cursor / Codex start it. The unit job builds
// before testing; without a build this is skipped.
const dist = path.resolve(__dirname, '../dist/index.js')
const stubModule = path.resolve(__dirname, '../dist/zod-locales-stub.js')

describe.skipIf(!fs.existsSync(dist))('hook startup (dist)', () => {
  it('a hook call loads only its own command — not init / login / verify — and still judges', () => {
    const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-startup-'))
    try {
      const probe = path.join(proj, 'probe.cjs')
      fs.writeFileSync(
        probe,
        `process.on('exit', () => { const ks = Object.keys(require.cache); process.stderr.write('\\nLOADED ' + JSON.stringify({ init: ks.some((k) => /commands[\\\\/]init\\.js$/.test(k)), login: ks.some((k) => /commands[\\\\/]login\\.js$/.test(k)), verify: ks.some((k) => /commands[\\\\/]verify\\.js$/.test(k)), hook: ks.some((k) => /commands[\\\\/]hook-pre-tool-use\\.js$/.test(k)), locales: ks.some((k) => /zod[\\\\/]v4[\\\\/]locales[\\\\/]index\\.cjs$/.test(k) && require.cache[k].exports && Object.keys(require.cache[k].exports).length > 0) }) + '\\n') })\n`,
      )
      const input = JSON.stringify({ session_id: 's', transcript_path: '', cwd: proj, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'rm -rf ~' } })
      const res = spawnSync(process.execPath, ['-r', probe, dist, 'hook', 'pre-tool-use'], { input, cwd: proj, encoding: 'utf8', env: { ...process.env, HOME: proj, USERPROFILE: proj } })
      expect(res.status).toBe(2)
      const loaded = JSON.parse(/LOADED (.*)/.exec(res.stderr)![1])
      expect(loaded).toEqual({ init: false, login: false, verify: false, hook: true, locales: false })
    } finally {
      fs.rmSync(proj, { recursive: true, force: true })
    }
  })

  it('with the zod locale bundle stubbed, schemas validate the same and messages stay English', () => {
    const script = `
      const ok = require(${JSON.stringify(stubModule)}).stubZodLocales()
      const shared = require('@usevelar/shared')
      const bad = shared.askEvidenceSchema.safeParse({ schemaVersion: 'ask-evidence/1', extra: 'x' })
      console.log(JSON.stringify({ ok, success: bad.success, message: bad.error.issues[0].message, hasLocales: Object.keys(require('node:module').createRequire(require.resolve('@usevelar/shared'))('zod').locales || {}).filter((k) => k !== 'default').length }))
    `
    const res = spawnSync(process.execPath, ['-e', script], { cwd: path.resolve(__dirname, '..'), encoding: 'utf8' })
    expect(res.status, res.stderr).toBe(0)
    const out = JSON.parse(res.stdout.trim())
    expect(out.ok).toBe(true)
    expect(out.success).toBe(false)
    expect(out.message).toMatch(/^[\x20-\x7e]+$/) // zod's English default (locales/en.cjs is not stubbed)
    expect(out.hasLocales).toBe(0)
  })
})
