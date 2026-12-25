/**
 * Moving from the old package name @velar-dev/cli (≤ 0.4.7) to @usevelar/cli.
 *
 * The project files are written in exactly the shape the PUBLISHED 0.4.7
 * writes (checked 2026-12-21 by running npm's @velar-dev/cli@0.4.7 in a
 * throwaway project with a throwaway HOME): a vendored copy at
 * `<home>/.velar/vendor/0.4.7/node_modules/@velar-dev/cli/dist/index.js`, the
 * Claude Code hook `"<node>" "<that path>" hook pre-tool-use` in
 * .claude/settings.local.json, and the Codex hook `… hook codex-pre-tool-use`
 * in .codex/hooks.json. 0.4.7 had no Cursor support; Cursor hooks with the old
 * path come from unreleased builds and are covered too.
 *
 * Then the NEW code runs: init / codex-init / cursor-init must replace the old
 * hook, doctor must say the project still uses the old package, and uninstall
 * must remove a hook of either name. Old vendored copies are never deleted
 * (another project may still run them).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runInit } from '../src/settings-merge'
import { runCodexInit } from '../src/codex-hooks-merge'
import { runCursorInit, isVelarCursorEntry } from '../src/cursor-hooks-merge'
import { runUninstall } from '../src/uninstall'
import { runDoctor } from '../src/doctor'
import { findLegacyHookFiles, findLegacyVendorDirs, legacyPackageChecks, legacyReplacedNotice } from '../src/legacy-package'
import { CLI_PACKAGE, LEGACY_CLI_PACKAGE } from '../src/package-name'

let root: string
let proj: string
let home: string
let vendorBaseDir: string
let vendorCliRoot: string
let oldEntry: string

const NODE = process.execPath

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-legacy-'))
  proj = path.join(root, 'proj')
  home = path.join(root, 'home')
  vendorBaseDir = path.join(home, '.velar', 'vendor')
  fs.mkdirSync(proj, { recursive: true })
  // The old vendored copy, as 0.4.7 lays it out.
  const oldPkg = path.join(vendorBaseDir, '0.4.7', 'node_modules', '@velar-dev', 'cli')
  fs.mkdirSync(path.join(oldPkg, 'dist'), { recursive: true })
  fs.writeFileSync(path.join(oldPkg, 'package.json'), JSON.stringify({ name: '@velar-dev/cli', version: '0.4.7' }))
  oldEntry = path.join(oldPkg, 'dist', 'index.js')
  fs.writeFileSync(oldEntry, '// old 0.4.7 entry\n')
  // The new CLI being installed.
  vendorCliRoot = path.join(root, 'new-cli')
  fs.mkdirSync(path.join(vendorCliRoot, 'dist'), { recursive: true })
  fs.writeFileSync(path.join(vendorCliRoot, 'package.json'), JSON.stringify({ name: '@usevelar/cli', version: '0.5.0' }))
  fs.writeFileSync(path.join(vendorCliRoot, 'dist', 'index.js'), '// new entry\n')
})

afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

const oldClaudeCommand = () => `"${NODE}" "${oldEntry}" hook pre-tool-use`
const oldCodexCommand = () => `"${NODE}" "${oldEntry}" hook codex-pre-tool-use`

function writeOldClaude(extraHooks: object[] = []) {
  fs.mkdirSync(path.join(proj, '.claude'), { recursive: true })
  fs.writeFileSync(
    path.join(proj, '.claude', 'settings.local.json'),
    JSON.stringify({ permissions: { allow: ['Bash(npm test)'] }, hooks: { PreToolUse: [{ matcher: '.*', hooks: [{ type: 'command', command: oldClaudeCommand() }] }, ...extraHooks] } }, null, 2),
  )
}

function writeOldCodex() {
  fs.mkdirSync(path.join(proj, '.codex'), { recursive: true })
  fs.writeFileSync(
    path.join(proj, '.codex', 'hooks.json'),
    JSON.stringify({ hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: oldCodexCommand(), commandWindows: oldCodexCommand(), timeoutSec: 15 }] }] } }, null, 2),
  )
}

const allCommands = (file: string): string[] => {
  const j = JSON.parse(fs.readFileSync(path.join(proj, file), 'utf8'))
  const out: string[] = []
  const walk = (o: unknown) => {
    if (Array.isArray(o)) o.forEach(walk)
    else if (o && typeof o === 'object') {
      for (const [k, v] of Object.entries(o)) {
        if ((k === 'command' || k === 'commandWindows') && typeof v === 'string') out.push(v)
        else walk(v)
      }
    }
  }
  walk(j)
  return out
}

describe('detection', () => {
  it('finds the old package in Claude Code and Codex hook files, and the old vendored copy', () => {
    writeOldClaude()
    writeOldCodex()
    expect(findLegacyHookFiles(proj)).toEqual(['.claude/settings.local.json', '.codex/hooks.json'])
    expect(findLegacyVendorDirs(vendorBaseDir)).toEqual([path.join(vendorBaseDir, '0.4.7')])
  })
  it('a project already on the new package is not flagged', () => {
    runInit(proj, { vendorBaseDir, vendorCliRoot })
    expect(findLegacyHookFiles(proj)).toEqual([])
  })
})

describe('init replaces the old hook', () => {
  it('Claude Code: the old command is replaced in place, nothing duplicated, the user\'s other settings kept', () => {
    const userHook = { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo my-own-hook' }] }
    writeOldClaude([userHook])
    const before = findLegacyHookFiles(proj)
    const r = runInit(proj, { vendorBaseDir, vendorCliRoot })
    expect(r.upgraded).toBe(true)
    const cmds = allCommands('.claude/settings.local.json')
    expect(cmds.filter((c) => c.includes('hook pre-tool-use'))).toHaveLength(1)
    expect(cmds.some((c) => c.includes('@usevelar') && c.includes('hook pre-tool-use'))).toBe(true)
    expect(cmds.some((c) => c.includes('@velar-dev'))).toBe(false)
    expect(cmds).toContain('echo my-own-hook')
    const settings = JSON.parse(fs.readFileSync(path.join(proj, '.claude', 'settings.local.json'), 'utf8'))
    expect(settings.permissions).toEqual({ allow: ['Bash(npm test)'] })
    // The new vendored copy lives under the new scope; the old one is left alone.
    expect(r.vendorEntryPath).toMatch(/node_modules[\\/]@usevelar[\\/]cli[\\/]dist[\\/]index\.js$/)
    expect(fs.existsSync(oldEntry)).toBe(true)
    const notice = legacyReplacedNotice(before, proj)
    expect(notice).toContain(LEGACY_CLI_PACKAGE)
    expect(notice).toContain(CLI_PACKAGE)
    expect(notice).toContain('.claude/settings.local.json')
  })

  it('Codex: codex-init replaces the old command (and commandWindows)', () => {
    writeOldCodex()
    const before = findLegacyHookFiles(proj)
    runCodexInit(proj, { vendorBaseDir, vendorCliRoot, codexVersion: '0.179.0' })
    const cmds = allCommands('.codex/hooks.json')
    expect(cmds.length).toBeGreaterThan(0)
    expect(cmds.every((c) => !c.includes('@velar-dev'))).toBe(true)
    expect(cmds.every((c) => c.includes('@usevelar'))).toBe(true)
    expect(legacyReplacedNotice(before, proj)).toContain('.codex/hooks.json')
  })

  it('Cursor: an entry with the old path is recognised as Velar\'s and replaced', () => {
    const oldCursor = `"${NODE}" "${oldEntry}" hook cursor preToolUse`
    expect(isVelarCursorEntry({ command: oldCursor })).toBe(true)
    fs.mkdirSync(path.join(proj, '.cursor'), { recursive: true })
    fs.writeFileSync(path.join(proj, '.cursor', 'hooks.json'), JSON.stringify({ version: 1, hooks: { preToolUse: [{ command: oldCursor, failClosed: true }] } }))
    runCursorInit('project', { cwd: proj, homeDir: home, vendorBaseDir, vendorCliRoot })
    const cmds = allCommands('.cursor/hooks.json')
    expect(cmds.some((c) => c.includes('@velar-dev'))).toBe(false)
    expect(cmds.filter((c) => c.includes('hook cursor preToolUse'))).toHaveLength(1)
  })

  it('running init twice after the switch reports "already installed", not another replacement', () => {
    writeOldClaude()
    runInit(proj, { vendorBaseDir, vendorCliRoot })
    const before = findLegacyHookFiles(proj)
    expect(before).toEqual([])
    expect(runInit(proj, { vendorBaseDir, vendorCliRoot }).alreadyInstalled).toBe(true)
    expect(legacyReplacedNotice(before, proj)).toBeNull()
  })
})

describe('doctor', () => {
  const doctor = () =>
    runDoctor(proj, {
      selfTest: () => ({ ok: true, checks: [] }) as never,
      checkVersion: false,
      claudeCodeVersion: '2.1.353',
      vendorBaseDir,
    })

  it('warns, in English and Japanese, while a hook still runs the old package, and names the command to switch', async () => {
    writeOldClaude()
    writeOldCodex()
    const r = await doctor()
    const c = r.checks.find((x) => x.id === 'legacy-package')!
    expect(c.level).toBe('warn')
    expect(c.message).toContain('@velar-dev/cli')
    expect(c.message).toContain('npx @usevelar/cli@latest init')
    expect(c.message).toContain('.claude/settings.local.json, .codex/hooks.json')
    expect(c.message).toContain('旧パッケージ')
    expect(c.message).toContain(path.join(vendorBaseDir))
    // The old hook is still a self-contained vendored command, not a "pre-0.2.0 bare velar" one.
    expect(r.checks.find((x) => x.id === 'hook-command-form')?.level).toBe('pass')
  })

  it('after init: no warning; the leftover old vendored copy is only mentioned', async () => {
    writeOldClaude()
    runInit(proj, { vendorBaseDir, vendorCliRoot })
    const c = (await doctor()).checks.find((x) => x.id === 'legacy-package')!
    expect(c.level).toBe('pass')
    expect(c.message).toContain('0.4.7')
  })

  it('a project that never used the old package gets no legacy check at all', () => {
    fs.rmSync(path.join(vendorBaseDir, '0.4.7'), { recursive: true, force: true })
    runInit(proj, { vendorBaseDir, vendorCliRoot })
    expect(legacyPackageChecks(proj, vendorBaseDir)).toEqual([])
  })
})

describe('uninstall removes a hook of either name', () => {
  it('old Claude Code and Codex hooks (never re-initialised) are removed', () => {
    writeOldClaude()
    writeOldCodex()
    const r = runUninstall(proj)
    expect(r.removedFromLocalSettings).toBe(true)
    expect(r.removedFromCodexHooks).toBe(true)
    expect(findLegacyHookFiles(proj)).toEqual([])
    // Velar never deletes vendored copies: other projects may still point at them.
    expect(fs.existsSync(oldEntry)).toBe(true)
  })

  it('after switching, the new hooks are removed too', () => {
    writeOldClaude()
    writeOldCodex()
    runInit(proj, { vendorBaseDir, vendorCliRoot })
    runCodexInit(proj, { vendorBaseDir, vendorCliRoot, codexVersion: '0.179.0' })
    const r = runUninstall(proj)
    expect(r.removedFromLocalSettings).toBe(true)
    expect(r.removedFromCodexHooks).toBe(true)
    expect(fs.existsSync(path.join(proj, '.claude', 'settings.local.json')) ? allCommands('.claude/settings.local.json') : []).toEqual([])
  })
})
