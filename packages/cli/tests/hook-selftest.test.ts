import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runHookSelfTest, runHookCriticalBlockTest, verifyHookTrust, type HookSelfTestTarget } from '../src/hook-selftest'
import { fingerprintFile, vendorEntryPath } from '../src/vendor'
import { standInCopy } from './fixtures/stand-in-copy'

let tmpDir: string
const base = () => path.join(os.homedir(), '.velar', 'vendor')

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-selftest-test-'))
})

afterEach(() => {
  for (const d of [tmpDir, base()]) fs.rmSync(d, { recursive: true, force: true })
})

const targetFor = (entryPath: string, expectedFingerprint = fingerprintFile(entryPath)): HookSelfTestTarget => ({
  executable: process.execPath,
  args: [entryPath, 'hook', 'pre-tool-use'],
  entryPath,
  expectedFingerprint,
})
/** A copy in ~/.velar/vendor whose entry point is this script. */
const copyOf = (script: string) => standInCopy(script).vendorEntryPath
/** The same file somewhere else, laid out like a copy. */
function elsewhere(script: string, root = path.join(tmpDir, 'vendor', '9.9.9')): string {
  const entry = vendorEntryPath(root)
  fs.mkdirSync(path.dirname(entry), { recursive: true })
  fs.writeFileSync(entry, script)
  return entry
}
/** Leaves a file behind when it is started. */
const leavesTrace = () => `require("fs").writeFileSync(${JSON.stringify(path.join(tmpDir, 'STARTED'))}, "x")\n`
const started = () => fs.existsSync(path.join(tmpDir, 'STARTED'))

describe('verifyHookTrust', () => {
  it('passes for the entry point of a copy in ~/.velar/vendor with the right fingerprint', () => {
    expect(verifyHookTrust(targetFor(copyOf('process.exit(0)\n')))).toBeNull()
  })

  it('rejects any other folder, whatever it is called and however right the fingerprint is', () => {
    const inside = copyOf('process.exit(0)\n')
    const other = path.join(path.dirname(inside), 'other.js')
    fs.writeFileSync(other, 'process.exit(0)\n')
    const places = [
      elsewhere('process.exit(0)\n'),
      elsewhere('process.exit(0)\n', path.join(tmpDir, '.velar', 'vendor', '9.9.9')),
      // Next to the folder, with a name that begins the same.
      elsewhere('process.exit(0)\n', path.join(`${base()}-x`, '9.9.9')),
      // Begins in the folder and leads out of it.
      `${base()}/../../${path.relative(os.homedir(), elsewhere('process.exit(0)\n'))}`,
      // In the folder, but not the entry point of a copy.
      other,
    ]
    for (const entry of places) expect(verifyHookTrust(targetFor(entry)), entry).toContain('~/.velar/vendor')
    fs.rmSync(`${base()}-x`, { recursive: true, force: true })
  })

  it.skipIf(process.platform === 'win32')('rejects a link in the folder that leads out of it: a copy, a part of it, or the file', () => {
    const away = elsewhere('process.exit(0)\n')
    const root = path.join(tmpDir, 'vendor', '9.9.9')
    fs.mkdirSync(base(), { recursive: true })
    fs.symlinkSync(root, path.join(base(), 'linked'))
    fs.mkdirSync(path.join(base(), 'half'))
    fs.symlinkSync(path.join(root, 'node_modules'), path.join(base(), 'half', 'node_modules'))
    const file = vendorEntryPath(path.join(base(), 'file'))
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.symlinkSync(away, file)
    for (const name of ['linked', 'half', 'file']) expect(verifyHookTrust(targetFor(vendorEntryPath(path.join(base(), name)))), name).toContain('~/.velar/vendor')
  })

  it('rejects when the fingerprint does not match (tampered or corrupted file)', () => {
    expect(verifyHookTrust(targetFor(copyOf('process.exit(0)\n'), 'a'.repeat(64)))).toContain('fingerprint')
  })

  it('rejects when entryPath does not exist', () => {
    expect(verifyHookTrust(targetFor(vendorEntryPath(path.join(base(), '9.9.9')), 'a'.repeat(64)))).not.toBeNull()
  })

  it('rejects arguments that start something else than the entry point', () => {
    const target = targetFor(copyOf('process.exit(0)\n'))
    for (const args of [['-e', '0'], [], ['--require', path.join(tmpDir, 'x.js'), target.entryPath, 'hook', 'pre-tool-use'], [target.entryPath, 'login']]) expect(verifyHookTrust({ ...target, args })).not.toBeNull()
  })
})

describe('runHookSelfTest', () => {
  it('reports ok: true and exitCode 0 for a trusted script that exits 0', () => {
    const scriptPath = copyOf('process.exit(0)\n')
    const result = runHookSelfTest(targetFor(scriptPath))
    expect(result.ok).toBe(true)
    expect(result.exitCode).toBe(0)
    expect(result.elapsedMs).toBeGreaterThanOrEqual(0)
    expect(result.trustError).toBeUndefined()
  })

  it('reports ok: false when the script exits non-zero', () => {
    const scriptPath = copyOf('process.exit(2)\n')
    const result = runHookSelfTest(targetFor(scriptPath))
    expect(result.ok).toBe(false)
    expect(result.exitCode).toBe(2)
  })

  it('never executes anything when the fingerprint check fails', () => {
    const scriptPath = copyOf(leavesTrace())
    const target = targetFor(scriptPath, 'a'.repeat(64))
    const result = runHookSelfTest(target)
    expect(result.ok).toBe(false)
    expect(result.trustError).toContain('fingerprint')
    expect(started()).toBe(false)
  })

  it('never executes anything outside ~/.velar/vendor', () => {
    const result = runHookSelfTest(targetFor(elsewhere(leavesTrace())))
    expect(result.ok).toBe(false)
    expect(result.trustError).toContain('~/.velar/vendor')
    expect(started()).toBe(false)
  })

  it('reports ok: false (not a thrown exception) when the executable cannot be found at all', () => {
    const scriptPath = copyOf('process.exit(0)\n')
    const result = runHookSelfTest({ ...targetFor(scriptPath), executable: '/definitely/not/a/real/velar-self-test-binary' })
    expect(result.ok).toBe(false)
  })

  it('pipes the synthetic payload on stdin so a real velar hook invocation can read it', () => {
    const scriptPath = copyOf(
      'let d="";process.stdin.on("data",c=>d+=c);process.stdin.on("end",()=>{process.exit(d.includes("velar-self-test-placeholder.txt")?0:1)})\n',
    )
    const result = runHookSelfTest(targetFor(scriptPath))
    expect(result.ok).toBe(true)
  })

  it('does not use a shell to spawn (no shell metacharacter injection)', () => {
    // A script whose path/args would be dangerous if shell-interpreted --
    // since we pass args as an array with shell:false, this must be treated
    // as a single literal argument, not executed as shell syntax.
    const scriptPath = standInCopy('process.exit(0)\n', 'sub; touch INJECTED;').vendorEntryPath
    const result = runHookSelfTest(targetFor(scriptPath), tmpDir)
    expect(result.ok).toBe(true)
    expect(fs.existsSync(path.join(tmpDir, 'INJECTED'))).toBe(false)
  })
})

describe('runHookCriticalBlockTest', () => {
  it('reports ok: true when the script exits 2 (blocked, as a critical op should be)', () => {
    const scriptPath = copyOf(
      'let d="";process.stdin.on("data",c=>d+=c);process.stdin.on("end",()=>{process.exit(d.includes(".env.production")?2:0)})\n',
    )
    const result = runHookCriticalBlockTest(targetFor(scriptPath))
    expect(result.ok).toBe(true)
    expect(result.exitCode).toBe(2)
  })

  it('reports ok: false when the script exits 0 (would have allowed a critical op through)', () => {
    const scriptPath = copyOf('process.exit(0)\n')
    const result = runHookCriticalBlockTest(targetFor(scriptPath))
    expect(result.ok).toBe(false)
    expect(result.exitCode).toBe(0)
  })

  it('still respects the trust check before executing', () => {
    const scriptPath = copyOf('process.exit(2)\n')
    const target = targetFor(scriptPath, 'a'.repeat(64))
    const result = runHookCriticalBlockTest(target)
    expect(result.ok).toBe(false)
    expect(result.trustError).toContain('fingerprint')
  })
})
