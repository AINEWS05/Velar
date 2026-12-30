import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

// Checks the BUILT package (dist), where the analyzer is really loaded by
// require on first use. The unit job builds before testing; without a build
// this is skipped (vitest's own run uses the setup file instead).
const dist = path.resolve(__dirname, '../dist/index.js')

describe.skipIf(!fs.existsSync(dist))('PowerShell analyzer is loaded only for PowerShell commands (dist)', () => {
  it('not loaded by importing the package or judging a bash command; loaded and correct for a PowerShell one', () => {
    const script = `
      const loaded = () => Object.keys(require.cache).some((k) => k.endsWith('powershell-analysis.js'))
      const r = require(${JSON.stringify(dist)})
      const out = { afterImport: loaded() }
      out.bashRisk = r.evaluate({ operationType: 'bash', command: 'rm -rf ~' }).riskLevel
      out.afterBash = loaded()
      out.psRisk = r.evaluate({ operationType: 'bash', command: 'Remove-Item -Recurse -Force ~', shellDialect: 'powershell' }).riskLevel
      out.afterPs = loaded()
      console.log(JSON.stringify(out))
    `
    const res = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' })
    expect(res.status, res.stderr).toBe(0)
    expect(JSON.parse(res.stdout.trim())).toEqual({ afterImport: false, bashRisk: 'critical', afterBash: false, psRisk: 'critical', afterPs: true })
  })

  it('an everyday command loads none of the parts of parts.ts, and each part can be loaded', () => {
    const script = `
      const parts = require('path').join(${JSON.stringify(path.dirname(dist))}, 'all-parts.js')
      const names = [...require('fs').readFileSync(parts, 'utf8').matchAll(/require\\("\\.\\/([\\w-]+)"\\)/g)].map((m) => m[1])
      const r = require(${JSON.stringify(dist)})
      const loaded = () => names.filter((n) => Object.keys(require.cache).some((k) => require('path').basename(k) === n + '.js'))
      for (const command of ['git status', 'pnpm test', 'ls -la src']) r.evaluate({ operationType: 'bash', command })
      const everyday = loaded()
      const each = require(${JSON.stringify(path.join(path.dirname(dist), 'parts.js'))})
      const empty = Object.keys(each).filter((k) => Object.keys(each[k]()).length === 0)
      console.log(JSON.stringify({ count: names.length, asked: Object.keys(each).length, everyday, empty, missing: names.length - loaded().length }))
    `
    const res = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' })
    expect(res.status, res.stderr).toBe(0)
    expect(JSON.parse(res.stdout.trim())).toEqual({ count: 18, asked: 18, everyday: [], empty: [], missing: 0 })
  })
})
