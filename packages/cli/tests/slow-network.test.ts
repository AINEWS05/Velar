import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ActionEnvelope } from '@usevelar/shared'
import { appendToQueue, QUEUE_MAX, readQueue } from '../src/queue'
import { claimSending, reportEvent } from '../src/report-sender'
import { sendReports } from '../src/send-reports'

/**
 * Up to 0.7.2 the sender gave an answer 1.5 seconds and ended with the first one
 * that took longer. On a computer with an unstable network (WSL) none of 1000
 * records arrived (2026-12-30). First with a clock that the test moves, because
 * a long queue takes minutes; then the built program with a server on this
 * computer.
 */
const ORG = 'org_test'
const TOKEN = 'vlr_not_a_real_token_1234'

const event = (actionId: string, requestedAt = new Date().toISOString()): ActionEnvelope => ({
  envelopeVersion: 1,
  actionId,
  tenantId: ORG,
  projectPseudonym: 'p'.repeat(64),
  actor: 'a'.repeat(64),
  agent: 'claude-code',
  agentVersion: null,
  actionType: 'bash',
  targetClass: 'generic',
  environment: 'unknown',
  canonicalizedParameterDigest: null,
  riskFactors: [],
  riskLevel: 'allow',
  matchedRuleIds: ['default-allow'],
  policyVersion: '0.8.0',
  requestedAt,
  expiry: null,
  nonce: 'n',
  decision: 'allowed',
  decisionSource: 'local_rule_engine',
  approver: null,
  resultStatus: 'decided',
  durationMs: 5,
  errorClass: null,
  cliVersion: '0.8.0',
})
const fill = (velarDir: string, n: number) => {
  fs.mkdirSync(path.join(velarDir, 'queue'), { recursive: true })
  fs.writeFileSync(path.join(velarDir, 'queue', 'pending.jsonl'), Array.from({ length: n }, (_, i) => JSON.stringify(event(`old-${i}`)) + '\n').join(''))
}
const folder = () => fs.mkdtempSync(path.join(os.tmpdir(), 'velar-slow-'))
const remove = (dir: string) => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })

/** What becomes of one request: the time until the answer, or no answer, with the record lost on the way there or the answer on the way back. */
type Fate = { ms: number; status?: number } | 'lost' | 'answer lost'

describe('1000 records wait, and somebody works: an operation every 20 seconds', () => {
  let root: string
  beforeEach(() => {
    root = folder()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  })
  afterEach(() => {
    vi.useRealTimers()
    remove(root)
  })

  /** Works for so many minutes. The server knows a record by its id, as the real one does. */
  async function work(minutes: number, fate: (n: number, nOfSender: number) => Fate) {
    const velarDir = path.join(root, '.velar')
    fill(velarDir, QUEUE_MAX)
    const counted = new Set<string>()
    const starts: number[] = []
    const onTheWay = new Set<string>()
    let most = 0
    let twice = 0
    let senders = 0
    const start = (dir: string): void => {
      const claim = claimSending(dir)
      if (claim === null) return
      // The file system does not know the clock of the test.
      fs.utimesSync(path.join(dir, 'queue', 'sender'), new Date(), new Date())
      senders++
      let mine = 0
      const fetchImpl = (async (_url: string, init: RequestInit) => {
        const id = JSON.parse(String(init.body)).actionId as string
        const what = fate(starts.length, mine++)
        starts.push(Date.now())
        if (onTheWay.has(id)) twice++
        onTheWay.add(id)
        most = Math.max(most, onTheWay.size)
        if (what === 'answer lost') counted.add(id)
        try {
          await new Promise<void>((resolve, reject) => {
            const timer = typeof what === 'object' ? setTimeout(resolve, what.ms) : undefined
            init.signal?.addEventListener('abort', () => (clearTimeout(timer), reject(new DOMException('aborted', 'AbortError'))))
          })
        } finally {
          onTheWay.delete(id)
        }
        const status = (what as { status?: number }).status ?? 202
        if (status === 202) counted.add(id)
        return new Response('{"ok":true}', { status })
      }) as unknown as typeof fetch
      void sendReports(dir, claim, { config: { token: TOKEN, orgId: ORG, apiBaseUrl: 'https://api.test' }, fetchImpl, startSender: start })
    }
    const waiting: number[] = []
    for (let m = 0; m < minutes; m++) {
      for (let i = 0; i < 3; i++) {
        reportEvent(velarDir, event(`new-${m}-${i}`), { startSender: start })
        await vi.advanceTimersByTimeAsync(20_000)
      }
      waiting.push(readQueue(velarDir).length)
    }
    const perMinute = Math.max(0, ...starts.map((at, i) => starts.slice(i).filter((t) => t < at + 60_000).length))
    const short = waiting.findIndex((n) => n < 20) + 1
    if (process.env.VELAR_SHOW_SPEED) console.log(`1000 waiting: short after ${short} minutes, ${senders} senders, ${starts.length} requests, at most ${perMinute} a minute and ${most} at once; ${waiting.join(' ')}`)
    return { waiting, short, counted, perMinute, most, twice, requests: starts.length }
  }

  it.each<[string, number, (n: number, nOfSender: number) => Fate]>([
    ['the first answer to a new process takes 4.5 seconds, the others 0.3', 6, (_n, mine) => ({ ms: mine === 0 ? 4500 : 300 })],
    ['every answer takes 3 seconds', 10, () => ({ ms: 3000 })],
    ['one of three gets no answer', 15, (n) => (n % 3 === 1 ? (n % 2 ? 'lost' : 'answer lost') : { ms: 300 })],
    ['three of ten get no answer, in no order', 15, (n) => (((n * 7919 + 13) * 104729) % 1000 < 300 ? (n % 2 ? 'lost' : 'answer lost') : { ms: 300 })],
    ['one of ten gets a fault of the server (500)', 8, (n) => ({ ms: 300, status: n % 10 === 4 ? 500 : 202 })],
  ])('%s: the queue gets shorter all the time, and is short within %i minutes', async (_what, within, fate) => {
    const r = await work(within, fate)
    expect(r.short).toBeGreaterThan(0)
    for (let i = 1; i < r.short; i++) expect(r.waiting[i]).toBeLessThan(r.waiting[i - 1])
    // Every record is with the server or still waits. The first operation found the queue full: one had no place any more.
    expect(r.counted.size + r.waiting[within - 1]).toBeGreaterThanOrEqual(QUEUE_MAX + within * 3 - 1)
    // The server takes 600 a minute from one organization, and there may be a second project.
    expect(r.perMinute).toBeLessThanOrEqual(301)
    expect(r.most).toBeLessThanOrEqual(8)
    // Never the same record twice at the same time.
    expect(r.twice).toBe(0)
  }, 60_000)

  it.each<[string, Fate, number]>([
    // Three tries, one after the other, then a pause of 30 seconds.
    ['no answer', 'lost', 6],
    ['the key is not valid (401)', { ms: 300, status: 401 }, 3],
    ['too many requests (429)', { ms: 300, status: 429 }, 3],
    ['a fault of the server (500)', { ms: 300, status: 500 }, 9],
  ])('%s, every time: few requests, and everything stays', async (_what, fate, perMinute) => {
    const r = await work(5, () => fate)
    expect(r.counted.size).toBe(0)
    expect(r.waiting).toEqual([QUEUE_MAX, QUEUE_MAX, QUEUE_MAX, QUEUE_MAX, QUEUE_MAX])
    expect(r.requests).toBeGreaterThanOrEqual(5)
    expect(r.perMinute).toBeLessThanOrEqual(perMinute)
    expect(r.most).toBe(1)
  }, 60_000)
})

const ENTRY = path.resolve(__dirname, '..', 'dist', 'index.js')
const SENDER = path.resolve(__dirname, '..', 'dist', 'send-reports.js')
type Answer = (n: number, res: http.ServerResponse, connection: number) => void
const answered = (res: http.ServerResponse, status = 202) => void res.writeHead(status, { 'content-type': 'application/json' }).end('{"ok":true}')

describe.concurrent('the built program, with a server on this computer', { timeout: 90_000 }, () => {
  /** `answer` gets the number of the request, and of the connection it came on. */
  async function withServer(answer: Answer, test: (p: Awaited<ReturnType<typeof open>>) => Promise<void>) {
    const p = await open(answer)
    try {
      await test(p)
    } finally {
      // A sender that still waits ends: its claim is gone with the folder.
      p.close()
      remove(p.home)
    }
  }
  async function open(answer: Answer) {
    const home = folder()
    const project = path.join(home, 'project')
    const velarDir = path.join(project, '.velar')
    fs.mkdirSync(path.join(home, '.velar'), { recursive: true })
    fs.mkdirSync(velarDir, { recursive: true })
    const ids: string[] = []
    const connections: number[] = []
    const sockets = new Map<Socket, number>()
    const server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (d) => (body += d))
      req.on('end', () => {
        // The milestones of the project have an address of their own.
        if (req.url !== '/api/v1/events') return answered(res)
        const on = sockets.get(req.socket) ?? sockets.size + 1
        sockets.set(req.socket, on)
        ids.push(JSON.parse(body).actionId)
        connections.push(on)
        answer(ids.length - 1, res, on)
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    fs.writeFileSync(path.join(home, '.velar', 'config.json'), JSON.stringify({ token: TOKEN, orgId: ORG, apiBaseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }))
    const env = { ...process.env, HOME: home, USERPROFILE: home, VELAR_LANG: 'en' }
    const hook = (command: string) =>
      new Promise<{ status: number | null; ms: number }>((resolve) => {
        const begun = performance.now()
        const child = spawn(process.execPath, [ENTRY, 'hook', 'pre-tool-use'], { cwd: project, env, stdio: ['pipe', 'ignore', 'ignore'] })
        child.stdin.end(JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's', cwd: project, tool_use_id: 't', tool_name: 'Bash', tool_input: { command } }))
        child.on('close', (status) => resolve({ status, ms: performance.now() - begun }))
      })
    /** The sender alone, until it ends. */
    const send = () => new Promise<void>((resolve) => void spawn(process.execPath, [SENDER, velarDir, claimSending(velarDir) as string], { env, stdio: 'ignore' }).on('close', () => resolve()))
    const last = () => JSON.parse(fs.readFileSync(path.join(velarDir, 'queue', 'last-send.json'), 'utf8'))
    const close = () => (server.closeAllConnections(), server.close())
    return { home, velarDir, ids, connections, hook, send, last, close }
  }
  const queue = (velarDir: string, n: number) => {
    for (let i = 0; i < n; i++) appendToQueue(velarDir, event(`w-${i}`))
  }

  it('the first answer takes 4.5 seconds: what the hook has queued arrives, once', async ({ expect }) => {
    await withServer(
      (n, res) => void setTimeout(() => answered(res), n === 0 ? 4500 : 300),
      async (p) => {
        queue(p.velarDir, 3)
        expect((await p.hook('npm test')).status).toBe(0)
        await vi.waitFor(() => expect(readQueue(p.velarDir)).toEqual([]), { timeout: 30_000, interval: 200 })
        expect(p.ids).toHaveLength(4)
        expect(new Set(p.ids).size).toBe(4)
        // Nothing of the login or of the records.
        expect(p.last()).toEqual({ at: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/), result: 'sent' })
      },
    )
  })

  it('a record without an answer: the next one goes out on a new connection, and this one again', async ({ expect }) => {
    let dead = 0
    await withServer(
      (n, res, on) => {
        // Nothing comes back on this connection any more, whatever is sent on it.
        if (n === 1) dead = on
        if (on !== dead) answered(res)
      },
      async (p) => {
        queue(p.velarDir, 3)
        await p.send()
        expect(readQueue(p.velarDir)).toEqual([])
        expect(p.ids).toEqual(['w-0', 'w-1', 'w-2', 'w-1'])
        expect(p.connections.slice(2)).not.toContain(dead)
        expect(p.last().result).toBe('sent')
      },
    )
  })

  it('while answers come, the records share their connections', async ({ expect }) => {
    await withServer(
      (_n, res) => answered(res),
      async (p) => {
        queue(p.velarDir, 6)
        await p.send()
        expect(p.ids).toHaveLength(6)
        expect(new Set(p.connections).size).toBeLessThanOrEqual(2)
      },
    )
  })

  it.each([
    [401, 1],
    [429, 1],
    [500, 3],
  ])('the server answers %i: everything stays, and only the number is noted', async (status, requests) => {
    await withServer(
      (_n, res) => answered(res, status),
      async (p) => {
        queue(p.velarDir, 4)
        await p.send()
        expect(p.ids).toHaveLength(requests)
        expect(readQueue(p.velarDir)).toHaveLength(4)
        expect(p.last()).toEqual({ at: expect.any(String), result: status })
      },
    )
  })

  it('the server never answers, and 1000 records wait: what is dangerous is stopped as fast, what is safe goes through', async ({ expect }) => {
    await withServer(
      () => {},
      async (p) => {
        fill(p.velarDir, QUEUE_MAX)
        // The fastest of a few: this computer may be busy.
        const fastest = async (command: string, status: number) => {
          let ms = Infinity
          for (let i = 0; i < 4; i++) {
            const r = await p.hook(command)
            expect(r.status).toBe(status)
            ms = Math.min(ms, r.ms)
          }
          return ms
        }
        expect(await fastest('rm -rf ~', 2)).toBeLessThan(1000)
        expect(await fastest('npm test', 0)).toBeLessThan(1000)
        await vi.waitFor(() => expect(p.ids.length).toBeGreaterThan(0), { timeout: 10_000 })
        expect(readQueue(p.velarDir)).toHaveLength(QUEUE_MAX)
      },
    )
  })
})
