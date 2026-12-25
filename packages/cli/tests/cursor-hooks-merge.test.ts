import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import {
  runCursorInit,
  runCursorUninstall,
  cursorHooksPath,
  readCursorReceipt,
  isVelarCursorEntry,
  CURSOR_HOOK_TIMEOUT_SEC,
} from '../src/cursor-hooks-merge'
import { runUninstall } from '../src/uninstall'
import { CURSOR_GATED_EVENTS } from '../src/adapters/cursor-classify'

let projectDir: string
let homeDir: string
let vendorBaseDir: string
let vendorCliRoot: string

beforeEach(() => {
  projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-cursor-proj-'))
  homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-cursor-home-'))
  vendorBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-cursor-vendor-'))
  vendorCliRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-cursor-fake-cli-'))
  fs.mkdirSync(path.join(vendorCliRoot, 'dist'), { recursive: true })
  fs.writeFileSync(path.join(vendorCliRoot, 'package.json'), JSON.stringify({ name: '@usevelar/cli', version: '0.0.0-test' }))
  fs.writeFileSync(path.join(vendorCliRoot, 'dist', 'index.js'), '// fake cli entry\n')
})

afterEach(() => {
  for (const d of [projectDir, homeDir, vendorBaseDir, vendorCliRoot]) fs.rmSync(d, { recursive: true, force: true })
})

const opts = (extra: Record<string, unknown> = {}) => ({ cwd: projectDir, homeDir, vendorBaseDir, vendorCliRoot, ...extra })

function snapshot(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return
    for (const name of fs.readdirSync(dir).sort()) {
      const full = path.join(dir, name)
      const rel = path.relative(root, full)
      if (fs.statSync(full).isDirectory()) {
        out.push(`${rel}/`)
        walk(full)
      } else out.push(`${rel}:${crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex')}`)
    }
  }
  walk(root)
  return out
}

function readHooks(scope: 'project' | 'user' = 'project') {
  return JSON.parse(fs.readFileSync(cursorHooksPath(scope, { cwd: projectDir, homeDir }), 'utf8'))
}

describe('runCursorInit — fresh project', () => {
  it('writes version 1 and one failClosed, timed, unnarrowed Velar entry per gated event', () => {
    runCursorInit('project', opts())
    const file = readHooks()
    expect(file.version).toBe(1)
    for (const event of CURSOR_GATED_EVENTS) {
      expect(file.hooks[event]).toHaveLength(1)
      const entry = file.hooks[event][0]
      expect(isVelarCursorEntry(entry)).toBe(true)
      expect(entry.failClosed).toBe(true)
      expect(entry.timeout).toBe(CURSOR_HOOK_TIMEOUT_SEC)
      expect(entry.matcher).toBeUndefined()
      expect(entry.command).toMatch(new RegExp(`hook cursor ${event}(; exit \\$LASTEXITCODE)?$`))
    }
  })

  it('uses the PowerShell call operator on win32 and the plain form elsewhere', () => {
    runCursorInit('project', opts({ platform: 'win32' }))
    expect(readHooks().hooks.preToolUse[0].command.startsWith('& "')).toBe(true)
    expect(readHooks().hooks.preToolUse[0].command.endsWith('hook cursor preToolUse; exit $LASTEXITCODE')).toBe(true)
    runCursorInit('project', opts({ platform: 'linux' }))
    expect(readHooks().hooks.preToolUse[0].command.startsWith('"')).toBe(true)
  })

  it('init → uninstall leaves the project byte-identical (no .cursor/, no .velar/)', () => {
    const before = snapshot(projectDir)
    runCursorInit('project', opts())
    expect(fs.existsSync(path.join(projectDir, '.cursor', 'hooks.json'))).toBe(true)
    const result = runUninstall(projectDir)
    expect(result.cursor.deletedHooksFile).toBe(true)
    expect(result.cursor.removedCursorDir).toBe(true)
    expect(snapshot(projectDir)).toEqual(before)
  })
})

describe('runCursorInit — existing hooks.json is merged, never overwritten', () => {
  const ORIGINAL =
    '{\n    "version": 1,\n    "hooks": {\n        "beforeShellExecution": [{ "command": "./other-tool.sh", "matcher": "curl" }],\n        "afterFileEdit": [{ "command": "./fmt.sh" }]\n    },\n    "x-other": true\n}\n'

  function seed(scope: 'project' | 'user' = 'project') {
    const p = cursorHooksPath(scope, { cwd: projectDir, homeDir })
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, ORIGINAL, 'utf8')
    return p
  }

  it('keeps other tools\' entries (same and other events) and unknown top-level keys', () => {
    seed()
    runCursorInit('project', opts())
    const file = readHooks()
    expect(file['x-other']).toBe(true)
    expect(file.hooks.afterFileEdit).toEqual([{ command: './fmt.sh' }])
    expect(file.hooks.beforeShellExecution[0]).toEqual({ command: './other-tool.sh', matcher: 'curl' })
    expect(isVelarCursorEntry(file.hooks.beforeShellExecution[1])).toBe(true)
  })

  it('uninstall restores the original byte-for-byte and removes the backup', () => {
    const p = seed()
    const before = snapshot(projectDir)
    const r = runCursorInit('project', opts())
    expect(r.originalBackupPath && fs.readFileSync(r.originalBackupPath, 'utf8')).toBe(ORIGINAL)
    runCursorInit('project', opts()) // idempotent re-run must keep the FIRST original
    runUninstall(projectDir)
    expect(fs.readFileSync(p, 'utf8')).toBe(ORIGINAL)
    expect(snapshot(projectDir)).toEqual(before)
  })

  it('re-running init is a no-op write (alreadyInstalled) and never duplicates entries', () => {
    seed()
    runCursorInit('project', opts())
    const second = runCursorInit('project', opts())
    expect(second.alreadyInstalled).toBe(true)
    expect(readHooks().hooks.preToolUse.filter(isVelarCursorEntry)).toHaveLength(1)
  })

  it('if the file was edited after install, uninstall strips only Velar and keeps the edit', () => {
    seed()
    runCursorInit('project', opts())
    const file = readHooks()
    file.hooks.stop = [{ command: './added-later.sh' }]
    fs.writeFileSync(cursorHooksPath('project', { cwd: projectDir }), JSON.stringify(file), 'utf8')
    const r = runCursorUninstall('project', { cwd: projectDir })
    expect(r.restoredOriginal).toBe(false)
    const after = readHooks()
    expect(after.hooks.stop).toEqual([{ command: './added-later.sh' }])
    expect(JSON.stringify(after)).not.toMatch(/hook cursor/)
    expect(after.hooks.beforeShellExecution).toEqual([{ command: './other-tool.sh', matcher: 'curl' }])
  })

  it('user scope writes ~/.cursor/hooks.json and its receipt under ~/.velar, and restores on uninstall', () => {
    const p = seed('user')
    runCursorInit('user', opts())
    expect(readCursorReceipt('user', { homeDir })?.hooksPath).toBe(p)
    expect(fs.existsSync(path.join(projectDir, '.cursor'))).toBe(false)
    runCursorUninstall('user', { homeDir })
    expect(fs.readFileSync(p, 'utf8')).toBe(ORIGINAL)
    expect(readCursorReceipt('user', { homeDir })).toBeNull()
  })
})

describe('runCursorInit — refuses what it cannot safely merge (zero residue)', () => {
  for (const [label, content] of [
    ['invalid JSON', '{ not json'],
    ['a JSON array', '[]'],
    ['version 2', '{"version":2,"hooks":{}}'],
    ['hooks as an array', '{"version":1,"hooks":[]}'],
  ] as const) {
    it(`refuses ${label}`, () => {
      const p = cursorHooksPath('project', { cwd: projectDir })
      fs.mkdirSync(path.dirname(p), { recursive: true })
      fs.writeFileSync(p, content, 'utf8')
      const before = snapshot(projectDir)
      expect(() => runCursorInit('project', opts())).toThrow()
      expect(snapshot(projectDir)).toEqual(before)
    })
  }

  it('uninstall refuses (and touches nothing) when hooks.json became invalid', () => {
    runCursorInit('project', opts())
    const p = cursorHooksPath('project', { cwd: projectDir })
    fs.writeFileSync(p, '{ broken', 'utf8')
    const r = runCursorUninstall('project', { cwd: projectDir })
    expect(r.refusedReason).toBeTruthy()
    expect(fs.readFileSync(p, 'utf8')).toBe('{ broken')
  })
})

describe('isVelarCursorEntry', () => {
  it('matches only the vendored Velar command, not look-alikes', () => {
    expect(isVelarCursorEntry({ command: '& "C:\\n\\node.exe" "C:\\h\\.velar\\vendor\\1\\node_modules\\@usevelar\\cli\\dist\\index.js" hook cursor preToolUse' })).toBe(true)
    expect(isVelarCursorEntry({ command: '"/usr/bin/node" "/h/.velar/vendor/1/node_modules/@usevelar/cli/dist/index.js" hook cursor beforeReadFile' })).toBe(true)
    expect(
      isVelarCursorEntry({ command: '& "n.exe" "C:\\v\\node_modules\\@usevelar\\cli\\dist\\index.js" hook cursor preToolUse; exit $LASTEXITCODE' }),
    ).toBe(true)
    expect(isVelarCursorEntry({ command: './my-hook.sh hook cursor preToolUse' })).toBe(false)
    expect(isVelarCursorEntry({ command: 'velar hook pre-tool-use' })).toBe(false)
    expect(isVelarCursorEntry(null)).toBe(false)
  })
})
