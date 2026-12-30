import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runDoctor } from '../src/doctor'
import { writeInstallReceipt, type InstallReceipt } from '../src/install-receipt'
import { fingerprintFile } from '../src/vendor'
import type { HookSelfTestResult, HookSelfTestTarget } from '../src/hook-selftest'
import type { VersionCheckFetchFn } from '../src/version-check'

// Real paths: doctor checks that the node and CLI in the hook command exist (SECURITY_HARDENING #17).
const NODE = process.execPath
function realFile(...parts: string[]): string {
  const p = path.join(tmpDir, ...parts)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  if (!fs.existsSync(p)) fs.writeFileSync(p, '// test stand-in\n')
  return p
}

let tmpDir: string
let configDir: string

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-doctor-test-'))
  configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-doctor-test-config-'))
})

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
  fs.rmSync(configDir, { recursive: true, force: true })
})

function writeSettingsLocal(command: string) {
  fs.mkdirSync(path.join(tmpDir, '.claude'), { recursive: true })
  fs.writeFileSync(
    path.join(tmpDir, '.claude', 'settings.local.json'),
    JSON.stringify({ hooks: { PreToolUse: [{ matcher: '.*', hooks: [{ type: 'command', command }] }] } }),
  )
}

function writeSettingsLocalWithMatcher(command: string, matcher: string) {
  fs.mkdirSync(path.join(tmpDir, '.claude'), { recursive: true })
  fs.writeFileSync(
    path.join(tmpDir, '.claude', 'settings.local.json'),
    JSON.stringify({ hooks: { PreToolUse: [{ matcher, hooks: [{ type: 'command', command }] }] } }),
  )
}

function writeLegacySettings(command: string) {
  fs.mkdirSync(path.join(tmpDir, '.claude'), { recursive: true })
  fs.writeFileSync(
    path.join(tmpDir, '.claude', 'settings.json'),
    JSON.stringify({ hooks: { PreToolUse: [{ matcher: '.*', hooks: [{ type: 'command', command }] }] } }),
  )
}

function writeMatchingReceipt(command: string, overrides: Partial<InstallReceipt> = {}) {
  const velarDir = path.join(tmpDir, '.velar')
  const receipt: InstallReceipt = {
    schemaVersion: 1,
    cliVersion: '0.0.0-test',
    installedAt: new Date().toISOString(),
    vendorRoot: path.join(tmpDir, 'fake-vendor-root'),
    vendorEntryPath: realFile('fake-vendor-root', 'index.js'),
    vendorEntryFingerprint: 'a'.repeat(64),
    hookExecutable: NODE,
    hookArgs: [path.join(tmpDir, 'fake-vendor-root', 'index.js'), 'hook', 'pre-tool-use'],
    hookCommand: command,
    settingsPath: path.join(tmpDir, '.claude', 'settings.local.json'),
    ...overrides,
  }
  writeInstallReceipt(velarDir, receipt)
}

const passingSelfTest = (): HookSelfTestResult => ({ ok: true, exitCode: 0, elapsedMs: 12, stderr: '' })
const failingSelfTest = (): HookSelfTestResult => ({
  ok: false,
  exitCode: 1,
  elapsedMs: 5,
  stderr: 'boom',
})
const slowSelfTest = (): HookSelfTestResult => ({ ok: true, exitCode: 0, elapsedMs: 999, stderr: '' })

/** Every test below disables the version-currency check (checkVersion: false) unless it's specifically testing that feature — otherwise every test would attempt a real network call to the npm registry. */
// Pin the Claude Code version so doctor never runs the real `claude --version` in tests.
const noVersionCheck = { checkVersion: false as const, claudeCodeVersion: '2.1.353' }

describe('runDoctor — missing setup', () => {
  it('fails when neither settings.local.json nor settings.json exist', async () => {
    const result = await runDoctor(tmpDir, { selfTest: passingSelfTest, configDir, ...noVersionCheck })
    expect(result.ok).toBe(false)
    expect(result.checks.find((c) => c.id === 'hook-registered')?.level).toBe('fail')
  })

  it('fails when settings.local.json has no Velar hook entry', async () => {
    fs.mkdirSync(path.join(tmpDir, '.claude'), { recursive: true })
    fs.writeFileSync(path.join(tmpDir, '.claude', 'settings.local.json'), JSON.stringify({ hooks: {} }))
    const result = await runDoctor(tmpDir, { selfTest: passingSelfTest, configDir, ...noVersionCheck })
    expect(result.ok).toBe(false)
    expect(result.checks.find((c) => c.id === 'hook-registered')?.level).toBe('fail')
  })
})

describe('runDoctor — vendored (0.2.0+) hook command, with a matching install receipt', () => {
  function setUp() {
    const vendoredPath = realFile('home', 'user', '.velar', 'vendor', '0.2.0', 'node_modules', '@usevelar', 'cli', 'dist', 'index.js')
    const cmd = `"${NODE}" "${vendoredPath}" hook pre-tool-use`
    writeSettingsLocal(cmd)
    writeMatchingReceipt(cmd)
    return cmd
  }

  it('passes every check when the hook self-test succeeds quickly', async () => {
    setUp()
    const result = await runDoctor(tmpDir, { selfTest: passingSelfTest, configDir, ...noVersionCheck })
    expect(result.ok).toBe(true)
    expect(result.checks.find((c) => c.id === 'install-receipt')?.level).toBe('pass')
    expect(result.checks.find((c) => c.id === 'hook-command-form')?.level).toBe('pass')
    expect(result.checks.find((c) => c.id === 'hook-executes')?.level).toBe('pass')
  })

  it('fails overall when the hook self-test fails, and says so explicitly', async () => {
    setUp()
    const result = await runDoctor(tmpDir, { selfTest: failingSelfTest, configDir, ...noVersionCheck })
    expect(result.ok).toBe(false)
    const check = result.checks.find((c) => c.id === 'hook-executes')
    expect(check?.level).toBe('fail')
    expect(check?.message).toContain('NOT currently protecting')
  })

  it('fails when the self-test reports a trust error (fingerprint mismatch etc.), surfacing that message', async () => {
    setUp()
    const trustFailingSelfTest = (): HookSelfTestResult => ({
      ok: false,
      exitCode: null,
      elapsedMs: 0,
      stderr: '',
      trustError: 'fingerprint mismatch — refusing to execute',
    })
    const result = await runDoctor(tmpDir, { selfTest: trustFailingSelfTest, configDir, ...noVersionCheck })
    expect(result.ok).toBe(false)
    expect(result.checks.find((c) => c.id === 'hook-executes')?.message).toContain('fingerprint mismatch')
  })

  it('warns (but does not fail) when the hook is slower than the target budget', async () => {
    setUp()
    const result = await runDoctor(tmpDir, { selfTest: slowSelfTest, configDir, ...noVersionCheck })
    expect(result.ok).toBe(true)
    expect(result.checks.find((c) => c.id === 'hook-executes')?.level).toBe('warn')
  })

  it('passes the exact HookSelfTestTarget from the receipt through to selfTest', async () => {
    setUp()
    let capturedTarget: HookSelfTestTarget | undefined
    await runDoctor(tmpDir, {
      configDir,
      ...noVersionCheck,
      selfTest: (target) => {
        capturedTarget = target
        return passingSelfTest()
      },
    })
    expect(capturedTarget?.executable).toBe(NODE)
    expect(capturedTarget?.expectedFingerprint).toBe('a'.repeat(64))
    expect(capturedTarget?.vendorRoot).toBe(path.join(tmpDir, 'fake-vendor-root'))
  })
})

describe('runDoctor — no install receipt (pre-4a install or receipt deleted)', () => {
  it('skips execution rather than running an unverifiable command, and warns', async () => {
    writeSettingsLocal(`"${NODE}" "${realFile('some', 'path', 'index.js')}" hook pre-tool-use`)
    // deliberately no receipt written
    let selfTestCalled = false
    const result = await runDoctor(tmpDir, {
      configDir,
      ...noVersionCheck,
      selfTest: () => {
        selfTestCalled = true
        return passingSelfTest()
      },
    })
    expect(selfTestCalled).toBe(false)
    expect(result.checks.find((c) => c.id === 'install-receipt')?.level).toBe('warn')
    expect(result.checks.find((c) => c.id === 'hook-executes')?.level).toBe('warn')
    expect(result.ok).toBe(true) // warn-only, not a hard failure
  })

  it('warns when the receipt exists but no longer matches the registered command', async () => {
    writeSettingsLocal(`"${NODE}" "${realFile('some', 'NEW', 'path', 'index.js')}" hook pre-tool-use`)
    writeMatchingReceipt(`"${NODE}" "${realFile('some', 'OLD', 'path', 'index.js')}" hook pre-tool-use`)
    const result = await runDoctor(tmpDir, { selfTest: passingSelfTest, configDir, ...noVersionCheck })
    expect(result.checks.find((c) => c.id === 'install-receipt')?.level).toBe('warn')
    expect(result.checks.find((c) => c.id === 'install-receipt')?.message).toContain('does not match')
  })
})

describe('runDoctor — legacy (pre-0.2.0) bare hook command', () => {
  it('warns that the command is PATH-dependent, even if it currently works', async () => {
    writeSettingsLocal('velar hook pre-tool-use')
    writeMatchingReceipt('velar hook pre-tool-use')
    const result = await runDoctor(tmpDir, { selfTest: passingSelfTest, configDir, ...noVersionCheck })
    expect(result.ok).toBe(true) // a warning alone doesn't fail doctor
    const check = result.checks.find((c) => c.id === 'hook-command-form')
    expect(check?.level).toBe('warn')
    expect(check?.message).toContain('velar init')
  })
})

describe('runDoctor — hook matcher drift (2026-08-01)', () => {
  it('passes when the matcher is exactly `.*`', async () => {
    const vendoredPath = realFile('home', 'user', '.velar', 'vendor', '0.2.0', 'node_modules', '@usevelar', 'cli', 'dist', 'index.js')
    const cmd = `"${NODE}" "${vendoredPath}" hook pre-tool-use`
    writeSettingsLocalWithMatcher(cmd, '.*')
    writeMatchingReceipt(cmd)
    const result = await runDoctor(tmpDir, { selfTest: passingSelfTest, configDir, ...noVersionCheck })
    expect(result.checks.find((c) => c.id === 'hook-matcher-coverage')?.level).toBe('pass')
    expect(result.ok).toBe(true)
  })

  it('warns (but does not fail doctor outright) when the matcher has been narrowed to a subset of tools', async () => {
    const vendoredPath = realFile('home', 'user', '.velar', 'vendor', '0.2.0', 'node_modules', '@usevelar', 'cli', 'dist', 'index.js')
    const cmd = `"${NODE}" "${vendoredPath}" hook pre-tool-use`
    writeSettingsLocalWithMatcher(cmd, 'Bash')
    writeMatchingReceipt(cmd)
    const result = await runDoctor(tmpDir, { selfTest: passingSelfTest, configDir, ...noVersionCheck })
    const check = result.checks.find((c) => c.id === 'hook-matcher-coverage')
    expect(check?.level).toBe('warn')
    expect(check?.message).toContain('Bash')
    expect(result.ok).toBe(true) // still just a warn, same policy as other drift warnings
  })
})

describe('runDoctor — legacy shared settings.json location', () => {
  it('warns that the hook is registered in the old shared-settings location', async () => {
    writeLegacySettings(`"${NODE}" "${realFile('some', 'path', 'index.js')}" hook pre-tool-use`)
    const result = await runDoctor(tmpDir, { selfTest: passingSelfTest, configDir, ...noVersionCheck })
    expect(result.checks.find((c) => c.id === 'settings-exists')?.level).toBe('warn')
    expect(result.checks.find((c) => c.id === 'settings-exists')?.message).toContain('legacy')
  })
})

describe('runDoctor — login state', () => {
  it('warns when not logged in, but does not fail', async () => {
    writeSettingsLocal('velar hook pre-tool-use')
    writeMatchingReceipt('velar hook pre-tool-use')
    const result = await runDoctor(tmpDir, { selfTest: passingSelfTest, configDir, ...noVersionCheck })
    expect(result.checks.find((c) => c.id === 'login-state')?.level).toBe('warn')
    expect(result.ok).toBe(true)
  })

  it('passes when a config.json is present', async () => {
    fs.mkdirSync(configDir, { recursive: true })
    fs.writeFileSync(path.join(configDir, 'config.json'), JSON.stringify({ token: 'vlr_x', orgId: 'org_x' }))
    writeSettingsLocal('velar hook pre-tool-use')
    writeMatchingReceipt('velar hook pre-tool-use')
    const result = await runDoctor(tmpDir, { selfTest: passingSelfTest, configDir, ...noVersionCheck })
    expect(result.checks.find((c) => c.id === 'login-state')?.level).toBe('pass')
  })
})

describe('runDoctor — real self-test integration (no injected stub)', () => {
  it('actually spawns the registered command, fingerprint-verified, and detects a working hook', async () => {
    const vendorRoot = path.join(tmpDir, 'real-vendor-root')
    fs.mkdirSync(vendorRoot, { recursive: true })
    const entryPath = path.join(vendorRoot, 'index.js')
    fs.writeFileSync(entryPath, 'process.exit(0)\n')
    const fingerprint = fingerprintFile(entryPath)

    const command = `"${process.execPath}" "${entryPath}" hook pre-tool-use`
    writeSettingsLocal(command)
    writeMatchingReceipt(command, {
      vendorRoot,
      vendorEntryPath: entryPath,
      vendorEntryFingerprint: fingerprint,
      hookExecutable: process.execPath,
      hookArgs: [entryPath],
    })

    const result = await runDoctor(tmpDir, { configDir, ...noVersionCheck })
    // 'pass' vs 'warn' here is purely a function of wall-clock spawn timing
    // (SLOW_HOOK_THRESHOLD_MS), which a real subprocess spawn under CI load
    // cannot be asserted on deterministically — assert what actually
    // matters instead: it ran successfully (not 'fail'), with no trust error.
    const check = result.checks.find((c) => c.id === 'hook-executes')
    expect(check?.level).not.toBe('fail')
    expect(check?.message).not.toContain('fingerprint')
    expect(result.ok).toBe(true)
  })
})

describe('runDoctor — version-currency check (2026-08-01)', () => {
  function setUpWithVersion(cliVersion: string) {
    const vendoredPath = realFile('home', 'user', '.velar', 'vendor', cliVersion, 'node_modules', '@usevelar', 'cli', 'dist', 'index.js')
    const cmd = `"${NODE}" "${vendoredPath}" hook pre-tool-use`
    writeSettingsLocal(cmd)
    writeMatchingReceipt(cmd, { cliVersion })
  }

  function fakeRegistryFetch(response: { version: string; securityAdvisory?: string } | null): VersionCheckFetchFn {
    return async () => {
      if (!response) return { ok: false, json: async () => ({}) }
      return {
        ok: true,
        json: async () => ({ version: response.version, velar: response.securityAdvisory ? { securityAdvisory: response.securityAdvisory } : undefined }),
      }
    }
  }

  it('passes when the installed version matches the latest published version', async () => {
    setUpWithVersion('0.3.0')
    const result = await runDoctor(tmpDir, {
      selfTest: passingSelfTest,
      configDir,
      versionFetchImpl: fakeRegistryFetch({ version: '0.3.0' }),
    })
    const check = result.checks.find((c) => c.id === 'version-currency')
    expect(check?.level).toBe('pass')
  })

  it('warns with upgrade instructions when a newer non-security version is available', async () => {
    setUpWithVersion('0.2.0')
    const result = await runDoctor(tmpDir, {
      selfTest: passingSelfTest,
      configDir,
      versionFetchImpl: fakeRegistryFetch({ version: '0.3.0' }),
    })
    const check = result.checks.find((c) => c.id === 'version-currency')
    expect(check?.level).toBe('warn')
    expect(check?.message).toContain('npx @usevelar/cli@latest init')
    expect(check?.message).not.toContain('SECURITY')
    expect(result.ok).toBe(true) // an available update alone never fails doctor
  })

  it('shows a stronger security-flagged message when the latest version has a security advisory', async () => {
    setUpWithVersion('0.2.0')
    const result = await runDoctor(tmpDir, {
      selfTest: passingSelfTest,
      configDir,
      versionFetchImpl: fakeRegistryFetch({ version: '0.3.0', securityAdvisory: 'Fixes a silent default-allow gap.' }),
    })
    const check = result.checks.find((c) => c.id === 'version-currency')
    expect(check?.level).toBe('warn')
    expect(check?.message).toContain('SECURITY UPDATE AVAILABLE')
    expect(check?.message).toContain('Fixes a silent default-allow gap.')
  })

  it('degrades to a soft warn (not fail) when the registry is unreachable', async () => {
    setUpWithVersion('0.2.0')
    const result = await runDoctor(tmpDir, {
      selfTest: passingSelfTest,
      configDir,
      versionFetchImpl: fakeRegistryFetch(null),
    })
    const check = result.checks.find((c) => c.id === 'version-currency')
    expect(check?.level).toBe('warn')
    expect(check?.message).toContain('Could not check')
    expect(result.ok).toBe(true)
  })

  it('is skipped entirely (no check pushed) when checkVersion is false', async () => {
    setUpWithVersion('0.2.0')
    let called = false
    const result = await runDoctor(tmpDir, {
      selfTest: passingSelfTest,
      configDir,
      checkVersion: false,
      versionFetchImpl: async () => {
        called = true
        return { ok: true, json: async () => ({ version: '0.3.0' }) }
      },
    })
    expect(called).toBe(false)
    expect(result.checks.find((c) => c.id === 'version-currency')).toBeUndefined()
  })

  it('is skipped when there is no install receipt (nothing to compare)', async () => {
    writeSettingsLocal(`"${NODE}" "${realFile('some', 'path', 'index.js')}" hook pre-tool-use`)
    // deliberately no receipt written
    const result = await runDoctor(tmpDir, {
      selfTest: passingSelfTest,
      configDir,
      versionFetchImpl: fakeRegistryFetch({ version: '0.3.0' }),
    })
    expect(result.checks.find((c) => c.id === 'version-currency')).toBeUndefined()
  })
})

describe('runDoctor — local-activity check (2026-09-05)', () => {
  it('reports zero activity with a neutral pass, not a warn, when there is no event history yet', async () => {
    writeSettingsLocal(`"${NODE}" "${realFile('some', 'path', 'index.js')}" hook pre-tool-use`)
    writeMatchingReceipt(`"${NODE}" "${realFile('some', 'path', 'index.js')}" hook pre-tool-use`)
    const result = await runDoctor(tmpDir, { selfTest: passingSelfTest, configDir, ...noVersionCheck })
    const check = result.checks.find((c) => c.id === 'local-activity')
    expect(check?.level).toBe('pass')
    expect(check?.message).toContain('No local event history yet')
  })

  it('summarizes critical decisions (asked a person vs stopped without asking) from .velar/events.jsonl, without touching cloud reporting', async () => {
    writeSettingsLocal(`"${NODE}" "${realFile('some', 'path', 'index.js')}" hook pre-tool-use`)
    writeMatchingReceipt(`"${NODE}" "${realFile('some', 'path', 'index.js')}" hook pre-tool-use`)
    const velarDir = path.join(tmpDir, '.velar')
    fs.mkdirSync(velarDir, { recursive: true })
    const now = new Date()
    fs.writeFileSync(
      path.join(velarDir, 'events.jsonl'),
      [
        { timestamp: now.toISOString(), riskLevel: 'critical', decision: 'blocked', approvalMethod: 'none' },
        { timestamp: now.toISOString(), riskLevel: 'critical', decision: 'approved', approvalMethod: 'terminal' },
      ].map((e) => JSON.stringify(e)).join('\n') + '\n',
      'utf8',
    )
    const result = await runDoctor(tmpDir, { selfTest: passingSelfTest, configDir, ...noVersionCheck })
    const check = result.checks.find((c) => c.id === 'local-activity')
    expect(check?.level).toBe('pass')
    expect(check?.message).toContain('not proof the agent stopped')
    expect(check?.message).toContain('last 24h 2 judged critical (1 stopped without asking, 1 asked a person (older versions))')
    expect(check?.message).not.toMatch(/asked for approval/)
  })
})

describe('runDoctor — records for the dashboard (2026-12-27)', () => {
  // The words for each case: report-queue-check.test.ts.
  const check = async (language: 'ja' | 'en' = 'en') => (await runDoctor(tmpDir, { selfTest: passingSelfTest, configDir, language, ...noVersionCheck })).checks.find((c) => c.id === 'report-queue')

  it('says how many wait and how many the server refused', async () => {
    writeSettingsLocal(`"${NODE}" "${realFile('some', 'path', 'index.js')}" hook pre-tool-use`)
    writeMatchingReceipt(`"${NODE}" "${realFile('some', 'path', 'index.js')}" hook pre-tool-use`)
    expect(await check()).toEqual({ id: 'report-queue', level: 'pass', message: 'Records for the dashboard: 0 waiting to be sent, 0 removed because the server refused them (400), 0 discarded because more than 1000 were waiting.' })

    const queue = path.join(tmpDir, '.velar', 'queue')
    fs.mkdirSync(queue, { recursive: true })
    fs.writeFileSync(path.join(queue, 'pending.jsonl'), '{"actionId":"w1"}\n{"actionId":"w2"}\n{"actionId":"w3"}\n')
    fs.writeFileSync(path.join(queue, 'refused.jsonl'), '{"actionId":"a","at":"2026-12-27T01:00:00.000Z"}\n{"actionId":"b","at":"2026-12-27T02:00:00.000Z"}\n')
    const found = await check()
    expect(found?.level).toBe('warn')
    expect(found?.message).toContain('3 waiting to be sent, 2 removed because the server refused them (400), 0 discarded because more than 1000 were waiting.')
    expect(found?.message).toContain('the last one at 2026-12-27T02:00:00.000Z')
    expect((await check('ja'))?.message).toContain('送り待ち 3 件')
  })
})

describe('runDoctor — hook launch paths (SECURITY_HARDENING #17)', () => {
  function writeFullSettings(pre: Record<string, unknown>, postCommand?: string) {
    fs.mkdirSync(path.join(tmpDir, '.claude'), { recursive: true })
    const hooks: Record<string, unknown> = { PreToolUse: [{ matcher: '.*', hooks: [pre] }] }
    if (postCommand) hooks.PostToolUse = [{ matcher: 'Bash|PowerShell', hooks: [{ type: 'command', command: postCommand }] }]
    fs.writeFileSync(path.join(tmpDir, '.claude', 'settings.local.json'), JSON.stringify({ hooks }))
  }
  const guarded = (node: string, cli: string) => `"${node}" "${cli}" hook pre-tool-use || { c=$?; [ $c -eq 2 ] || echo "x" >&2; exit 2; }`
  const missingNode = () => path.join(tmpDir, 'gone', '.nvm', 'versions', 'node', 'v0.0.0', 'bin', 'node')

  it('fails, and says to run velar init again in this environment, when the node in the hook command does not exist', async () => {
    const cli = realFile('vendor', 'node_modules', '@usevelar', 'cli', 'dist', 'index.js')
    const cmd = guarded(missingNode(), cli)
    writeFullSettings({ type: 'command', command: cmd, onFailure: 'block' })
    writeMatchingReceipt(cmd)
    const result = await runDoctor(tmpDir, { selfTest: passingSelfTest, configDir, ...noVersionCheck })
    const check = result.checks.find((c) => c.id === 'hook-launch-paths')
    expect(check?.level).toBe('fail')
    expect(check?.message).toContain(missingNode())
    expect(check?.message).toMatch(/velar init.*again in this environment/)
    expect(result.ok).toBe(false)
  })

  it('fails when the CLI in the hook command does not exist', async () => {
    const cmd = guarded(NODE, path.join(tmpDir, 'gone', 'index.js'))
    writeFullSettings({ type: 'command', command: cmd, onFailure: 'block' })
    const result = await runDoctor(tmpDir, { selfTest: passingSelfTest, configDir, ...noVersionCheck })
    expect(result.checks.find((c) => c.id === 'hook-launch-paths')?.level).toBe('fail')
    expect(result.ok).toBe(false)
  })

  it('passes the path check and the guard check for a guarded, onFailure: "block" hook with real paths', async () => {
    const cmd = guarded(NODE, realFile('vendor', 'node_modules', '@usevelar', 'cli', 'dist', 'index.js'))
    writeFullSettings({ type: 'command', command: cmd, onFailure: 'block' })
    writeMatchingReceipt(cmd)
    const result = await runDoctor(tmpDir, { selfTest: passingSelfTest, configDir, ...noVersionCheck })
    expect(result.checks.find((c) => c.id === 'hook-launch-paths')?.level).toBe('pass')
    expect(result.checks.find((c) => c.id === 'hook-launch-guard')?.level).toBe('pass')
  })

  it('warns that a 0.4.x hook (no guard, no onFailure) lets the operation run if it cannot start', async () => {
    const cmd = `"${NODE}" "${realFile('vendor', 'index.js')}" hook pre-tool-use`
    writeFullSettings({ type: 'command', command: cmd })
    const result = await runDoctor(tmpDir, { selfTest: passingSelfTest, configDir, ...noVersionCheck })
    const check = result.checks.find((c) => c.id === 'hook-launch-guard')
    expect(check?.level).toBe('warn')
    expect(check?.message).toContain('velar init')
  })

  it('also fails on a broken record-only PostToolUse hook (it does not stop work, but doctor reports it)', async () => {
    const cli = realFile('vendor', 'node_modules', '@usevelar', 'cli', 'dist', 'index.js')
    const cmd = guarded(NODE, cli)
    writeFullSettings({ type: 'command', command: cmd, onFailure: 'block' }, `"${missingNode()}" "${cli}" hook post-tool-use`)
    writeMatchingReceipt(cmd)
    const result = await runDoctor(tmpDir, { selfTest: passingSelfTest, configDir, ...noVersionCheck })
    expect(result.checks.find((c) => c.id === 'hook-launch-paths')?.level).toBe('pass')
    const post = result.checks.find((c) => c.id === 'post-hook-launch-paths')
    expect(post?.level).toBe('fail')
    expect(post?.message).toContain('velar init')
  })
})

describe('runDoctor — launch protection vs the Claude Code version (SECURITY_HARDENING #17 follow-up)', () => {
  function writePre(pre: Record<string, unknown>) {
    fs.mkdirSync(path.join(tmpDir, '.claude'), { recursive: true })
    fs.writeFileSync(path.join(tmpDir, '.claude', 'settings.local.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: '.*', hooks: [pre] }] } }))
  }
  const cli = () => realFile('vendor', 'node_modules', '@usevelar', 'cli', 'dist', 'index.js')
  const bashGuarded = () => `"${NODE}" "${cli()}" hook pre-tool-use || { c=$?; [ $c -eq 2 ] || echo "x" >&2; exit 2; }`
  const psGuarded = () => `& "${NODE}" "${cli()}" hook pre-tool-use; $c = $LASTEXITCODE; if ($c -eq 0) { exit 0 }; exit 2`
  async function doctor(version: string | null) {
    const r = await runDoctor(tmpDir, { selfTest: passingSelfTest, configDir, checkVersion: false, claudeCodeVersion: version })
    return { r, get: (id: string) => r.checks.find((c) => c.id === id) }
  }

  it('current Claude Code with both protections: passes and lists them', async () => {
    writePre({ type: 'command', command: bashGuarded(), onFailure: 'block' })
    const { get } = await doctor('2.1.353')
    expect(get('claude-code-version')?.level).toBe('pass')
    expect(get('hook-launch-guard')?.level).toBe('pass')
    expect(get('hook-launch-guard')?.message).toContain('exit 2 guard: on; onFailure: "block": on')
  })

  it('Claude Code older than 2.1.295: warns about the version; the guard alone passes', async () => {
    writePre({ type: 'command', command: bashGuarded() })
    const { get } = await doctor('2.1.294')
    expect(get('claude-code-version')?.level).toBe('warn')
    expect(get('claude-code-version')?.message).toContain('2.1.295')
    expect(get('hook-launch-guard')?.level).toBe('pass')
    expect(get('hook-launch-guard')?.message).toContain('exit 2 guard: on; onFailure: "block": off')
  })

  it('onFailure written but Claude Code is older: warns to re-run init', async () => {
    writePre({ type: 'command', command: bashGuarded(), onFailure: 'block' })
    const { get } = await doctor('2.1.200')
    expect(get('hook-launch-guard')?.level).toBe('warn')
    expect(get('hook-launch-guard')?.message).toContain('velar init')
  })

  it('Claude Code supports onFailure but it is missing: warns to re-run init', async () => {
    writePre({ type: 'command', command: bashGuarded() })
    const { get } = await doctor('2.1.300')
    expect(get('hook-launch-guard')?.level).toBe('warn')
    expect(get('hook-launch-guard')?.message).toContain('run `velar init` again to add it')
  })

  it('version unknown: warns that it could not read it; the guard alone passes', async () => {
    writePre({ type: 'command', command: bashGuarded() })
    const { get } = await doctor(null)
    expect(get('claude-code-version')?.level).toBe('warn')
    expect(get('claude-code-version')?.message).toContain('claude --version')
    expect(get('hook-launch-guard')?.level).toBe('pass')
  })

  it('no guard at all: warns, whatever the version', async () => {
    writePre({ type: 'command', command: `"${NODE}" "${cli()}" hook pre-tool-use` })
    const { get } = await doctor('2.1.353')
    expect(get('hook-launch-guard')?.level).toBe('warn')
    expect(get('hook-launch-guard')?.message).toContain('exit 2 guard: off')
  })

  it('PowerShell hook on Claude Code before 2.1.309: fails (fail-open without Git for Windows)', async () => {
    writePre({ type: 'command', command: psGuarded(), onFailure: 'block', shell: 'powershell' })
    const { r, get } = await doctor('2.1.300')
    expect(get('powershell-hook-blocks')?.level).toBe('fail')
    expect(get('powershell-hook-blocks')?.message).toContain('2.1.309')
    expect(r.ok).toBe(false)
  })

  it('PowerShell hook, 2.1.309+: no PowerShell finding; unknown version: warn', async () => {
    writePre({ type: 'command', command: psGuarded(), onFailure: 'block', shell: 'powershell' })
    expect((await doctor('2.1.309')).get('powershell-hook-blocks')).toBeUndefined()
    writePre({ type: 'command', command: psGuarded() })
    expect((await doctor(null)).get('powershell-hook-blocks')?.level).toBe('warn')
  })

  it('a bash-form hook never gets the PowerShell finding', async () => {
    writePre({ type: 'command', command: bashGuarded() })
    expect((await doctor('2.1.100')).get('powershell-hook-blocks')).toBeUndefined()
  })
})
