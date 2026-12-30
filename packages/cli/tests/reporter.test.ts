import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { flushReports, sendEvent, flushQueue } from '../src/reporter'
import { reportEvent } from '../src/report-sender'
import { appendToQueue, readQueue, readRefused } from '../src/queue'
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

  it('no connection: says so, and nothing is thrown', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('network down'))
    expect(await sendEvent(CONFIG, fakeEvent('e1'), fetchImpl as unknown as typeof fetch)).toBe('no-connection')
  })

  it.each([400, 401, 403, 404, 429, 500, 503])('the answer %i: the number', async (status) => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response('{"error":"x"}', { status }))
    expect(await sendEvent(CONFIG, fakeEvent('e1'), fetchImpl as unknown as typeof fetch)).toBe(status)
  })

  it('no answer: waits 10 seconds, not 1.5, and gives the connection up', async () => {
    vi.useFakeTimers()
    try {
      let given: AbortSignal | undefined
      const fetchImpl = ((_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          given = init.signal ?? undefined
          given?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
        })) as unknown as typeof fetch
      const answer = vi.fn()
      void sendEvent(CONFIG, fakeEvent('e1'), fetchImpl).then(answer)
      await vi.advanceTimersByTimeAsync(9_900)
      expect(answer).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(200)
      expect(answer).toHaveBeenCalledExactlyOnceWith('timeout')
      expect(given?.aborted).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('reportEvent — what a hook does', () => {
  it('writes the event into the queue and starts the sender, nothing else', () => {
    const startSender = vi.fn()
    reportEvent(tmpDir, fakeEvent('e1'), { startSender })
    expect(readQueue(tmpDir).map((e) => e.actionId)).toEqual(['e1'])
    expect(startSender).toHaveBeenCalledExactlyOnceWith(tmpDir)
  })

  it('never throws: a sender that cannot be started, a queue that cannot be written', () => {
    reportEvent(tmpDir, fakeEvent('e1'), {
      startSender: () => {
        throw new Error('EAGAIN')
      },
    })
    expect(readQueue(tmpDir)).toHaveLength(1)
    const file = path.join(tmpDir, 'a-file')
    fs.writeFileSync(file, '')
    const startSender = vi.fn()
    reportEvent(file, fakeEvent('e2'), { startSender })
    expect(startSender).not.toHaveBeenCalled()
  })
})

describe('flushQueue', () => {
  it('sends queued events oldest-first and removes each on success', async () => {
    appendToQueue(tmpDir, fakeEvent('e1'))
    appendToQueue(tmpDir, fakeEvent('e2'))
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true })

    const result = await flushQueue(tmpDir, CONFIG, fetchImpl as unknown as typeof fetch)
    expect(result).toEqual({ sent: 2, refused: 0, remaining: 0, stopped: false })
    expect(readQueue(tmpDir)).toEqual([])
  })

  it('an answer that is the same for every record: stops, leaving the rest queued in order', async () => {
    appendToQueue(tmpDir, fakeEvent('e1'))
    appendToQueue(tmpDir, fakeEvent('e2'))
    appendToQueue(tmpDir, fakeEvent('e3'))

    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce({ ok: true }) // e1 succeeds
      .mockResolvedValueOnce({ ok: false, status: 401 }) // e2 fails -> stop

    const result = await flushQueue(tmpDir, CONFIG, fetchImpl as unknown as typeof fetch)
    expect(result).toEqual({ sent: 1, refused: 0, remaining: 2, stopped: true })
    expect(readQueue(tmpDir).map((e) => e.actionId)).toEqual(['e2', 'e3'])
  })

  it('passes over what belongs to another organization, and sends it after a login to that one', async () => {
    const other = (id: string) => ({ ...fakeEvent(id), tenantId: 'org_old' })
    appendToQueue(tmpDir, other('old1'))
    appendToQueue(tmpDir, fakeEvent('new1'))
    appendToQueue(tmpDir, other('old2'))
    appendToQueue(tmpDir, fakeEvent('new2'))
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
      for (const id of ids) appendToQueue(tmpDir, fakeEvent(id))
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

    it('the next record goes out as well, and the count adds up', async () => {
      const soon = Date.now() + 10_000
      await queue('e1', 'e2')
      expect(await flushReports(tmpDir, CONFIG, server(400, ['e1']), soon)).toBe('done')
      await queue('e3')
      expect(await flushReports(tmpDir, CONFIG, server(400, ['e3']), soon)).toBe('done')
      expect(readQueue(tmpDir)).toEqual([])
      expect(readRefused(tmpDir).count).toBe(2)
    })

    it.each([401, 403, 404, 429])('%i: stops there and keeps everything', async (status) => {
      await queue('e1', 'e2', 'e3')
      expect(await flushQueue(tmpDir, CONFIG, server(status, ['e2']))).toEqual({ sent: 1, refused: 0, remaining: 2, stopped: true })
      expect(readQueue(tmpDir).map((e) => e.actionId)).toEqual(['e2', 'e3'])
      expect(readRefused(tmpDir)).toEqual({ count: 0, lastAt: null })
    })

    it.each([500, 503])('%i for one record: tries it three times, sends the others and keeps this one', async (status) => {
      await queue('e1', 'e2', 'e3')
      const fetchImpl = server(status, ['e1'])
      expect(await flushQueue(tmpDir, CONFIG, fetchImpl)).toEqual({ sent: 2, refused: 0, remaining: 1, stopped: true })
      expect(fetchImpl).toHaveBeenCalledTimes(5)
      expect(readQueue(tmpDir).map((e) => e.actionId)).toEqual(['e1'])
      expect(readRefused(tmpDir)).toEqual({ count: 0, lastAt: null })
    })

    it('no connection after a refused one: that one is out, the rest stays', async () => {
      await queue('e1', 'e2', 'e3')
      const fetchImpl = vi.fn().mockResolvedValueOnce({ ok: false, status: 400 }).mockRejectedValue(new Error('offline'))
      expect(await flushQueue(tmpDir, CONFIG, fetchImpl as unknown as typeof fetch)).toEqual({ sent: 0, refused: 1, remaining: 2, stopped: true })
    })

    it('stops at the deadline, also while records are refused', async () => {
      await queue('e1', 'e2')
      expect(await flushQueue(tmpDir, CONFIG, server(400, ['e1', 'e2']), Date.now() - 1)).toEqual({ sent: 0, refused: 0, remaining: 2, stopped: true, timeUp: true })
    })

    it('the same one, refused twice at the same time, counts once; broken lines do not count', () => {
      fs.mkdirSync(path.join(tmpDir, 'queue'))
      fs.writeFileSync(path.join(tmpDir, 'queue', 'refused.jsonl'), '{"actionId":"a","at":"2026-12-27T01:00:00.000Z"}\n{"actionId":"a","at":"2026-12-27T01:00:01.000Z"}\n{"act\n\nnull\n')
      expect(readRefused(tmpDir)).toEqual({ count: 1, lastAt: '2026-12-27T01:00:01.000Z' })
    })
  })
})
