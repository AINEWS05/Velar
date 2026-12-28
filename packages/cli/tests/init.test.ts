import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { initCommand } from '../src/commands/init'
import { loadConfig, saveConfig } from '../src/config'

// initCommand's own self-test step (`velar test`, via testCommand) has no
// dependency-injection hook of its own — it always spawns the vendored
// entry point as a real subprocess to prove the rule engine actually
// decides correctly (that's the whole point of Task #24/#25). So unlike
// most other CLI unit tests, these need a REAL, already-built CLI to
// vendor — the actual repo's own packages/cli (built via `pnpm build`
// before this suite runs), not a throwaway fixture. Only the vendor
// OUTPUT location (vendorBaseDir) is isolated per test; the source
// (vendorCliRoot) is the real thing, same as clean-room-roundtrip.test.ts's
// subprocess but exercised in-process here.
const realCliRoot = path.resolve(__dirname, '..')

let tmpDir: string
let vendorBaseDir: string
let configDir: string
let logs: string[]
let errorLogs: string[]
let originalLog: typeof console.log
let originalError: typeof console.error

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-init-test-'))
  vendorBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-init-test-vendor-'))
  configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-init-test-config-'))

  logs = []
  errorLogs = []
  originalLog = console.log
  originalError = console.error
  console.log = (msg: string) => logs.push(String(msg))
  console.error = (msg: string) => errorLogs.push(String(msg))
})

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
  fs.rmSync(vendorBaseDir, { recursive: true, force: true })
  fs.rmSync(configDir, { recursive: true, force: true })
  console.log = originalLog
  console.error = originalError
})

describe('initCommand', () => {
  const init = (argv: string[] = []) => initCommand(tmpDir, argv, { configDir, vendorBaseDir, vendorCliRoot: realCliRoot, agents: ['claude-code'] })

  it('protects the project and ends with how to connect to the dashboard', async () => {
    expect(await init()).toBe(0)
    expect(loadConfig(configDir)).toBeNull()
    expect(logs.some((l) => l.includes('protection checks passed'))).toBe(true)
    expect(logs.at(-1)).toBe('\nダッシュボードにつなぐなら velar login(npx で入れた時は npx @usevelar/cli login)')
  }, 30_000)

  it('when an account is already connected, says so and leaves it alone', async () => {
    saveConfig({ token: 'vlr_existing123456', orgId: 'org_existing' }, configDir)
    expect(await init(['--token', 'vlr_other_token_123456', '--org-id', 'org_other'])).toBe(0)
    expect(logs.at(-1)).toContain('Already connected to Velar (org org_existing)')
    expect(loadConfig(configDir)).toMatchObject({ token: 'vlr_existing123456', orgId: 'org_existing' })
  }, 30_000)

  it('--lang saves the language and is used at once', async () => {
    vi.stubEnv('VELAR_LANG', '')
    expect(await init(['--lang', 'en'])).toBe(0)
    expect(logs[0]).toContain('given in English (your saved setting)')
    expect(logs.at(-1)).toContain('run velar login')
    vi.unstubAllEnvs()
  }, 30_000)

  it('a language it does not know stops it before anything is written', async () => {
    expect(await init(['--lang', 'fr'])).toBe(1)
    expect(fs.readdirSync(tmpDir)).toEqual([])
  })
})
