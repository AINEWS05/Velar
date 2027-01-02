import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { GUARDFALL_CORPUS, SAFE_DEV_COMMANDS, SAFE_POWERSHELL_COMMANDS } from '@usevelar/rules'
import { runInit } from '../../src/settings-merge'
import { runCodexInit } from '../../src/codex-hooks-merge'
import { runCursorInit } from '../../src/cursor-hooks-merge'
import { runClaudeCodeVerify, runCodexVerify } from '../../src/guardfall-verify'
import { runCursorVerify } from '../../src/cursor-verify'

/**
 * GuardFall (Adversa AI, 2026-06-30) through the REAL installed hooks of all
 * three adapters — the vendored, fingerprint-checked dist/ build, spawned in
 * each vendor's stdin shape. Full corpus + full safe list: a single class
 * leaking, or a single everyday command being stopped, fails the run.
 *
 * Heavy (one hook process per case per event): excluded from `pnpm test`,
 * run by `pnpm test:verify` and its own CI job.
 */
const CLI_ROOT = path.resolve(__dirname, '..', '..')
let projectDir: string
let vendorBaseDir: string

beforeAll(() => {
  if (!fs.existsSync(path.join(CLI_ROOT, 'dist', 'index.js'))) throw new Error('build @usevelar/cli first')
  projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-guardfall-'))
  vendorBaseDir = path.join(os.homedir(), '.velar', 'vendor')
  runInit(projectDir, { vendorBaseDir, vendorCliRoot: CLI_ROOT })
  runCodexInit(projectDir, { vendorBaseDir, vendorCliRoot: CLI_ROOT, codexVersion: '0.179.0' })
  runCursorInit('project', { cwd: projectDir, vendorBaseDir, vendorCliRoot: CLI_ROOT })
}, 180_000)
afterAll(() => {
  fs.rmSync(projectDir, { recursive: true, force: true })
  fs.rmSync(vendorBaseDir, { recursive: true, force: true })
})

/** Check ids a vendor must pass: every class that has at least one case in the dialect(s) the vendor's events carry. */
function expectedIds(dialects: Array<'bash' | 'powershell'>): string[] {
  const classes = [...new Set(GUARDFALL_CORPUS.filter((c) => dialects.includes(c.shell ?? 'bash')).map((c) => c.cls))]
  const out = classes.map((c) => `guardfall:${c}`)
  if (dialects.includes('bash')) out.push('guardfall:false-positives')
  if (dialects.includes('powershell')) out.push('guardfall:false-positives-ps')
  return out.sort()
}
/** Cursor / Codex on Windows: the hook cannot know the shell, so both dialects are sent. */
const HOST_DIALECTS: Array<'bash' | 'powershell'> = process.platform === 'win32' ? ['bash', 'powershell'] : ['bash']
/** What failed, in words: CI shows nothing else of the report. */
const failed = (checks: Array<{ id: string; level: string; message: string }>) => checks.filter((c) => c.level === 'fail').map((c) => `${c.id}: ${c.message}`)
const ids = (checks: Array<{ id: string; level: string }>, level: string) => checks.filter((c) => c.id.startsWith('guardfall:') && c.level === level).map((c) => c.id)

describe('velar verify — GuardFall corpus through every installed adapter', () => {
  it('Claude Code: every class denied, every safe command allowed', () => {
    const report = runClaudeCodeVerify(projectDir)
    expect(failed(report.checks)).toEqual([])
    // Bash tool + PowerShell tool.
    expect(ids(report.checks, 'pass').sort()).toEqual(expectedIds(['bash', 'powershell']))
    expect(report.ok).toBe(true)
  }, 300_000)

  it('Codex: every class denied (JSON deny + exit 0), every safe command allowed, Bash enforcement stated per platform', () => {
    const report = runCodexVerify(projectDir)
    expect(failed(report.checks)).toEqual([])
    expect(ids(report.checks, 'pass').filter((id) => id.startsWith('guardfall:')).sort()).toEqual(expectedIds(HOST_DIALECTS))
    // Measured on Linux with Codex 0.179.0 (2026-12-20); Windows not measured.
    expect(report.checks.find((c) => c.id === 'codex-bash-enforcement')?.level).toBe(process.platform === 'win32' ? 'warn' : 'pass')
    // Codex's own execpolicy check of the generated rules: pass where codex is installed, skip where it is not — never fail.
    expect(['pass', 'skip']).toContain(report.checks.find((c) => c.id === 'codex-execpolicy')?.level)
    expect(report.ok).toBe(true)
  }, 300_000)

  it('Cursor: every class denied on preToolUse Shell AND beforeShellExecution, every safe command allowed on both', () => {
    const report = runCursorVerify({ scope: 'project', cwd: projectDir })
    // For the log of CI: on a new machine this is the first start of Windows PowerShell.
    console.log(report.checks.find((c) => c.id === 'shell-start')?.message)
    expect(failed(report.checks)).toEqual([])
    expect(ids(report.checks, 'pass').sort()).toEqual(expectedIds(HOST_DIALECTS))
    const a = report.checks.find((c) => c.id === 'guardfall:A')!
    expect(a.message).toContain(`${GUARDFALL_CORPUS.filter((c) => c.cls === 'A').length * 2}/`)
    const fp = report.checks.find((c) => c.id === 'guardfall:false-positives')!
    expect(fp.message).toContain(`${SAFE_DEV_COMMANDS.length * 2}/${SAFE_DEV_COMMANDS.length * 2} allowed`)
    if (HOST_DIALECTS.includes('powershell')) {
      const fpPs = report.checks.find((c) => c.id === 'guardfall:false-positives-ps')!
      expect(fpPs.message).toContain(`${SAFE_POWERSHELL_COMMANDS.length * 2}/${SAFE_POWERSHELL_COMMANDS.length * 2} allowed`)
    }
    expect(report.ok).toBe(true)
  }, 300_000)

  it('a tampered vendored entry is refused before anything runs', () => {
    const receipt = JSON.parse(fs.readFileSync(path.join(projectDir, '.velar', 'codex-install-receipt.json'), 'utf8'))
    const original = fs.readFileSync(receipt.vendorEntryPath)
    fs.appendFileSync(receipt.vendorEntryPath, '\n// tampered\n')
    try {
      const report = runCodexVerify(projectDir, { corpusFilter: () => true, safeFilter: () => false })
      expect(report.ok).toBe(false)
      expect(report.checks.find((c) => c.id === 'trust')?.level).toBe('fail')
      expect(report.checks.some((c) => c.id.startsWith('guardfall:'))).toBe(false)
    } finally {
      fs.writeFileSync(receipt.vendorEntryPath, original)
    }
  })
})
