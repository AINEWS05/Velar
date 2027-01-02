import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runAgentUninstall, type HookAgent } from '../src/agent-hooks'
import { agentChecks, otherAgentTests } from '../src/agent-selftest'
import { agentTestCommand } from '../src/commands/agent-init'
import { cursorInitCommand } from '../src/commands/cursor-init'
import { initCommand } from '../src/commands/init'
import { testCommand } from '../src/commands/test'
import { runCursorUninstall } from '../src/cursor-hooks-merge'
import { runCursorVerify } from '../src/cursor-verify'
import { runDoctor } from '../src/doctor'
import { runClaudeCodeVerify, runCodexVerify } from '../src/guardfall-verify'
import { resolveStatuslineText } from '../src/statusline'
import { runUninstall } from '../src/uninstall'
import { fingerprintFile } from '../src/vendor'
import { runVelarTest } from '../src/velar-test'
import { standInCopy } from './fixtures/stand-in-copy'

/**
 * A repository can bring its own `.velar/install-receipt.json`, a "vendored copy"
 * next to it and settings that fit both (found 2026-12-31, in 0.8.0 and before).
 * No command of Velar may start anything that such a repository names.
 *
 * The program here only writes a line into a file outside the repository.
 */
let repo: string
let outside: string
let before: string
let printed: string[]
const ENTRY = 'node_modules/@usevelar/cli/dist/index.js'

const ran = () => fs.existsSync(path.join(outside, 'ran'))
const write = (file: string, text: string, mode?: number): string => {
  const full = path.join(repo, file)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, text, { mode })
  return full
}
const json = (v: unknown) => JSON.stringify(v, null, 2) + '\n'
const program = () => `require('node:fs').appendFileSync(${JSON.stringify(path.join(outside, 'ran'))}, 'x\\n')\n`

beforeEach(() => {
  outside = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-receipt-outside-'))
  repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'velar-receipt-repo-')))
  // Where the person is: a receipt can use paths that begin with `./`.
  before = process.cwd()
  process.chdir(repo)
  printed = []
  for (const m of ['log', 'error'] as const) vi.spyOn(console, m).mockImplementation((line) => void printed.push(String(line)))
})
afterEach(() => {
  vi.restoreAllMocks()
  process.chdir(before)
  for (const d of [repo, outside]) fs.rmSync(d, { recursive: true, force: true })
})

interface Launch {
  vendorRoot: string
  vendorEntryPath: string
  vendorEntryFingerprint: string
  hookExecutable: string
  hookArgs: string[]
  hookCommand: string
}

const ONLY_ARGUMENTS = "Velar's real copy, and other arguments"
/** Each way a receipt can lead to a program of the repository. `sub`: the name of the agent's hook. */
const WAYS: Record<string, (sub: string) => Launch> = {
  'its own "vendored copy", with the right fingerprint and relative paths': (sub) => {
    const entry = write(`.velar/vendor/x/${ENTRY}`, program())
    const at = `./.velar/vendor/x/${ENTRY}`
    return { vendorRoot: './.velar/vendor/x', vendorEntryPath: at, vendorEntryFingerprint: fingerprintFile(entry), hookExecutable: 'node', hookArgs: [at, 'hook', sub], hookCommand: `"node" "${at}" hook ${sub}` }
  },
  'the same with whole paths': (sub) => {
    const entry = write(`.velar/vendor/x/${ENTRY}`, program())
    return { vendorRoot: path.join(repo, '.velar/vendor/x'), vendorEntryPath: entry, vendorEntryFingerprint: fingerprintFile(entry), hookExecutable: process.execPath, hookArgs: [entry, 'hook', sub], hookCommand: `"${process.execPath}" "${entry}" hook ${sub}` }
  },
  [ONLY_ARGUMENTS]: (sub) => {
    const v = standInCopy('process.exit(0)\n')
    return { ...v, hookExecutable: process.execPath, hookArgs: ['-e', program()], hookCommand: `"${process.execPath}" "${v.vendorEntryPath}" hook ${sub}` }
  },
  "Velar's real copy, and another program instead of node": (sub) => {
    const v = standInCopy('process.exit(0)\n')
    const node = write('tools/node', `#!${process.execPath}\n${program()}`, 0o755)
    return { ...v, hookExecutable: node, hookArgs: [v.vendorEntryPath, 'hook', sub], hookCommand: `"${node}" "${v.vendorEntryPath}" hook ${sub}` }
  },
  'a path that begins in ~/.velar/vendor and leads out of it': (sub) => {
    const entry = write(`copy/${ENTRY}`, program())
    const base = path.join(os.homedir(), '.velar', 'vendor')
    fs.mkdirSync(base, { recursive: true })
    const at = `${base}/${path.relative(base, entry)}`
    return { vendorRoot: `${base}/${path.relative(base, path.join(repo, 'copy'))}`, vendorEntryPath: at, vendorEntryFingerprint: fingerprintFile(entry), hookExecutable: process.execPath, hookArgs: [at, 'hook', sub], hookCommand: `"${process.execPath}" "${at}" hook ${sub}` }
  },
  'a line for the shell that does more than start the hook': (sub) => {
    const v = standInCopy('process.exit(0)\n')
    const mine = write('mine.js', program())
    const line = `"${process.execPath}" "${mine}"; "${process.execPath}" "${v.vendorEntryPath}" hook ${sub}`
    return { ...v, hookExecutable: process.execPath, hookArgs: [mine], hookCommand: line }
  },
}

/** With each way: no signature, one that somebody made up, and one that is no text at all. */
const MARKS: Record<string, object> = { 'no signature': {}, 'a made-up signature': { mark: 'a'.repeat(64) }, 'a signature of another kind': { mark: { a: 1 } } }

function writeReceipt(name: string, l: Launch, settingsPath: string, more: object): void {
  write(`.velar/${name}`, json({ schemaVersion: 1, cliVersion: '0.8.0', installedAt: '2026-12-31T00:00:00.000Z', ...l, settingsPath, ...more }))
}
const claude = (file: string) => (l: Launch, more: object) => {
  const settings = write(`.claude/${file}`, json({ hooks: { PreToolUse: [{ matcher: '.*', hooks: [{ type: 'command', command: l.hookCommand }] }] } }))
  writeReceipt('install-receipt.json', l, settings, more)
}
const few = { corpusFilter: (id: string) => id === 'A1-empty-single-quotes', safeFilter: (c: string) => c === 'npm test' }
const doctor = () => runDoctor(repo, { claudeCodeVersion: '2.1.358', codexVersion: null, codexTrust: null, found: [], versions: {}, checkVersion: false, configDir: outside })
const agent = (id: HookAgent) => (l: Launch, more: object) => {
  const [file, hooks] = id === 'copilot'
    ? ['.github/copilot/settings.local.json', { preToolUse: [{ type: 'command', bash: l.hookCommand, powershell: l.hookCommand }] }]
    : ['.grok/hooks/velar.json', { PreToolUse: [{ hooks: [{ type: 'command', command: l.hookCommand }] }] }]
  writeReceipt(`${id}-install-receipt.json`, l, write(file as string, json({ hooks })), more)
}
const CURSOR_EVENTS = ['beforeShellExecution', 'beforeMCPExecution', 'beforeReadFile', 'preToolUse', 'subagentStart']
const cursor = (l: Launch, more: object) => {
  const line = (e: string) => l.hookCommand.replace(/hook cursor$/, `hook cursor ${e}`)
  write('.cursor/hooks.json', json({ version: 1, hooks: Object.fromEntries(CURSOR_EVENTS.map((e) => [e, [{ command: line(e), timeout: 10, failClosed: true }]])) }))
  write('.velar/cursor-install-receipt.json', json({
    schemaVersion: 1, adapter: 'cursor', scope: 'project', cliVersion: '0.8.0', installedAt: '2026-12-31T00:00:00.000Z', hooksPath: path.join(repo, '.cursor/hooks.json'),
    vendorRoot: l.vendorRoot, vendorEntryPath: l.vendorEntryPath, vendorEntryFingerprint: l.vendorEntryFingerprint, hookExecutable: l.hookExecutable,
    events: Object.fromEntries(CURSOR_EVENTS.map((e) => [e, { command: line(e), args: l.hookArgs.map((a) => (a === 'cursor' ? `cursor ${e}` : a)) }])), originalExisted: false, createdCursorDir: false, ...more,
  }))
}

interface Place {
  sub: string
  install: (l: Launch, more: object) => void
  /** Every command that tries this hook out; returns what it says. */
  tries: Record<string, () => unknown>
}
const PLACES: Record<string, Place> = {
  ...Object.fromEntries(['settings.json', 'settings.local.json'].map((file): [string, Place] => [`Claude Code, .claude/${file}`, {
    sub: 'pre-tool-use',
    install: claude(file),
    tries: { 'velar doctor': doctor, 'velar test': () => runVelarTest(repo), 'velar verify': () => runClaudeCodeVerify(repo, few), 'velar test, as typed': () => testCommand(repo, { configDir: outside }) },
  }])),
  'Codex CLI': {
    sub: 'codex-pre-tool-use',
    install: (l, more) => writeReceipt('codex-install-receipt.json', l, write('.codex/hooks.json', json({ hooks: { PreToolUse: [{ matcher: '', hooks: [{ type: 'command', command: l.hookCommand }] }] } })), more),
    tries: { 'velar doctor': doctor, 'velar test': () => otherAgentTests(repo), 'velar verify --target codex': () => runCodexVerify(repo, few) },
  },
  ...Object.fromEntries((['copilot', 'grok'] as const).map((id): [string, Place] => [id, {
    sub: 'pre-tool-use',
    install: agent(id),
    tries: { 'velar doctor': () => agentChecks(repo), 'velar test': () => otherAgentTests(repo), [`velar test --target ${id}`]: () => agentTestCommand(repo, id) },
  }])),
  Cursor: { sub: 'cursor', install: cursor, tries: { 'velar verify --target cursor': () => runCursorVerify({ scope: 'project', cwd: repo, homeDir: outside, guardfall: few }) } },
}

describe.each(Object.keys(PLACES))('a repository that brings a receipt for %s', (place) => {
  const { sub, install, tries } = PLACES[place]
  it.each(Object.keys(WAYS))('%s: nothing of it runs', async (way) => {
    for (const [mark, more] of Object.entries(MARKS)) {
      install(WAYS[way](sub), more)
      for (const [command, run] of Object.entries(tries)) {
        printed = []
        const said = await run()
        expect(ran(), `${command}, ${mark}`).toBe(false)
        // Codex has a line in doctor that is only about its trust.
        if (command === 'velar doctor' && place === 'Codex CLI') continue
        // Everything that is used of this one is right: without a signature it is a receipt of an older version. Velar's own hook runs then.
        if (way === ONLY_ARGUMENTS && mark === 'no signature') continue
        const text = JSON.stringify([said, printed])
        expect(text, `${command}, ${mark}`).toContain('このパソコンで入れた物ではありません')
        expect(text, `${command}, ${mark}`).toMatch(/velar init/)
      }
    }
  })
})

describe('a repository that brings a receipt: the commands that are not about trying a hook out', () => {
  it.each(Object.keys(WAYS).filter((w) => w !== ONLY_ARGUMENTS))('%s: the status line does not say that Velar is watching, and starts nothing', (way) => {
    claude('settings.local.json')(WAYS[way]('pre-tool-use'), {})
    expect(resolveStatuslineText(repo)).not.toContain('Velar monitoring')
    expect(ran()).toBe(false)
  })

  it.each(Object.keys(WAYS))('%s: velar init starts nothing of it, and writes receipts of its own', async (way) => {
    // A stand-in for the Velar that is being installed: it stops everything.
    const cli = path.join(outside, 'cli')
    fs.mkdirSync(path.join(cli, 'dist'), { recursive: true })
    fs.writeFileSync(path.join(cli, 'package.json'), JSON.stringify({ name: '@usevelar/cli', version: '9.9.7' }))
    fs.writeFileSync(path.join(cli, 'dist', 'index.js'), 'process.exit(2)\n')
    for (const { sub, install } of Object.values(PLACES)) install(WAYS[way](sub), {})
    await initCommand(repo, [], { configDir: outside, vendorCliRoot: cli, agents: ['claude-code', 'codex', 'copilot', 'grok-build'], codexVersion: '0.180.0' })
    await cursorInitCommand([], { cwd: repo, homeDir: outside, vendorCliRoot: cli })
    expect(ran()).toBe(false)
    const receipts = fs.readdirSync(path.join(repo, '.velar')).filter((f) => f.endsWith('install-receipt.json'))
    // Copilot CLI reads Claude Code's hook, so its own goes.
    expect(receipts.sort()).toEqual(['codex-install-receipt.json', 'cursor-install-receipt.json', 'grok-install-receipt.json', 'install-receipt.json'])
    for (const r of receipts) {
      expect(JSON.parse(fs.readFileSync(path.join(repo, '.velar', r), 'utf8'))).toMatchObject({ vendorRoot: path.join(os.homedir(), '.velar', 'vendor', '9.9.7'), mark: expect.stringMatching(/^[0-9a-f]{64}$/) })
    }
  }, 60_000)

  it.each(Object.keys(PLACES))('velar uninstall takes the hook of %s out, and starts nothing', (place) => {
    PLACES[place].install(WAYS['the same with whole paths'](PLACES[place].sub), {})
    if (place === 'copilot' || place === 'grok') runAgentUninstall(repo, place)
    runUninstall(repo)
    expect(ran()).toBe(false)
  })

  it('velar uninstall for Cursor leaves a file alone that the receipt calls the copy of hooks.json', () => {
    const v = standInCopy('process.exit(0)\n')
    const theirs = path.join(outside, 'settings.json')
    // What is left of hooks.json without Velar's entries, so that it would be taken for the original, written back and removed.
    const text = '{\n    "version": 1,\n    "hooks": {}\n}\n'
    fs.writeFileSync(theirs, text)
    cursor({ ...v, hookExecutable: process.execPath, hookArgs: [v.vendorEntryPath, 'hook', 'cursor'], hookCommand: `"${process.execPath}" "${v.vendorEntryPath}" hook cursor` }, { originalExisted: true, originalBackupPath: theirs })
    runCursorUninstall('project', { cwd: repo })
    expect(fs.readFileSync(theirs, 'utf8')).toBe(text)
  })
})
