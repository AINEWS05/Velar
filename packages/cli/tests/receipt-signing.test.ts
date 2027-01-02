import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AGENT_FILES, agentTarget, runAgentInit } from '../src/agent-hooks'
import { codexTarget, runCodexInit } from '../src/codex-hooks-merge'
import { cursorHooks, readCursorReceipt, runCursorInit } from '../src/cursor-hooks-merge'
import { denyOutput } from '../src/hook-host'
import { buildCodexGuardedHookCommand, buildGuardedHookCommand, quoteForShell } from '../src/hook-launch'
import { resolveHookTarget } from '../src/hook-target'
import { isLineOfVelar } from '../src/hook-trust'
import { CODEX_RECEIPT_FILE_NAME } from '../src/install-receipt'
import { runInit } from '../src/settings-merge'
import { buildCursorHookInvocation, hashVendoredTree } from '../src/vendor'
import { standInCopy } from './fixtures/stand-in-copy'

/** Which receipts count as written by `velar init` on this computer (hook-trust.ts). Nothing is started here. */
let project: string
let cliRoot: string
const NODE = process.execPath
const keyFile = () => path.join(os.homedir(), '.velar', 'record-key')
const vendor = () => path.join(os.homedir(), '.velar', 'vendor')

beforeEach(() => {
  project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'velar-signing-')))
  cliRoot = path.join(project, '..', `${path.basename(project)}-cli`)
  fs.mkdirSync(path.join(cliRoot, 'dist'), { recursive: true })
  fs.writeFileSync(path.join(cliRoot, 'package.json'), JSON.stringify({ name: '@usevelar/cli', version: '9.9.9' }))
  fs.writeFileSync(path.join(cliRoot, 'dist', 'index.js'), '// stand-in\n')
})
afterEach(() => {
  vi.restoreAllMocks()
  for (const d of [project, cliRoot, vendor(), keyFile()]) fs.rmSync(d, { recursive: true, force: true })
})

type Json = Record<string, unknown>
interface Kind {
  receipt: string
  init: () => unknown
  /** The hook that would be started, or null. */
  found: () => unknown
}
const options = () => ({ vendorCliRoot: cliRoot })
const KINDS: Record<string, Kind> = {
  'Claude Code': { receipt: 'install-receipt.json', init: () => runInit(project, { ...options(), claudeCodeVersion: '2.1.358' }), found: () => resolveHookTarget(project).target },
  Codex: { receipt: CODEX_RECEIPT_FILE_NAME, init: () => runCodexInit(project, { ...options(), codexVersion: '0.180.0' }), found: () => codexTarget(project).target },
  'Copilot CLI': { receipt: AGENT_FILES.copilot.receipt, init: () => runAgentInit(project, 'copilot', options()), found: () => agentTarget(project, 'copilot').target },
  'Grok Build': { receipt: AGENT_FILES.grok.receipt, init: () => runAgentInit(project, 'grok', options()), found: () => agentTarget(project, 'grok').target },
  Cursor: {
    receipt: 'cursor-install-receipt.json',
    init: () => runCursorInit('project', { cwd: project, ...options() }),
    found: () => cursorHooks(readCursorReceipt('project', { cwd: project })!, 'project', { cwd: project }).hooks,
  },
}
const file = (k: Kind) => path.join(project, '.velar', k.receipt)
const read = (k: Kind) => JSON.parse(fs.readFileSync(file(k), 'utf8')) as Json
const write = (k: Kind, receipt: Json) => fs.writeFileSync(file(k), JSON.stringify(receipt))
/** As a version before 0.8.1 wrote it. */
const unsign = (k: Kind) => {
  const { mark: _mark, ...receipt } = read(k)
  write(k, receipt)
  return receipt
}

describe.each(Object.entries(KINDS))('the receipt of %s', (_name, k) => {
  beforeEach(() => void k.init())

  it('is signed by `velar init`, and its hook can be tried out', () => {
    expect(read(k).mark).toMatch(/^[0-9a-f]{64}$/)
    expect(k.found()).not.toBeNull()
  })

  it('does not say anything about the key', () => {
    const key = fs.readFileSync(keyFile(), 'utf8').trim()
    const text = fs.readFileSync(file(k), 'utf8')
    for (const secret of [key, crypto.createHash('sha256').update(key).digest('hex'), crypto.createHash('sha256').update(Buffer.from(key, 'hex')).digest('hex')]) expect(text).not.toContain(secret)
  })

  it('is refused when one thing that is started was changed in it, or in the signature', () => {
    const good = read(k)
    const other = standInCopy('process.exit(0)\n', '1.2.3')
    const changes: Json[] = [
      { vendorEntryPath: other.vendorEntryPath },
      { vendorEntryPath: other.vendorEntryPath, vendorEntryFingerprint: other.vendorEntryFingerprint, vendorRoot: other.vendorRoot },
      { vendorEntryFingerprint: 'a'.repeat(64) },
      { hookExecutable: '/usr/bin/env' },
      { mark: 'a'.repeat(64) },
      { mark: '' },
      { mark: null },
      { mark: [good.mark] },
    ]
    for (const change of changes) {
      write(k, { ...good, ...change })
      expect(k.found(), JSON.stringify(change)).toBeNull()
    }
    write(k, good)
    expect(k.found()).not.toBeNull()
  })

  it('is refused on another computer, which has another key', () => {
    fs.rmSync(keyFile())
    expect(k.found()).toBeNull()
    fs.writeFileSync(keyFile(), `${'b'.repeat(64)}\n`, { mode: 0o600 })
    expect(k.found()).toBeNull()
  })

  it('from before 0.8.1 gets a signature when it points to a right copy, and keeps everything else', () => {
    const before = unsign(k)
    expect(k.found()).not.toBeNull()
    const { mark, ...rest } = read(k)
    expect(mark).toMatch(/^[0-9a-f]{64}$/)
    expect(rest).toEqual(before)
    // From now on it is held to that.
    write(k, { ...read(k), hookExecutable: '/usr/bin/env' })
    expect(k.found()).toBeNull()
  })

  it('from before 0.8.1 gets none when the copy was changed, does not say what it should hold, or is not complete', () => {
    const entry = read(k).vendorEntryPath as string
    const root = path.join(vendor(), '9.9.9')
    const complete = path.join(root, '.velar-vendor-complete')
    const was = fs.readFileSync(complete, 'utf8')
    const refused = (why: string) => {
      const receipt = unsign(k)
      expect(k.found(), why).toBeNull()
      expect(read(k), why).toEqual(receipt)
    }
    // Another file than the entry point, whose fingerprint still fits.
    fs.writeFileSync(path.join(path.dirname(entry), 'more.js'), '//\n')
    refused('a file more')
    fs.rmSync(path.join(path.dirname(entry), 'more.js'))
    fs.writeFileSync(complete, JSON.stringify({ completedAt: '2026-09-30T00:00:00.000Z' }))
    refused('says only when')
    fs.rmSync(complete)
    refused('not complete')
    fs.writeFileSync(complete, was)
    unsign(k)
    expect(k.found()).not.toBeNull()
  })

  it('from before 0.8.1 gets none with another node, another line, or something that is no text', () => {
    const good = unsign(k)
    const line = (l: string): Json => (k.receipt.startsWith('cursor') ? { events: Object.fromEntries(Object.entries(good.events as Record<string, Json>).map(([e, v]) => [e, { ...v, command: l }])) } : { hookCommand: l })
    const plain = k.receipt.startsWith('cursor') ? (good.events as Record<string, Json>).preToolUse.command : good.hookCommand
    const changes: Json[] = [
      { hookExecutable: '/usr/bin/env' },
      { hookExecutable: 'node' },
      { hookExecutable: 1 },
      { vendorEntryFingerprint: 'a'.repeat(64) },
      { vendorEntryFingerprint: null },
      line(`${String(plain)}; true`),
      line(`true; ${String(plain)}`),
    ]
    for (const change of changes) {
      write(k, { ...good, ...change })
      expect(k.found(), JSON.stringify(change)).toBeNull()
      expect(read(k).mark).toBeUndefined()
    }
  })

  it('is refused when its node lies in the project, although it was installed with it', () => {
    const inside = path.join(project, 'tools', 'node')
    fs.mkdirSync(path.dirname(inside))
    fs.writeFileSync(inside, '#!/bin/sh\n', { mode: 0o755 })
    const node = vi.spyOn(process, 'execPath', 'get').mockReturnValue(inside)
    k.init()
    expect(k.found()).not.toBeNull()
    // The next `velar doctor` runs with the node of this computer.
    node.mockRestore()
    expect(read(k).hookExecutable).toBe(inside)
    expect(k.found()).toBeNull()
  })
})

describe('the receipt of one agent', () => {
  it('is none for another one', () => {
    KINDS['Claude Code'].init()
    KINDS.Codex.init()
    const claude = read(KINDS['Claude Code'])
    write(KINDS.Codex, { ...claude })
    const hooks = path.join(project, '.codex', 'hooks.json')
    fs.writeFileSync(hooks, JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: claude.hookCommand }] }] } }))
    expect(codexTarget(project).target).toBeNull()
  })
})

describe('a link in place of the receipt', () => {
  it.skipIf(process.platform === 'win32')('is not written through', () => {
    const k = KINDS['Claude Code']
    k.init()
    const receipt = unsign(k)
    const away = path.join(cliRoot, 'theirs.json')
    fs.renameSync(file(k), away)
    fs.symlinkSync(away, file(k))
    expect(k.found()).not.toBeNull()
    expect(JSON.parse(fs.readFileSync(away, 'utf8'))).toEqual(receipt)
  })
})

/**
 * The lines of the published versions, word for word. Those of 0.7.1 to 0.8.0 are
 * what the builders still write. That the table holds the others too (Codex,
 * Copilot CLI and PowerShell up to 0.7.0) was seen when it was made: each version
 * from 0.5.0 on set up a project, and the ends of its lines went into it.
 */
describe('the lines that Velar wrote before it signed receipts', () => {
  const CLI = '/home/me/.velar/vendor/0.7.0/node_modules/@usevelar/cli/dist/index.js'
  const call = (hook: string) => `${quoteForShell(NODE)} ${quoteForShell(CLI)} hook ${hook}`
  const v050 = `|| { c=$?; [ $c -eq 2 ] || echo "Velar hook could not start in this environment (exit $c), so this operation is blocked. Run velar init again in this environment. / Velar のフックがこの環境で起動できません。この環境で velar init をやり直してください。" >&2; exit 2; }`
  const v070 = `|| { c=$?; [ $c -eq 2 ] || echo "Velar hook could not start in this environment, or gave no answer in time (exit $c), so this operation is blocked. Run velar init again in this environment. / Velar のフックがこの環境で起動できないか、時間内に答えませんでした。この環境で velar init をやり直してください。" >&2; exit 2; }`

  it('are known, for this node, this copy and this hook', () => {
    const now = (['linux', 'win32'] as const).flatMap((platform) => [
      ...(['bash', 'powershell'] as const).filter((form) => form === 'bash' || platform === 'win32').map((form) => buildGuardedHookCommand(NODE, CLI, 'pre-tool-use', form, undefined, platform)),
      buildGuardedHookCommand(NODE, CLI, 'pre-tool-use', 'bash', (r) => denyOutput('copilot-cli', r) as string, platform),
    ])
    for (const line of [`${call('pre-tool-use')} ${v050}`, `${call('pre-tool-use')} ${v070}`, call('pre-tool-use'), ...now]) expect(isLineOfVelar(line, NODE, CLI, 'pre-tool-use'), line.slice(-200)).toBe(true)
    expect(isLineOfVelar(buildCodexGuardedHookCommand(NODE, CLI), NODE, CLI, 'codex-pre-tool-use')).toBe(true)
  })

  it('and nothing else is', () => {
    const good = `${call('pre-tool-use')} ${v070}`
    for (const line of [`${good} `, `${good}; true`, ` ${good}`, good.replace('exit 2;', 'exit 0;'), good.replace('exit $c', 'exit $(true)'), `& ${good}`, `${call('pre-tool-use')} --x ${v070}`, '', 'velar hook pre-tool-use']) {
      expect(isLineOfVelar(line, NODE, CLI, 'pre-tool-use'), line.slice(-200)).toBe(false)
    }
    expect(isLineOfVelar(good, '/other/node', CLI, 'pre-tool-use')).toBe(false)
    expect(isLineOfVelar(good, NODE, CLI.replace('0.7.0', '0.6.0'), 'pre-tool-use')).toBe(false)
    expect(isLineOfVelar(good, NODE, CLI, 'codex-pre-tool-use')).toBe(false)
  })
})

describe('Cursor', () => {
  it('its lines are made from what was proven, not taken from the receipt', () => {
    const k = KINDS.Cursor
    k.init()
    const receipt = read(k) as unknown as { vendorEntryPath: string; events: Record<string, Json> }
    receipt.events.preToolUse.args = ['-e', '0']
    write(k, receipt as unknown as Json)
    const { hooks } = cursorHooks(readCursorReceipt('project', { cwd: project })!, 'project', { cwd: project })
    expect(hooks?.events.preToolUse).toEqual(buildCursorHookInvocation(receipt.vendorEntryPath, 'preToolUse'))
    expect(hooks?.vendorRoot).toBe(path.join(vendor(), '9.9.9'))
  })
})

describe('the source', () => {
  it('takes what to start from hook-trust.ts, and nowhere else from a receipt', () => {
    const src = path.resolve(__dirname, '../src')
    const files = fs.readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'))
    const uses = files.filter((f) => /\.(?:hookExecutable|hookArgs|vendorEntryPath|vendorRoot|vendorEntryFingerprint)\b/.test(fs.readFileSync(path.join(src, f), 'utf8').replace(/(?:vendor|vendorResult|installed)\.vendorRoot/g, '')))
    // Both only hand the claims on to proveLaunch (claimOf).
    expect(uses.sort()).toEqual(['cursor-hooks-merge.ts', 'install-receipt.ts'])
  })
})

it('the stand-in for a copy is complete, as a real one is', () => {
  const { vendorRoot } = standInCopy()
  expect(JSON.parse(fs.readFileSync(path.join(vendorRoot, '.velar-vendor-complete'), 'utf8'))).toEqual({ contentHash: hashVendoredTree(vendorRoot) })
})
