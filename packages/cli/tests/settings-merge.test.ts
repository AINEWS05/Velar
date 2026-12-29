import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runInit, VELAR_HOOK_COMMAND, isVelarHookCommand } from '../src/settings-merge'
import { readInstallReceipt } from '../src/install-receipt'

let tmpDir: string
let vendorBaseDir: string
let vendorCliRoot: string

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-cli-test-'))
  vendorBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-cli-test-vendor-'))

  // A minimal, self-contained fake @usevelar/cli install (no runtime deps)
  // so these tests never depend on `pnpm build` having produced a real
  // packages/cli/dist beforehand.
  vendorCliRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-cli-test-fake-cli-'))
  fs.mkdirSync(path.join(vendorCliRoot, 'dist'), { recursive: true })
  fs.writeFileSync(
    path.join(vendorCliRoot, 'package.json'),
    JSON.stringify({ name: '@usevelar/cli', version: '0.0.0-test' }),
  )
  fs.writeFileSync(path.join(vendorCliRoot, 'dist', 'index.js'), '// fake cli entry for settings-merge tests\n')
})

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
  fs.rmSync(vendorBaseDir, { recursive: true, force: true })
  fs.rmSync(vendorCliRoot, { recursive: true, force: true })
})

function settingsPath() {
  return path.join(tmpDir, '.claude', 'settings.local.json')
}

function legacySettingsPath() {
  return path.join(tmpDir, '.claude', 'settings.json')
}

function init(dir: string = tmpDir) {
  return runInit(dir, { vendorBaseDir, vendorCliRoot })
}

describe('runInit — creating settings.local.json', () => {
  it('creates .claude/settings.local.json with an absolute, vendored Velar hook command when none existed', () => {
    const result = init()
    expect(result.created).toBe(true)
    expect(result.alreadyInstalled).toBe(false)
    expect(result.upgraded).toBe(false)
    expect(fs.existsSync(settingsPath())).toBe(true)

    const written = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'))
    expect(written.hooks.PreToolUse).toHaveLength(1)
    const command: string = written.hooks.PreToolUse[0].hooks[0].command
    expect(command).toBe(result.hookCommand)
    expect(command).toContain('hook pre-tool-use')
    expect(isVelarHookCommand(command)).toBe(true)
    // Must NOT be the bare, PATH-dependent legacy command — that's the P0-1 bug.
    expect(command).not.toBe(VELAR_HOOK_COMMAND)
    // Must reference the vendored entry point by absolute path, not `velar`.
    expect(command).toContain(result.vendorEntryPath)
    expect(fs.existsSync(result.vendorEntryPath)).toBe(true)
  })

  it('never writes to the shared .claude/settings.json (machine-specific path must not be committed)', () => {
    init()
    expect(fs.existsSync(legacySettingsPath())).toBe(false)
  })

  it('creates the .velar directory', () => {
    const result = init()
    expect(fs.existsSync(result.velarDir)).toBe(true)
  })

  it('does not create a backup file when there was nothing to back up', () => {
    const result = init()
    expect(result.backupPath).toBeUndefined()
  })

  it('writes an install receipt matching the written hook command', () => {
    const result = init()
    expect(fs.existsSync(result.receiptPath)).toBe(true)

    const receipt = readInstallReceipt(result.velarDir)
    expect(receipt).not.toBeNull()
    expect(receipt!.hookCommand).toBe(result.hookCommand)
    expect(receipt!.vendorEntryPath).toBe(result.vendorEntryPath)
    expect(receipt!.settingsPath).toBe(result.settingsPath)
    expect(receipt!.vendorEntryFingerprint).toMatch(/^[0-9a-f]{64}$/)
    expect(receipt!.hookArgs).toContain(result.vendorEntryPath)
  })
})

describe('runInit — merging with existing settings.local.json', () => {
  it('preserves unrelated top-level keys and existing hook types', () => {
    fs.mkdirSync(path.join(tmpDir, '.claude'), { recursive: true })
    const existing = {
      model: 'opus',
      permissions: { allow: ['Bash(git *)'] },
      hooks: {
        PostToolUse: [{ matcher: '.*', hooks: [{ type: 'command', command: 'some-other-tool' }] }],
        PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'existing-guard' }] }],
      },
    }
    fs.writeFileSync(settingsPath(), JSON.stringify(existing, null, 2))

    const result = init()
    expect(result.created).toBe(false)
    expect(result.alreadyInstalled).toBe(false)

    const written = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'))
    expect(written.model).toBe('opus')
    expect(written.permissions).toEqual({ allow: ['Bash(git *)'] })
    // The user's own PostToolUse group is untouched; Velar's observation-only post hook (ask evidence) is appended after it.
    expect(written.hooks.PostToolUse[0]).toEqual(existing.hooks.PostToolUse[0])
    expect(written.hooks.PostToolUse).toHaveLength(2)
    expect(written.hooks.PostToolUse[1]).toMatchObject({ matcher: 'Bash|PowerShell' })
    expect(written.hooks.PostToolUse[1].hooks[0].command).toMatch(/hook post-tool-use$/)
    expect(written.hooks.PostToolUseFailure).toHaveLength(1)
    // Existing PreToolUse guard must still be present, plus our new entry.
    expect(written.hooks.PreToolUse).toHaveLength(2)
    expect(written.hooks.PreToolUse[0].hooks[0].command).toBe('existing-guard')
    expect(written.hooks.PreToolUse[1].hooks[0].command).toBe(result.hookCommand)
  })

  it('creates a timestamped backup of the pre-existing settings.local.json', () => {
    fs.mkdirSync(path.join(tmpDir, '.claude'), { recursive: true })
    const originalContent = JSON.stringify({ model: 'opus' }, null, 2)
    fs.writeFileSync(settingsPath(), originalContent)

    const result = init()
    expect(result.backupPath).toBeDefined()
    expect(path.basename(result.backupPath!)).toMatch(/^settings\.local\.json\.velar-backup-.+$/)
    expect(fs.readFileSync(result.backupPath!, 'utf8')).toBe(originalContent)
  })

  it('refuses to touch a settings.local.json that is not valid JSON', () => {
    fs.mkdirSync(path.join(tmpDir, '.claude'), { recursive: true })
    fs.writeFileSync(settingsPath(), '{ this is not valid json')

    expect(() => init()).toThrow()
    // Original broken file must be untouched.
    expect(fs.readFileSync(settingsPath(), 'utf8')).toBe('{ this is not valid json')
  })
})

describe('runInit — idempotency', () => {
  it('does not duplicate the Velar hook when run twice', () => {
    init()
    const second = init()

    expect(second.alreadyInstalled).toBe(true)
    expect(second.upgraded).toBe(false)

    const written = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'))
    expect(written.hooks.PreToolUse).toHaveLength(1)
  })

  it('does not create a second backup file on the idempotent second run', () => {
    init()
    const filesAfterFirst = fs.readdirSync(path.join(tmpDir, '.claude'))
    const second = init()
    const filesAfterSecond = fs.readdirSync(path.join(tmpDir, '.claude'))

    expect(second.backupPath).toBeUndefined()
    expect(filesAfterSecond).toEqual(filesAfterFirst)
  })

  it('remains idempotent even when the user has other PreToolUse groups installed', () => {
    fs.mkdirSync(path.join(tmpDir, '.claude'), { recursive: true })
    fs.writeFileSync(
      settingsPath(),
      JSON.stringify({
        hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'other-tool' }] }] },
      }),
    )
    init()
    const second = init()
    expect(second.alreadyInstalled).toBe(true)

    const written = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'))
    expect(written.hooks.PreToolUse).toHaveLength(2)
  })
})

describe('runInit — upgrading a stale Velar hook entry in settings.local.json', () => {
  it('rewrites a pre-0.2.0 bare "velar hook pre-tool-use" command in place, without duplicating', () => {
    fs.mkdirSync(path.join(tmpDir, '.claude'), { recursive: true })
    fs.writeFileSync(
      settingsPath(),
      JSON.stringify({
        hooks: { PreToolUse: [{ matcher: '.*', hooks: [{ type: 'command', command: VELAR_HOOK_COMMAND }] }] },
      }),
    )

    const result = init()
    expect(result.alreadyInstalled).toBe(false)
    expect(result.upgraded).toBe(true)
    expect(result.backupPath).toBeDefined()

    const written = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'))
    expect(written.hooks.PreToolUse).toHaveLength(1)
    expect(written.hooks.PreToolUse[0].hooks[0].command).toBe(result.hookCommand)
    expect(written.hooks.PreToolUse[0].hooks[0].command).not.toBe(VELAR_HOOK_COMMAND)
  })

  it('is idempotent after upgrading: a third run is a no-op', () => {
    fs.mkdirSync(path.join(tmpDir, '.claude'), { recursive: true })
    fs.writeFileSync(
      settingsPath(),
      JSON.stringify({
        hooks: { PreToolUse: [{ matcher: '.*', hooks: [{ type: 'command', command: VELAR_HOOK_COMMAND }] }] },
      }),
    )

    init() // upgrade
    const third = init()
    expect(third.alreadyInstalled).toBe(true)
    expect(third.upgraded).toBe(false)

    const written = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'))
    expect(written.hooks.PreToolUse).toHaveLength(1)
  })

  it('preserves the matcher and any sibling hook entries in the same group while upgrading', () => {
    fs.mkdirSync(path.join(tmpDir, '.claude'), { recursive: true })
    fs.writeFileSync(
      settingsPath(),
      JSON.stringify({
        hooks: {
          PreToolUse: [
            {
              matcher: '.*',
              hooks: [
                { type: 'command', command: 'unrelated-sibling-hook' },
                { type: 'command', command: VELAR_HOOK_COMMAND },
              ],
            },
          ],
        },
      }),
    )

    const result = init()
    const written = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'))
    expect(written.hooks.PreToolUse).toHaveLength(1)
    expect(written.hooks.PreToolUse[0].matcher).toBe('.*')
    expect(written.hooks.PreToolUse[0].hooks).toHaveLength(2)
    expect(written.hooks.PreToolUse[0].hooks[0].command).toBe('unrelated-sibling-hook')
    expect(written.hooks.PreToolUse[0].hooks[1].command).toBe(result.hookCommand)
  })
})

describe('runInit — migrating an entry out of the legacy shared settings.json', () => {
  it('removes the Velar entry from settings.json and installs into settings.local.json instead', () => {
    fs.mkdirSync(path.join(tmpDir, '.claude'), { recursive: true })
    fs.writeFileSync(
      legacySettingsPath(),
      JSON.stringify({
        model: 'opus',
        hooks: { PreToolUse: [{ matcher: '.*', hooks: [{ type: 'command', command: VELAR_HOOK_COMMAND }] }] },
      }),
    )

    const result = init()
    expect(result.migratedFromSharedSettings).toBe(true)
    expect(result.upgraded).toBe(true)

    const legacy = JSON.parse(fs.readFileSync(legacySettingsPath(), 'utf8'))
    expect(legacy.model).toBe('opus') // unrelated content preserved
    expect(legacy.hooks?.PreToolUse ?? []).toHaveLength(0)

    const local = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'))
    expect(local.hooks.PreToolUse).toHaveLength(1)
    expect(local.hooks.PreToolUse[0].hooks[0].command).toBe(result.hookCommand)
  })

  it('backs up the legacy settings.json before modifying it', () => {
    fs.mkdirSync(path.join(tmpDir, '.claude'), { recursive: true })
    const originalContent = JSON.stringify({
      hooks: { PreToolUse: [{ matcher: '.*', hooks: [{ type: 'command', command: VELAR_HOOK_COMMAND }] }] },
    })
    fs.writeFileSync(legacySettingsPath(), originalContent)

    init()
    const claudeFiles = fs.readdirSync(path.join(tmpDir, '.claude'))
    const legacyBackup = claudeFiles.find((f) => f.startsWith('settings.json.velar-backup-'))
    expect(legacyBackup).toBeDefined()
    expect(fs.readFileSync(path.join(tmpDir, '.claude', legacyBackup!), 'utf8')).toBe(originalContent)
  })

  it('preserves other PreToolUse hooks left behind in the legacy settings.json', () => {
    fs.mkdirSync(path.join(tmpDir, '.claude'), { recursive: true })
    fs.writeFileSync(
      legacySettingsPath(),
      JSON.stringify({
        hooks: {
          PreToolUse: [
            { matcher: 'Bash', hooks: [{ type: 'command', command: 'unrelated-tool' }] },
            { matcher: '.*', hooks: [{ type: 'command', command: VELAR_HOOK_COMMAND }] },
          ],
        },
      }),
    )

    init()
    const legacy = JSON.parse(fs.readFileSync(legacySettingsPath(), 'utf8'))
    expect(legacy.hooks.PreToolUse).toHaveLength(1)
    expect(legacy.hooks.PreToolUse[0].hooks[0].command).toBe('unrelated-tool')
  })

  it('is idempotent: a second run does not re-migrate or duplicate', () => {
    fs.mkdirSync(path.join(tmpDir, '.claude'), { recursive: true })
    fs.writeFileSync(
      legacySettingsPath(),
      JSON.stringify({
        hooks: { PreToolUse: [{ matcher: '.*', hooks: [{ type: 'command', command: VELAR_HOOK_COMMAND }] }] },
      }),
    )

    init()
    const second = init()
    expect(second.migratedFromSharedSettings).toBe(false)
    expect(second.alreadyInstalled).toBe(true)

    const local = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'))
    expect(local.hooks.PreToolUse).toHaveLength(1)
  })

  it('does not treat a legacy settings.json with no Velar entry as something to migrate', () => {
    fs.mkdirSync(path.join(tmpDir, '.claude'), { recursive: true })
    fs.writeFileSync(legacySettingsPath(), JSON.stringify({ model: 'opus' }))

    const result = init()
    expect(result.migratedFromSharedSettings).toBe(false)
    const legacy = JSON.parse(fs.readFileSync(legacySettingsPath(), 'utf8'))
    expect(legacy).toEqual({ model: 'opus' })
  })
})

const CURRENT_CC = '2.1.353'

describe('runInit — launch guard (SECURITY_HARDENING #17)', () => {
  function preHandler() {
    return JSON.parse(fs.readFileSync(settingsPath(), 'utf8')).hooks.PreToolUse[0].hooks[0]
  }
  function postHandler() {
    return JSON.parse(fs.readFileSync(settingsPath(), 'utf8')).hooks.PostToolUse[0].hooks[0]
  }

  it('POSIX: guarded bash command and onFailure: "block"; no shell field', () => {
    const result = runInit(tmpDir, { vendorBaseDir, vendorCliRoot, platform: 'linux', claudeCodeVersion: CURRENT_CC })
    const h = preHandler()
    expect(h.onFailure).toBe('block')
    expect(h.shell).toBeUndefined()
    expect(h.command).toMatch(/hook pre-tool-use \|\| \{ c=\$\?; \[ \$c -eq 2 \] \|\| if .*velar init.*" >&2; fi; exit 2; \}$/)
    expect(result.hookShell).toBe('bash')
  })

  it('Windows with Git Bash: the bash form, shell: "bash"', () => {
    runInit(tmpDir, { vendorBaseDir, vendorCliRoot, platform: 'win32', gitBashPath: 'C:\\Program Files\\Git\\bin\\bash.exe', claudeCodeVersion: CURRENT_CC })
    const h = preHandler()
    expect(h).toMatchObject({ onFailure: 'block', shell: 'bash' })
    expect(h.command).toContain('|| {')
    expect(postHandler()).toMatchObject({ shell: 'bash' })
  })

  it('Windows without Git Bash: the PowerShell form, shell: "powershell"', () => {
    runInit(tmpDir, { vendorBaseDir, vendorCliRoot, platform: 'win32', gitBashPath: null, claudeCodeVersion: CURRENT_CC })
    const h = preHandler()
    expect(h).toMatchObject({ onFailure: 'block', shell: 'powershell' })
    expect(h.command.startsWith('& "')).toBe(true)
    expect(h.command).toContain('$c = $LASTEXITCODE')
    expect(postHandler().command.startsWith('& "')).toBe(true)
  })

  it('the record-only PostToolUse hook has no guard and no onFailure (a failure must not stop work)', () => {
    runInit(tmpDir, { vendorBaseDir, vendorCliRoot, platform: 'linux', claudeCodeVersion: CURRENT_CC })
    const h = postHandler()
    expect(h.onFailure).toBeUndefined()
    expect(h.command).not.toContain('exit 2')
    expect(h.command.endsWith('hook post-tool-use')).toBe(true)
  })

  it('upgrades an unguarded 0.4.x entry in place (adds the guard and onFailure), without duplicating', () => {
    fs.mkdirSync(path.join(tmpDir, '.claude'), { recursive: true })
    const old = `"/old/node" "/old/velar/dist/index.js" hook pre-tool-use`
    fs.writeFileSync(settingsPath(), JSON.stringify({ hooks: { PreToolUse: [{ matcher: '.*', hooks: [{ type: 'command', command: old }] }] } }))
    const result = runInit(tmpDir, { vendorBaseDir, vendorCliRoot, platform: 'linux', claudeCodeVersion: CURRENT_CC })
    expect(result.upgraded).toBe(true)
    const written = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'))
    expect(written.hooks.PreToolUse).toHaveLength(1)
    expect(written.hooks.PreToolUse[0].hooks).toHaveLength(1)
    expect(written.hooks.PreToolUse[0].hooks[0]).toMatchObject({ onFailure: 'block', command: result.hookCommand })
  })

  it('an entry with the right command but without onFailure is upgraded, then the next run is a no-op', () => {
    const first = runInit(tmpDir, { vendorBaseDir, vendorCliRoot, platform: 'linux', claudeCodeVersion: CURRENT_CC })
    const written = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'))
    delete written.hooks.PreToolUse[0].hooks[0].onFailure
    fs.writeFileSync(settingsPath(), JSON.stringify(written))
    expect(runInit(tmpDir, { vendorBaseDir, vendorCliRoot, platform: 'linux', claudeCodeVersion: CURRENT_CC }).upgraded).toBe(true)
    expect(preHandler().onFailure).toBe('block')
    const third = runInit(tmpDir, { vendorBaseDir, vendorCliRoot, platform: 'linux', claudeCodeVersion: CURRENT_CC })
    expect(third.alreadyInstalled).toBe(true)
    expect(third.hookCommand).toBe(first.hookCommand)
  })
})

describe('runInit — fields gated by the Claude Code version (SECURITY_HARDENING #17 follow-up)', () => {
  function preHandler() {
    return JSON.parse(fs.readFileSync(settingsPath(), 'utf8')).hooks.PreToolUse[0].hooks[0]
  }
  function postHandler() {
    return JSON.parse(fs.readFileSync(settingsPath(), 'utf8')).hooks.PostToolUse[0].hooks[0]
  }
  const gitBash = 'C:\\Program Files\\Git\\bin\\bash.exe'

  it('2.1.295 (the first with onFailure): onFailure is written', () => {
    const r = runInit(tmpDir, { vendorBaseDir, vendorCliRoot, platform: 'linux', claudeCodeVersion: '2.1.295' })
    expect(preHandler().onFailure).toBe('block')
    expect(r.hookFields).toEqual({ onFailure: true, shellField: true })
    expect(r.claudeCodeVersion).toBe('2.1.295')
  })

  it('2.1.294: no onFailure, but the exit 2 guard is still in the command', () => {
    const r = runInit(tmpDir, { vendorBaseDir, vendorCliRoot, platform: 'linux', claudeCodeVersion: '2.1.294' })
    const h = preHandler()
    expect(h).not.toHaveProperty('onFailure')
    expect(h.command).toContain('exit 2; }')
    expect(r.hookFields.onFailure).toBe(false)
  })

  it('version unknown (claude --version failed): no onFailure and no shell, guard kept', () => {
    runInit(tmpDir, { vendorBaseDir, vendorCliRoot, platform: 'win32', gitBashPath: gitBash, claudeCodeVersion: null })
    const h = preHandler()
    expect(h).not.toHaveProperty('onFailure')
    expect(h).not.toHaveProperty('shell')
    expect(postHandler()).not.toHaveProperty('shell')
    expect(h.command).toContain('exit 2; }')
  })

  it('Windows, 2.1.81..2.1.294: shell is written, onFailure is not', () => {
    runInit(tmpDir, { vendorBaseDir, vendorCliRoot, platform: 'win32', gitBashPath: null, claudeCodeVersion: '2.1.81' })
    const h = preHandler()
    expect(h.shell).toBe('powershell')
    expect(h).not.toHaveProperty('onFailure')
    expect(postHandler().shell).toBe('powershell')
  })

  it('Windows, 2.1.80 (before shell existed): neither field', () => {
    runInit(tmpDir, { vendorBaseDir, vendorCliRoot, platform: 'win32', gitBashPath: gitBash, claudeCodeVersion: '2.1.80' })
    expect(preHandler()).not.toHaveProperty('shell')
    expect(preHandler()).not.toHaveProperty('onFailure')
  })

  it('re-running on an older Claude Code removes onFailure (and keeps keys the user added); the next run is a no-op', () => {
    runInit(tmpDir, { vendorBaseDir, vendorCliRoot, platform: 'linux', claudeCodeVersion: CURRENT_CC })
    const written = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'))
    written.hooks.PreToolUse[0].hooks[0].timeout = 30
    fs.writeFileSync(settingsPath(), JSON.stringify(written))
    const downgraded = runInit(tmpDir, { vendorBaseDir, vendorCliRoot, platform: 'linux', claudeCodeVersion: '2.1.290' })
    expect(downgraded.upgraded).toBe(true)
    expect(preHandler()).not.toHaveProperty('onFailure')
    expect(preHandler().timeout).toBe(30)
    expect(runInit(tmpDir, { vendorBaseDir, vendorCliRoot, platform: 'linux', claudeCodeVersion: '2.1.290' }).alreadyInstalled).toBe(true)
  })

  it('re-running after Claude Code is updated adds onFailure', () => {
    runInit(tmpDir, { vendorBaseDir, vendorCliRoot, platform: 'linux', claudeCodeVersion: null })
    expect(preHandler()).not.toHaveProperty('onFailure')
    expect(runInit(tmpDir, { vendorBaseDir, vendorCliRoot, platform: 'linux', claudeCodeVersion: '2.1.300' }).upgraded).toBe(true)
    expect(preHandler().onFailure).toBe('block')
  })
})
