import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { recordLifecycleMilestone, buildLifecycleEvent, flushLifecycleQueue, sendLifecycleEvent } from '../src/lifecycle'
import { lifecycleEventSchema } from '@usevelar/shared'

let tmpDir: string

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-lifecycle-test-'))
})

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

const CONFIG = { apiBaseUrl: 'https://api.velar.test', token: 'vlr_test' }

describe('buildLifecycleEvent', () => {
  it('produces a schema-valid event', () => {
    const event = buildLifecycleEvent('init_success', { tenantId: 'org_1', projectName: 'acme' })
    expect(() => lifecycleEventSchema.parse(event)).not.toThrow()
  })

  it('pseudonymizes the project name, never sending it raw', () => {
    const event = buildLifecycleEvent('init_success', { tenantId: 'org_1', projectName: 'acme-corp' })
    expect(JSON.stringify(event)).not.toContain('acme-corp')
  })
})

describe('recordLifecycleMilestone — not logged in', () => {
  it('does nothing at all (no queue file created) when tenantId is undefined', async () => {
    await recordLifecycleMilestone(tmpDir, 'init_success', { tenantId: undefined, projectName: 'acme' })
    expect(fs.existsSync(path.join(tmpDir, 'queue', 'lifecycle-pending.jsonl'))).toBe(false)
  })
})

describe('recordLifecycleMilestone — logged in, non-"first" types fire every time', () => {
  it('queues an event each time init_success is recorded', async () => {
    await recordLifecycleMilestone(tmpDir, 'init_success', { tenantId: 'org_1', projectName: 'acme' })
    await recordLifecycleMilestone(tmpDir, 'init_success', { tenantId: 'org_1', projectName: 'acme' })
    const raw = fs.readFileSync(path.join(tmpDir, 'queue', 'lifecycle-pending.jsonl'), 'utf8')
    const lines = raw.split('\n').filter((l) => l.trim())
    expect(lines).toHaveLength(2)
  })

  it('sends immediately when a reporterConfig is provided, then clears the queue', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true })
    await recordLifecycleMilestone(
      tmpDir,
      'doctor_pass',
      { tenantId: 'org_1', projectName: 'acme' },
      { reporterConfig: CONFIG, fetchImpl: fetchImpl as unknown as typeof fetch },
    )
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://api.velar.test/api/v1/lifecycle',
      expect.objectContaining({ method: 'POST' }),
    )
    const raw = fs.readFileSync(path.join(tmpDir, 'queue', 'lifecycle-pending.jsonl'), 'utf8')
    expect(raw.trim()).toBe('')
  })
})

describe('recordLifecycleMilestone — "first_*" types fire at most once, permanently', () => {
  it('only queues first_real_critical_block once across repeated calls', async () => {
    await recordLifecycleMilestone(tmpDir, 'first_real_critical_block', { tenantId: 'org_1', projectName: 'acme' })
    await recordLifecycleMilestone(tmpDir, 'first_real_critical_block', { tenantId: 'org_1', projectName: 'acme' })
    await recordLifecycleMilestone(tmpDir, 'first_real_critical_block', { tenantId: 'org_1', projectName: 'acme' })
    const raw = fs.readFileSync(path.join(tmpDir, 'queue', 'lifecycle-pending.jsonl'), 'utf8')
    const lines = raw.split('\n').filter((l) => l.trim())
    expect(lines).toHaveLength(1)
  })

  it('tracks first_real_decision and first_real_critical_block as independently-dedup\'d types', async () => {
    await recordLifecycleMilestone(tmpDir, 'first_real_decision', { tenantId: 'org_1', projectName: 'acme' })
    await recordLifecycleMilestone(tmpDir, 'first_real_critical_block', { tenantId: 'org_1', projectName: 'acme' })
    const raw = fs.readFileSync(path.join(tmpDir, 'queue', 'lifecycle-pending.jsonl'), 'utf8')
    const lines = raw.split('\n').filter((l) => l.trim())
    expect(lines).toHaveLength(2)
  })

  it('records the "fired" state locally even when NOT logged in, so a later login does not misreport a stale first event as fresh', async () => {
    // Fires (and would be recorded as "already happened") while logged out.
    await recordLifecycleMilestone(tmpDir, 'first_real_critical_block', { tenantId: undefined, projectName: 'acme' })
    expect(fs.existsSync(path.join(tmpDir, 'queue', 'lifecycle-pending.jsonl'))).toBe(false) // nothing sent/queued

    // Now logged in -- the SAME milestone must not fire again as if it were the first time.
    await recordLifecycleMilestone(tmpDir, 'first_real_critical_block', { tenantId: 'org_1', projectName: 'acme' })
    expect(fs.existsSync(path.join(tmpDir, 'queue', 'lifecycle-pending.jsonl'))).toBe(false)
  })

  it('persists dedup state in .velar/lifecycle-state.json', async () => {
    await recordLifecycleMilestone(tmpDir, 'first_real_decision', { tenantId: 'org_1', projectName: 'acme' })
    const state = JSON.parse(fs.readFileSync(path.join(tmpDir, 'lifecycle-state.json'), 'utf8'))
    expect(state.firedTypes).toContain('first_real_decision')
  })
})

const queued = () => {
  const file = path.join(tmpDir, 'queue', 'lifecycle-pending.jsonl')
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l)) : []
}
const answering = (...answers: Array<[number, unknown?]>) =>
  vi.fn().mockImplementation(async () => {
    const [status, body] = answers.length > 1 ? answers.shift()! : answers[0]
    return new Response(body === undefined ? '<html>' : JSON.stringify(body), { status })
  }) as unknown as typeof fetch

describe('steps before an account is connected (init, then login)', () => {
  it('are kept, and queued by the first call after that, with the time they happened', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-25T00:00:00Z') })
    try {
      for (const type of ['test_pass', 'init_success', 'init_success'] as const) await recordLifecycleMilestone(tmpDir, type, { projectName: 'acme' })
      expect(queued()).toEqual([])
      vi.setSystemTime(new Date('2026-12-25T01:00:00Z'))
      await recordLifecycleMilestone(tmpDir, 'first_real_decision', { tenantId: 'org_1', projectName: 'acme' })
      await recordLifecycleMilestone(tmpDir, 'first_real_decision', { tenantId: 'org_1', projectName: 'acme' })
      expect(queued().map((e) => [e.eventType, e.occurredAt.slice(11, 13), e.tenantId])).toEqual([
        ['test_pass', '00', 'org_1'],
        ['init_success', '00', 'org_1'],
        ['first_real_decision', '01', 'org_1'],
      ])
      for (const e of queued()) expect(lifecycleEventSchema.safeParse(e).success).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('also when the first real decision came before the account', async () => {
    await recordLifecycleMilestone(tmpDir, 'init_success', { projectName: 'acme' })
    await recordLifecycleMilestone(tmpDir, 'first_real_decision', { projectName: 'acme' })
    await recordLifecycleMilestone(tmpDir, 'first_real_decision', { tenantId: 'org_1', projectName: 'acme' })
    expect(queued().map((e) => e.eventType)).toEqual(['init_success'])
  })
})

describe('flushLifecycleQueue', () => {
  const fill = async (n: number) => {
    for (let k = 0; k < n; k++) await recordLifecycleMilestone(tmpDir, 'init_success', { tenantId: 'org_1', projectName: 'acme' })
  }

  it.each([
    [403, 'org_mismatch'],
    [400, 'invalid_payload'],
  ])('drops one the server will never take (%i %s), and sends the rest', async (status, error) => {
    await fill(3)
    const fetchImpl = answering([status, { error }], [202, { ok: true }])
    await flushLifecycleQueue(tmpDir, CONFIG, fetchImpl)
    expect(fetchImpl).toHaveBeenCalledTimes(3)
    expect(queued()).toEqual([])
  })

  it.each<[number, unknown?]>([[401, { error: 'invalid_token' }], [429, { error: 'rate_limited' }], [500], [403], [403, 'denied by policy']])('keeps all of them after %i %o (a proxy is not the server)', async (status, body) => {
    await fill(2)
    const fetchImpl = answering([status, body])
    await flushLifecycleQueue(tmpDir, CONFIG, fetchImpl)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(queued()).toHaveLength(2)
  })

  it('keeps one that another hook adds while this one is sending', async () => {
    await fill(1)
    const fetchImpl = vi.fn().mockImplementation(async () => {
      await recordLifecycleMilestone(tmpDir, 'first_real_critical_block', { tenantId: 'org_1', projectName: 'acme' })
      return { ok: true, status: 200 }
    }) as unknown as typeof fetch
    await flushLifecycleQueue(tmpDir, CONFIG, fetchImpl)
    expect(queued().map((e) => e.eventType)).toEqual(['first_real_critical_block'])
  })

  it('keeps what belongs to another organization than the login, and sends the rest', async () => {
    await fill(1)
    await recordLifecycleMilestone(tmpDir, 'init_success', { tenantId: 'org_2', projectName: 'acme' })
    const fetchImpl = answering([202, {}])
    await flushLifecycleQueue(tmpDir, { ...CONFIG, orgId: 'org_2' }, fetchImpl)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(queued().map((e) => e.tenantId)).toEqual(['org_1'])
  })

  it('stops at the time limit', async () => {
    await fill(2)
    const fetchImpl = answering([200, {}])
    await flushLifecycleQueue(tmpDir, CONFIG, fetchImpl, Date.now() - 1)
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(queued()).toHaveLength(2)
  })
})

describe('sendLifecycleEvent', () => {
  it('posts to /api/v1/lifecycle and returns true on 2xx', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true })
    const event = buildLifecycleEvent('test_pass', { tenantId: 'org_1', projectName: 'acme' })
    const ok = await sendLifecycleEvent(CONFIG, event, fetchImpl as unknown as typeof fetch)
    expect(ok).toBe(true)
  })

  it('never throws on a network error', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('offline'))
    const event = buildLifecycleEvent('test_pass', { tenantId: 'org_1', projectName: 'acme' })
    await expect(sendLifecycleEvent(CONFIG, event, fetchImpl as unknown as typeof fetch)).resolves.toBe(false)
  })
})
