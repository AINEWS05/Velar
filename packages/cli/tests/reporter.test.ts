import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { reportEvent, sendEvent, flushQueue } from '../src/reporter'
import { readQueue, readRefused } from '../src/queue'
import type { ActionEnvelope } from '@usevelar/shared'

let tmpDir: string

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-reporter-test-'))
})

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

function fakeEvent(actionId: string): ActionEnvelope {
  return {
    envelopeVersion: 1,
    actionId,
    tenantId: 'org_1',
    projectPseudonym: 'pseudo',
    actor: 'hash',
    agent: 'claude-code',
    agentVersion: null,
    actionType: 'file_read',
    targetClass: 'generic',
    environment: 'unknown',
    canonicalizedParameterDigest: null,
    riskFactors: [],
    riskLevel: 'allow',
    matchedRuleIds: ['r'],
    policyVersion: '0.2.0',
    requestedAt: new Date().toISOString(),
    expiry: null,
    nonce: 'n',
    decision: 'allowed',
    decisionSource: 'local_rule_engine',
    approver: null,
    resultStatus: 'decided',
    durationMs: 5,
    errorClass: null,
    cliVersion: '0.2.0',
  }
}

const CONFIG = { apiBaseUrl: 'https://api.velar.test', token: 'vlr_test' }

describe('sendEvent', () => {
  it('a 2xx response: sent', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true })
    const ok = await sendEvent(CONFIG, fakeEvent('e1'), fetchImpl as unknown as typeof fetch)
    expect(ok).toBe('sent')
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://api.velar.test/api/v1/events',
      expect.objectContaining({ method: 'POST' }),
    )
  })

  it('a network error: failed, and nothing is thrown', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('network down'))
    const ok = await sendEvent(CONFIG, fakeEvent('e1'), fetchImpl as unknown as typeof fetch)
    expect(ok).toBe('failed')
  })

  it.each([
    [400, 'refused'],
    [401, 'failed'],
    [403, 'failed'],
    [404, 'failed'],
    [429, 'failed'],
    [500, 'failed'],
    [503, 'failed'],
  ])('the answer %i: %s', async (status, result) => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: false, status })
    expect(await sendEvent(CONFIG, fakeEvent('e1'), fetchImpl as unknown as typeof fetch)).toBe(result)
  })
})

describe('reportEvent — queue-first, never throws', () => {
  it('queues the event even when there is no config (not logged in)', async () => {
    await reportEvent(tmpDir, null, fakeEvent('e1'))
    expect(readQueue(tmpDir).map((e) => e.actionId)).toEqual(['e1'])
  })

  it('queues then immediately removes the event on a successful send', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true })
    await reportEvent(tmpDir, CONFIG, fakeEvent('e1'), fetchImpl as unknown as typeof fetch)
    expect(readQueue(tmpDir)).toEqual([])
  })

  it('leaves the event queued when the send fails — decision is unaffected either way', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('offline'))
    await expect(reportEvent(tmpDir, CONFIG, fakeEvent('e1'), fetchImpl as unknown as typeof fetch)).resolves.toBeUndefined()
    expect(readQueue(tmpDir).map((e) => e.actionId)).toEqual(['e1'])
  })
})

describe('flushQueue', () => {
  it('sends queued events oldest-first and removes each on success', async () => {
    await reportEvent(tmpDir, null, fakeEvent('e1'))
    await reportEvent(tmpDir, null, fakeEvent('e2'))
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true })

    const result = await flushQueue(tmpDir, CONFIG, fetchImpl as unknown as typeof fetch)
    expect(result).toEqual({ sent: 2, refused: 0, remaining: 0, stopped: false })
    expect(readQueue(tmpDir)).toEqual([])
  })

  it('stops at the first failure, leaving the rest queued in order', async () => {
    await reportEvent(tmpDir, null, fakeEvent('e1'))
    await reportEvent(tmpDir, null, fakeEvent('e2'))
    await reportEvent(tmpDir, null, fakeEvent('e3'))

    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce({ ok: true }) // e1 succeeds
      .mockResolvedValueOnce({ ok: false }) // e2 fails -> stop

    const result = await flushQueue(tmpDir, CONFIG, fetchImpl as unknown as typeof fetch)
    expect(result).toEqual({ sent: 1, refused: 0, remaining: 2, stopped: true })
    expect(readQueue(tmpDir).map((e) => e.actionId)).toEqual(['e2', 'e3'])
  })

  it('passes over what belongs to another organization, and sends it after a login to that one', async () => {
    const other = (id: string) => ({ ...fakeEvent(id), tenantId: 'org_old' })
    await reportEvent(tmpDir, null, other('old1'))
    await reportEvent(tmpDir, null, fakeEvent('new1'))
    await reportEvent(tmpDir, null, other('old2'))
    await reportEvent(tmpDir, null, fakeEvent('new2'))
    // The server's own answer to a record of another organization.
    const server = (org: string) =>
      vi.fn().mockImplementation(async (_url: string, init: { body: string }) =>
        JSON.parse(init.body).tenantId === org ? { ok: true } : { ok: false, status: 403, json: async () => ({ error: 'org_mismatch' }) },
      )

    const now = server('org_1')
    expect(await flushQueue(tmpDir, { ...CONFIG, orgId: 'org_1' }, now as unknown as typeof fetch)).toEqual({ sent: 2, refused: 0, remaining: 2, stopped: false })
    expect(now).toHaveBeenCalledTimes(2)
    expect(readQueue(tmpDir).map((e) => e.actionId)).toEqual(['old1', 'old2'])

    expect(await flushQueue(tmpDir, { ...CONFIG, orgId: 'org_old' }, server('org_old') as unknown as typeof fetch)).toEqual({ sent: 2, refused: 0, remaining: 0, stopped: false })
  })

  describe('a server that does not take one record', () => {
    /** Answers with `status` to the records in `bad`, and takes the others. */
    const server = (status: number, bad: string[]) =>
      vi.fn().mockImplementation(async (_url: string, init: { body: string }) => (bad.includes(JSON.parse(init.body).actionId) ? { ok: false, status, json: async () => ({ error: 'invalid_payload' }) } : { ok: true, status: 200 })) as unknown as typeof fetch
    const queue = async (...ids: string[]) => {
      for (const id of ids) await reportEvent(tmpDir, null, fakeEvent(id))
    }

    it('400: takes it out, counts it and goes on', async () => {
      await queue('e1', 'e2', 'e3', 'e4')
      expect(await flushQueue(tmpDir, CONFIG, server(400, ['e1', 'e3']))).toEqual({ sent: 2, refused: 2, remaining: 0, stopped: false })
      expect(readQueue(tmpDir)).toEqual([])
      expect(readRefused(tmpDir)).toEqual({ count: 2, lastAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) })
      // The ids and the times, nothing of what the records say.
      const kept = fs.readFileSync(path.join(tmpDir, 'queue', 'refused.jsonl'), 'utf8').trim().split('\n').map((l) => Object.keys(JSON.parse(l)))
      expect(kept).toEqual([['actionId', 'at'], ['actionId', 'at']])
    })

    it('the next record goes out through reportEvent, and the count adds up', async () => {
      await queue('e1')
      await reportEvent(tmpDir, CONFIG, fakeEvent('e2'), server(400, ['e1']))
      await reportEvent(tmpDir, CONFIG, fakeEvent('e3'), server(400, ['e3']))
      expect(readQueue(tmpDir)).toEqual([])
      expect(readRefused(tmpDir).count).toBe(2)
    })

    it.each([401, 403, 429, 500, 503])('%i: stops there and keeps everything', async (status) => {
      await queue('e1', 'e2', 'e3')
      expect(await flushQueue(tmpDir, CONFIG, server(status, ['e2']))).toEqual({ sent: 1, refused: 0, remaining: 2, stopped: true })
      expect(readQueue(tmpDir).map((e) => e.actionId)).toEqual(['e2', 'e3'])
      expect(readRefused(tmpDir)).toEqual({ count: 0, lastAt: null })
    })

    it('no connection after a refused one: that one is out, the rest stays', async () => {
      await queue('e1', 'e2', 'e3')
      const fetchImpl = vi.fn().mockResolvedValueOnce({ ok: false, status: 400 }).mockRejectedValue(new Error('offline'))
      expect(await flushQueue(tmpDir, CONFIG, fetchImpl as unknown as typeof fetch)).toEqual({ sent: 0, refused: 1, remaining: 2, stopped: true })
    })

    it('stops at the deadline, also while records are refused', async () => {
      await queue('e1', 'e2')
      expect(await flushQueue(tmpDir, CONFIG, server(400, ['e1', 'e2']), Date.now() - 1)).toEqual({ sent: 0, refused: 0, remaining: 2, stopped: true })
    })

    it('the same one, refused twice at the same time, counts once; broken lines do not count', () => {
      fs.mkdirSync(path.join(tmpDir, 'queue'))
      fs.writeFileSync(path.join(tmpDir, 'queue', 'refused.jsonl'), '{"actionId":"a","at":"2026-12-27T01:00:00.000Z"}\n{"actionId":"a","at":"2026-12-27T01:00:01.000Z"}\n{"act\n\nnull\n')
      expect(readRefused(tmpDir)).toEqual({ count: 1, lastAt: '2026-12-27T01:00:01.000Z' })
    })
  })
})
