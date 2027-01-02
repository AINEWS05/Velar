import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

vi.mock('node:child_process', () => ({ spawn: vi.fn(() => ({ on: vi.fn(), unref: vi.fn() })) }))

import { spawn } from 'node:child_process'
import { generateSessionId, openBrowser, pollForApproval } from '../src/browser-login'

const mockSpawn = vi.mocked(spawn)

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('generateSessionId', () => {
  it('returns a 64-character hex string (256 bits)', () => {
    const id = generateSessionId()
    expect(id).toMatch(/^[0-9a-f]{64}$/)
  })

  it('returns a different id on every call', () => {
    expect(generateSessionId()).not.toBe(generateSessionId())
  })
})

describe('openBrowser', () => {
  // Not every Linux has xdg-open. Nothing is started here.
  let bin: string
  beforeAll(() => {
    bin = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-opener-'))
    for (const name of ['open', 'xdg-open']) fs.writeFileSync(path.join(bin, name), '', { mode: 0o755 })
  })
  afterAll(() => fs.rmSync(bin, { recursive: true, force: true }))
  beforeEach(() => {
    mockSpawn.mockClear()
    vi.stubEnv('PATH', bin)
  })
  afterEach(() => void vi.unstubAllEnvs())

  it('spawns the platform-appropriate opener without throwing', () => {
    expect(() => openBrowser('https://usevelar.com/cli-login/abc')).not.toThrow()
    expect(mockSpawn).toHaveBeenCalledTimes(1)
  })

  it('never routes the URL through a shell and ignores non-http(s) URLs', () => {
    openBrowser('https://usevelar.com/cli-login/abc?x=1&y=2')
    const [file, args, opts] = mockSpawn.mock.calls[0]!
    expect(String(file)).not.toMatch(/(^|[\/])cmd(\.exe)?$/i)
    expect(args).toContain('https://usevelar.com/cli-login/abc?x=1&y=2')
    expect((opts as { shell?: unknown }).shell ?? false).toBe(false)
    mockSpawn.mockClear()
    openBrowser('file:///C:/Windows/System32/calc.exe')
    expect(mockSpawn).not.toHaveBeenCalled()
  })

  it('never throws even if spawn itself throws', () => {
    mockSpawn.mockImplementationOnce(() => {
      throw new Error('no such platform opener')
    })
    expect(() => openBrowser('https://usevelar.com/cli-login/abc')).not.toThrow()
  })
})

describe('pollForApproval', () => {
  it('sends a given name as ?host= on the polled URL', async () => {
    let requestedUrl = ''
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        requestedUrl = url
        return { ok: true, json: async () => ({ success: true, status: 'approved', token: 'vlr_x', orgId: 'org_x' }) }
      }),
    )
    await pollForApproval('https://usevelar.com', 'session123', { deviceName: 'my-laptop' })
    expect(requestedUrl).toBe('https://usevelar.com/api/cli-auth/session123?host=my-laptop')
  })

  it('URL-encodes a name with special characters', async () => {
    let requestedUrl = ''
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        requestedUrl = url
        return { ok: true, json: async () => ({ success: true, status: 'approved', token: 'vlr_x', orgId: 'org_x' }) }
      }),
    )
    await pollForApproval('https://usevelar.com', 'session123', { deviceName: "My Laptop's Name" })
    expect(requestedUrl).toContain('?host=My%20Laptop')
  })

  it('resolves with the token/orgId once the server reports approved', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ success: true, status: 'approved', token: 'vlr_realtoken', orgId: 'org_1' }),
      })),
    )
    const result = await pollForApproval('https://usevelar.com', 'session123', {})
    expect(result).toEqual({ token: 'vlr_realtoken', orgId: 'org_1' })
  })

  it('resolves "denied" when the server reports denied', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ success: true, status: 'denied' }) })))
    const result = await pollForApproval('https://usevelar.com', 'session123', {})
    expect(result).toBe('denied')
  })

  it('resolves "expired" when the server reports expired', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ success: true, status: 'expired' }) })))
    const result = await pollForApproval('https://usevelar.com', 'session123', {})
    expect(result).toBe('expired')
  })

  it('keeps polling through pending statuses, then resolves once approved', async () => {
    let call = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        call++
        if (call < 3) return { ok: true, json: async () => ({ success: true, status: 'pending' }) }
        return { ok: true, json: async () => ({ success: true, status: 'approved', token: 'vlr_x', orgId: 'org_x' }) }
      }),
    )
    const result = await pollForApproval('https://usevelar.com', 'session123', { intervalMs: 1 })
    expect(result).toEqual({ token: 'vlr_x', orgId: 'org_x' })
    expect(call).toBe(3)
  })

  it('survives a transient network error and keeps retrying until the deadline', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('ECONNRESET')
      }),
    )
    const result = await pollForApproval('https://usevelar.com', 'session123', {
      intervalMs: 1,
      timeoutMs: 10,
    })
    expect(result).toBe('timeout')
  })

  it('resolves "timeout" when the deadline passes with no approval', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ success: true, status: 'pending' }) })))
    const result = await pollForApproval('https://usevelar.com', 'session123', {
      intervalMs: 1,
      timeoutMs: 10,
    })
    expect(result).toBe('timeout')
  })

  it('sends nothing about this computer unless a name is given', async () => {
    let requestedUrl = ''
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        requestedUrl = url
        return { ok: true, json: async () => ({ success: true, status: 'approved', token: 'vlr_x', orgId: 'org_x' }) }
      }),
    )
    await pollForApproval('https://usevelar.com', 'session123')
    expect(requestedUrl).toBe('https://usevelar.com/api/cli-auth/session123')
  })
})
