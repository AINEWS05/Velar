import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { classifyCodexPayload } from '../src/adapters/codex-classify'
import { codexChecks } from '../src/codex-doctor'
import { isVelarCodexHookHandler, runCodexInit } from '../src/codex-hooks-merge'
import { codexSupportsOnFailure, detectCodexVersion, parseCodexVersion, readCodexHookTrust, trustFromHooksList } from '../src/codex-version'
import type { SpawnFn } from '../src/safe-spawn'
import { evaluate } from '@usevelar/rules'
import { Readable } from 'node:stream'
import { hookCodexPreToolUseCommand } from '../src/commands/hook-codex-pre-tool-use'
import { runDoctor } from '../src/doctor'
import { noSender } from './sending'

let tmp: string
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-codex-on-failure-'))
  fs.mkdirSync(path.join(tmp, 'cli', 'dist'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'cli', 'package.json'), JSON.stringify({ name: '@usevelar/cli', version: '9.9.9', dependencies: {} }))
  fs.writeFileSync(path.join(tmp, 'cli', 'dist', 'index.js'), '// fake\n')
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }))

const project = () => path.join(tmp, 'project')
const hooksFile = () => path.join(project(), '.codex', 'hooks.json')
const init = (codexVersion: string | null) => runCodexInit(project(), { vendorBaseDir: path.join(tmp, 'vendor'), vendorCliRoot: path.join(tmp, 'cli'), codexVersion })
const handler = () => JSON.parse(fs.readFileSync(hooksFile(), 'utf8')).hooks.PreToolUse[0].hooks[0] as Record<string, unknown>
const edit = (change: (h: Record<string, unknown>) => void) => {
  const j = JSON.parse(fs.readFileSync(hooksFile(), 'utf8'))
  change(j.hooks.PreToolUse[0].hooks[0])
  fs.writeFileSync(hooksFile(), JSON.stringify(j))
}

describe('the Codex version', () => {
  it.each([
    ['codex-cli 0.179.0\n', '0.179.0'],
    ['WARNING: something\ncodex-cli 0.173.0\n', '0.173.0'],
    ['codex-cli 0.173.0-alpha.3\n', null],
    ['0.179.0\n', null],
    ['', null],
  ])('%j is read as %s', (out, version) => expect(parseCodexVersion(out)).toBe(version))

  it.each([
    ['0.173.0', true],
    ['0.179.0', true],
    ['1.0.0', true],
    ['0.172.9', false],
    ['0.99.0', false],
    [null, false],
  ])('onFailure with %s: %s', (version, supported) => expect(codexSupportsOnFailure(version)).toBe(supported))

  it('is unknown when codex is missing, fails or throws', () => {
    const answer = (r: object): SpawnFn => (() => r) as unknown as SpawnFn
    expect(detectCodexVersion(answer({ status: 0, stdout: 'codex-cli 0.179.0\n' }))).toBe('0.179.0')
    expect(detectCodexVersion(answer({ status: 1, stdout: 'codex-cli 0.179.0\n' }))).toBeNull()
    expect(detectCodexVersion(answer({ status: null, error: new Error('ENOENT') }))).toBeNull()
    expect(detectCodexVersion((() => { throw new Error('x') }) as unknown as SpawnFn)).toBeNull()
  })
})

describe('codex-init writes onFailure only for a Codex known to support it', () => {
  it('0.173.0: onFailure and the time limit; the launch guard stays', () => {
    expect(init('0.173.0').onFailure).toBe(true)
    expect(handler()).toMatchObject({ timeout: 15, onFailure: 'block' })
    expect(handler().command).toContain('|| { c=$?;')
  })

  it.each([['0.172.0'], [null]])('%s: neither (a time limit alone would let a slow check through sooner)', (version) => {
    expect(init(version).onFailure).toBe(false)
    expect(handler()).not.toHaveProperty('onFailure')
    expect(handler()).not.toHaveProperty('timeout')
  })

  it('removes it when Codex is older, and says the hook changed', () => {
    init('0.179.0')
    const r = init('0.172.0')
    expect(r.upgraded).toBe(true)
    expect(handler()).not.toHaveProperty('onFailure')
  })

  it('leaves it when the version cannot be read: `velar init` also runs where codex is not on PATH', () => {
    init('0.179.0')
    expect(init(null)).toMatchObject({ alreadyInstalled: true, onFailure: true })
    expect(handler().onFailure).toBe('block')
  })

  it('replaces the old, ignored timeoutSec', () => {
    init('0.179.0')
    edit((h) => {
      delete h.onFailure
      delete h.timeout
      h.timeoutSec = 15
    })
    expect(init('0.179.0').upgraded).toBe(true)
    expect(handler()).not.toHaveProperty('timeoutSec')
    expect(handler()).toMatchObject({ timeout: 15, onFailure: 'block' })
  })

  it('changes nothing on the second run, so the review in Codex stays valid', () => {
    init('0.179.0')
    const before = fs.readFileSync(hooksFile(), 'utf8')
    expect(init('0.179.0').alreadyInstalled).toBe(true)
    expect(fs.readFileSync(hooksFile(), 'utf8')).toBe(before)
  })
})

describe('whether Codex trusts the hook', () => {
  const ours = (h: Record<string, unknown>) => ({ data: [{ hooks: [{ command: 'other', trustStatus: 'trusted', enabled: true }, { command: 'x hook codex-pre-tool-use', enabled: true, ...h }] }] })
  it.each([
    [ours({ trustStatus: 'trusted' }), 'trusted'],
    [ours({ trustStatus: 'modified' }), 'modified'],
    [ours({ trustStatus: 'untrusted' }), 'untrusted'],
    [ours({ trustStatus: 'trusted', enabled: false }), 'disabled'],
    [ours({ trustStatus: 'something new' }), null],
    [{ data: [{ hooks: [{ command: 'other', trustStatus: 'trusted' }] }] }, 'not-loaded'],
    [{ data: [] }, 'not-loaded'],
    [{}, null],
    [null, null],
  ])('case %#', (answer, state) => expect(trustFromHooksList(answer, isVelarCodexHookHandler)).toBe(state))

  const server = (body: string) => {
    const f = path.join(tmp, 'server.cjs')
    fs.writeFileSync(f, `const rl = require('readline').createInterface({ input: process.stdin }); const send = (o) => console.log(JSON.stringify(o)); rl.on('line', (l) => { const m = JSON.parse(l); ${body} })`)
    return ((_c: string, _a: string[], o: object) => spawn(process.execPath, [f], o)) as never
  }
  const ask = (body: string, timeoutMs = 10_000) => readCodexHookTrust(tmp, isVelarCodexHookHandler, { spawn: server(body), timeoutMs })

  it('asks the app server and reads the answer among other messages', async () => {
    const state = await ask(`
      if (m.id === 0) { console.log('not json'); send({ method: 'note', params: {} }); send({ id: 0, result: {} }) }
      if (m.id === 1) send({ id: 1, result: { data: [{ hooks: [{ command: 'x hook codex-pre-tool-use', trustStatus: m.params.cwds.length === 1 ? 'modified' : 'trusted' }] }] } })`)
    expect(state).toBe('modified')
  })
  it('is unknown when the server refuses, quits, says nothing or does not start', async () => {
    expect(await ask('send({ id: m.id, error: { message: "no such method" } })')).toBeNull()
    expect(await ask('process.exit(1)')).toBeNull()
    expect(await ask('', 300)).toBeNull()
    expect(await readCodexHookTrust(tmp, isVelarCodexHookHandler, { spawn: (() => null) as never })).toBeNull()
  })
})

describe('velar doctor for Codex', () => {
  const run = async (version: string | null, trust: Parameters<typeof codexChecks>[1] extends infer T ? (T extends { trust?: infer U } ? U : never) : never) =>
    Object.fromEntries((await codexChecks(project(), { version, trust })).map((c) => [c.id, c]))

  it('does not call a project broken because only Codex is set up in it', async () => {
    init('0.179.0')
    const doctor = () => runDoctor(project(), { checkVersion: false, configDir: tmp, vendorBaseDir: path.join(tmp, 'vendor'), codexVersion: '0.179.0', codexTrust: 'trusted' })
    const r = await doctor()
    expect(r.checks.filter((c) => c.level === 'fail')).toEqual([])
    expect(r.checks.map((c) => c.id)).toEqual(expect.arrayContaining(['claude-code', 'codex-on-failure', 'codex-hook-trust']))
    // … but it is, when `velar init` was run here and its hook is gone.
    fs.writeFileSync(path.join(project(), '.velar', 'install-receipt.json'), '{}')
    expect((await doctor()).ok).toBe(false)
  })

  it.each([
    ['broken JSON', () => fs.appendFileSync(hooksFile(), ',')],
    ['the hook removed', () => fs.writeFileSync(hooksFile(), '{"hooks":{}}')],
    ['the file removed', () => fs.rmSync(hooksFile())],
  ])('fails when the Codex hook is gone: %s', async (_name, breakIt) => {
    init('0.179.0')
    breakIt()
    expect(await codexChecks(project(), { version: '0.179.0', trust: 'trusted' })).toMatchObject([{ id: 'codex-hook-registered', level: 'fail' }])
  })

  it('says nothing for a project without the Codex hook', async () => {
    expect(await codexChecks(tmp, { version: '0.179.0', trust: 'trusted' })).toEqual([])
  })

  it('Windows: says that the line of 0.7.0 and older starts nothing, and what that means', async () => {
    const starts = async (platform: NodeJS.Platform) => (await codexChecks(project(), { version: '0.179.0', trust: 'trusted', platform })).find((c) => c.id === 'codex-hook-starts')
    init('0.179.0')
    expect(await starts('win32')).toBeUndefined()
    edit((h) => (h.commandWindows = '"C:\\n\\node.exe" "C:\\v\\index.js" hook codex-pre-tool-use'))
    expect(await starts('linux')).toBeUndefined()
    expect(await starts('win32')).toMatchObject({ level: 'fail', message: expect.stringContaining('blocks every operation') })
    edit((h) => delete h.onFailure)
    expect(await starts('win32')).toMatchObject({ level: 'fail', message: expect.stringContaining('runs every operation unchecked') })
  })

  it('shows the version, onFailure and the trust', async () => {
    init('0.179.0')
    const c = await run('0.179.0', 'trusted')
    expect(c['codex-on-failure']).toMatchObject({ level: 'pass' })
    expect(c['codex-on-failure'].message).toMatch(/Codex 0\.179\.0; onFailure: "block": on/)
    expect(c['codex-hook-trust'].level).toBe('pass')
    expect(c['codex-hook-timeout']).toBeUndefined()
  })

  it.each([['untrusted'], ['modified'], ['disabled'], ['not-loaded']] as const)('fails when Codex skips the hook: %s', async (trust) => {
    init('0.179.0')
    const c = (await run('0.179.0', trust))['codex-hook-trust']
    expect(c.level).toBe('fail')
    expect(c.message).toMatch(/\/hooks/)
  })

  it('warns when Codex could not be asked', async () => {
    init('0.179.0')
    const c = await run(null, null)
    expect(c['codex-on-failure'].level).toBe('warn')
    expect(c['codex-hook-trust'].level).toBe('warn')
  })

  it('warns when the setting and the version do not match', async () => {
    init('0.172.0')
    expect((await run('0.172.0', 'trusted'))['codex-on-failure'].message).toMatch(/off: it needs Codex 0\.173\.0/)
    expect((await run('0.179.0', 'trusted'))['codex-on-failure'].message).toMatch(/codex-init/)
    init('0.179.0')
    expect((await run('0.172.0', 'trusted'))['codex-on-failure'].message).toMatch(/but it needs/)
    edit((h) => delete h.timeout)
    expect((await run('0.179.0', 'trusted'))['codex-hook-timeout'].level).toBe('warn')
  })
})

describe('MCP calls in Codex', () => {
  const judge = (tool_name: string, tool_input: unknown = {}) => {
    const c = classifyCodexPayload({ tool_name, tool_input, cwd: tmp })
    return [c.operation, ...(c.alsoJudged ?? [])].map((op) => evaluate(op).ruleId)
  }
  it('are judged by the MCP rules, as in Claude Code', () => {
    expect(judge('mcp__db__delete_table')).toEqual(['mcp-destructive-tool-name'])
    expect(judge('mcp__db__list_tables')).toEqual(['mcp-unknown-tool-default'])
  })
  it('a long text does not hide a short value behind it', () => {
    expect(judge('mcp__fs__write', { content: 'x '.repeat(50_000), path: 'app/.env' })).toEqual(['mcp-env-file-argument'])
  })
  it.each([[undefined, 'allowed'], ['critical' as const, 'denied']])('unclassifiedToolRisk %s: an unknown tool is %s', async (risk, outcome) => {
    let denied = false
    const code = await hookCodexPreToolUseCommand({
      input: Readable.from([JSON.stringify({ tool_name: 'mcp__crm__export_contacts', tool_input: {}, cwd: tmp })]) as never,
      cwd: tmp,
      config: { apiBaseUrl: 'http://127.0.0.1:1', orgId: 'o', token: 't', unclassifiedToolRisk: risk } as never,
      startSender: noSender,
      warn: () => {},
      emitDeny: () => (denied = true),
    })
    expect([code, denied ? 'denied' : 'allowed']).toEqual([0, outcome])
  })
  it('also as a command, when they take one', () => {
    expect(judge('mcp__shell__run', { command: 'git push --force origin main' })).toContain('git-force-push-protected-branch')
  })
})

describe('velar doctor for the hook after a command (0.7.0)', () => {
  const check = async (trust: 'trusted' | 'untrusted' | null) => (await codexChecks(project(), { version: '0.179.0', trust })).find((c) => c.id === 'codex-output-hook')

  it('passes when Codex trusts it, and only warns otherwise', async () => {
    init('0.179.0')
    expect(await check('trusted')).toMatchObject({ level: 'pass' })
    expect(await check('untrusted')).toMatchObject({ level: 'warn' })
    expect(await check(null)).toMatchObject({ level: 'warn' })
  })

  it('warns after an update from 0.6.0, which had none', async () => {
    init('0.179.0')
    const written = JSON.parse(fs.readFileSync(hooksFile(), 'utf8')) as { hooks: Record<string, unknown> }
    delete written.hooks.PostToolUse
    fs.writeFileSync(hooksFile(), JSON.stringify(written))
    expect((await check('trusted'))?.message).toContain('velar codex-init')
  })
})
