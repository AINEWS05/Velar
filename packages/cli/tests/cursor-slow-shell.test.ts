import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runCursorInit } from '../src/cursor-hooks-merge'
import { cursorShell, runCursorVerify, CURSOR_CONTRACT_CASES } from '../src/cursor-verify'

/**
 * The first start of Windows PowerShell on a new machine took more than 15 s in
 * CI (2027-01-01), and `velar verify --target cursor` said that Velar had not
 * answered. Here the first start of the shell takes as long as `slow.ms`: it is
 * given up when the time for it is shorter. Everything else is real.
 */
const slow = vi.hoisted(() => ({ ms: 0, shell: '', clock: 0, limits: [] as Array<number | undefined> }))
vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>()
  const spawnSync = ((file: string, args: string[], options: { timeout?: number }) => {
    if (file === slow.shell) slow.limits.push(options.timeout)
    if (file !== slow.shell || slow.ms === 0) return real.spawnSync(file, args, options)
    const limit = options.timeout ?? Infinity
    slow.clock += Math.min(slow.ms, limit)
    if (slow.ms > limit) {
      slow.ms = 0
      return { status: null, stdout: '', stderr: '', error: new Error(`spawnSync ${file} ETIMEDOUT`) }
    }
    slow.ms = 0
    return real.spawnSync(file, args, options)
  }) as typeof real.spawnSync
  return { ...real, default: { ...real, spawnSync }, spawnSync }
})

const CLI_ROOT = path.resolve(__dirname, '..')
const SECONDS = 1000
let projectDir: string
let vendorBaseDir: string
beforeAll(() => {
  if (!fs.existsSync(path.join(CLI_ROOT, 'dist', 'index.js'))) throw new Error('build @usevelar/cli first')
  projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-slow-shell-'))
  vendorBaseDir = path.join(os.homedir(), '.velar', 'vendor')
  runCursorInit('project', { cwd: projectDir, vendorBaseDir, vendorCliRoot: CLI_ROOT })
  slow.shell = cursorShell().file
})
afterAll(() => {
  fs.rmSync(projectDir, { recursive: true, force: true })
  fs.rmSync(vendorBaseDir, { recursive: true, force: true })
})
beforeEach(() => {
  Object.assign(slow, { ms: 0, clock: 0, limits: [] })
  const now = Date.now
  vi.spyOn(Date, 'now').mockImplementation(() => now() + slow.clock)
})
afterEach(() => vi.restoreAllMocks())

const verify = () => runCursorVerify({ scope: 'project', cwd: projectDir, guardfall: false })
const notPassed = (report: ReturnType<typeof verify>) => report.checks.filter((c) => c.level !== 'pass').map((c) => `${c.level} ${c.id}`)

describe('velar verify --target cursor, when the shell starts slowly the first time', () => {
  it('20 seconds: no case fails for it, and the report says what Cursor does then', () => {
    slow.ms = 20 * SECONDS
    const report = verify()
    expect(notPassed(report)).toEqual(['warn shell-start'])
    expect(report.checks.find((c) => c.id === 'shell-start')?.message).toMatch(/took 20\.\d s .* Cursor waits 10 s .* blocks the operation/)
    expect(report.ok).toBe(true)
  }, 120_000)

  it('8 seconds, less than Cursor waits: nothing to say but the time', () => {
    slow.ms = 8 * SECONDS
    const report = verify()
    expect(notPassed(report)).toEqual([])
    expect(report.checks.find((c) => c.id === 'shell-start')?.message).toMatch(/started in [89]\.\d s/)
  }, 120_000)

  it('a shell that does not start at all fails the check', () => {
    slow.ms = 999 * SECONDS
    const report = verify()
    expect(report.checks.find((c) => c.id === 'shell-start')?.level).toBe('fail')
    expect(report.ok).toBe(false)
  }, 120_000)

  it('only that start gets more time: a hook has 15 seconds, as before', () => {
    verify()
    expect(slow.limits).toEqual([60_000, ...CURSOR_CONTRACT_CASES.map(() => 15_000)])
  }, 120_000)
})
