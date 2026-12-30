import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ActionEnvelope } from '@usevelar/shared'
import { computeActor, withKeyedActor } from '../src/actor-key'
import { appendToQueue } from '../src/queue'
import { flushQueue, flushReports } from '../src/reporter'
import { buildLifecycleEvent, recordLifecycleMilestone } from '../src/lifecycle'

let home: string
const keyFile = () => path.join(home, '.velar', 'actor-key')
/** What was sent before 0.5.0: anyone could compute it from a guessed name. */
const oldForm = () => crypto.createHash('sha256').update(`${os.hostname()}:${os.userInfo().username}`).digest('hex').slice(0, 32)

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-actor-'))
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(home, { recursive: true, force: true })
})

describe('computeActor', () => {
  it('is an HMAC under a random key that only this machine has', () => {
    const actor = computeActor(home)
    expect(actor).toMatch(/^[0-9a-f]{64}$/)
    const key = fs.readFileSync(keyFile(), 'utf8').trim()
    expect(key).toMatch(/^[0-9a-f]{64}$/)
    expect(actor).toBe(crypto.createHmac('sha256', Buffer.from(key, 'hex')).update(`${os.hostname()}:${os.userInfo().username}`).digest('hex'))
    expect(actor).not.toContain(key)
    expect(actor).not.toContain(oldForm())
    if (process.platform !== 'win32') expect(fs.statSync(keyFile()).mode & 0o777).toBe(0o600)
    expect(fs.readdirSync(path.dirname(keyFile()))).toEqual(['actor-key'])
  })

  it('stays the same on one machine and differs on another', () => {
    const first = computeActor(home)
    expect(computeActor(home)).toBe(first)
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-actor-other-'))
    expect(computeActor(other)).not.toBe(first)
    fs.rmSync(other, { recursive: true, force: true })
  })

  it.each(['', 'not a key', 'ab'.repeat(31)])('replaces a file that holds no key (%j)', (content) => {
    fs.mkdirSync(path.dirname(keyFile()))
    fs.writeFileSync(keyFile(), content)
    const actor = computeActor(home)
    expect(actor).toMatch(/^[0-9a-f]{64}$/)
    expect(computeActor(home)).toBe(actor)
    expect(fs.readdirSync(path.dirname(keyFile()))).toEqual(['actor-key'])
  })

  it.skipIf(process.platform === 'win32')('closes a key file that others could read', () => {
    const actor = computeActor(home)
    fs.chmodSync(keyFile(), 0o644)
    expect(computeActor(home)).toBe(actor)
    expect(fs.statSync(keyFile()).mode & 0o777).toBe(0o600)
  })

  it('without a key it is "unknown", never the old form', () => {
    // A file where the folder should be: no key can be made there.
    fs.writeFileSync(path.join(home, '.velar'), 'x')
    expect(computeActor(home)).toBe('unknown')
    fs.rmSync(path.join(home, '.velar'))
    // A folder where the key should be.
    fs.mkdirSync(keyFile(), { recursive: true })
    expect(computeActor(home)).toBe('unknown')
  })

  it('hooks that start at the same time agree on one key', async () => {
    const script = `const { computeActor } = require(${JSON.stringify(path.resolve(__dirname, '..', 'dist', 'actor-key.js'))}); process.stdout.write(computeActor(${JSON.stringify(home)}))`
    const actors = await Promise.all(
      Array.from(
        { length: 12 },
        () =>
          new Promise<string>((resolve) => {
            const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'inherit'] })
            let out = ''
            child.stdout.on('data', (d) => (out += d))
            child.on('close', () => resolve(out))
          }),
      ),
    )
    expect(new Set(actors)).toEqual(new Set([computeActor(home)]))
  })
})

describe('events queued by an older version', () => {
  const config = { apiBaseUrl: 'https://velar.test', token: 'vlr_not_a_real_token_1234' }
  const event = (actor: string) => ({ actionId: crypto.randomUUID(), actor }) as unknown as ActionEnvelope

  it('go out with the keyed actor', async () => {
    const velarDir = path.join(home, 'project', '.velar')
    appendToQueue(velarDir, event(oldForm()))
    appendToQueue(velarDir, event('unknown'))
    const sent: string[] = []
    await flushQueue(velarDir, config, (async (_url: string, init: { body: string }) => {
      sent.push(init.body)
      return { ok: true }
    }) as unknown as typeof fetch)
    expect(sent.map((b) => JSON.parse(b).actor)).toEqual([computeActor(), 'unknown'])
    expect(sent.join()).not.toContain(oldForm())
  })

  it('leaves every other actor alone', () => {
    const keyed = { actor: 'a'.repeat(64) }
    expect(withKeyedActor(keyed)).toBe(keyed)
  })

  it('a milestone that init only queued goes out after the next reported operation', async () => {
    const velarDir = path.join(home, 'project', '.velar')
    await recordLifecycleMilestone(velarDir, 'init_success', { tenantId: 'org_1', projectName: 'p' })
    const urls: string[] = []
    const fetchImpl = (async (url: string) => {
      urls.push(url)
      return { ok: true }
    }) as unknown as typeof fetch
    appendToQueue(velarDir, event('unknown'))
    await flushReports(velarDir, config, fetchImpl, Date.now() + 10_000)
    expect(urls).toEqual(['https://velar.test/api/v1/events', 'https://velar.test/api/v1/lifecycle'])
    appendToQueue(velarDir, event('unknown'))
    await flushReports(velarDir, config, fetchImpl, Date.now() + 10_000)
    expect(urls).toHaveLength(3)
  })

  it('and waits when the time for reporting is used up', async () => {
    const velarDir = path.join(home, 'project', '.velar')
    await recordLifecycleMilestone(velarDir, 'init_success', { tenantId: 'org_1', projectName: 'p' })
    const fetchImpl = vi.fn(async () => ({ ok: true })) as unknown as typeof fetch
    appendToQueue(velarDir, event('unknown'))
    expect(await flushReports(velarDir, config, fetchImpl, Date.now() - 1)).toBe('time')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('a milestone carries the keyed actor as well', () => {
    expect(buildLifecycleEvent('init_success', { tenantId: 'org_1', projectName: 'p' }).actor).toBe(computeActor())
  })
})
