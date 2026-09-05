import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readLocalActivityStats } from '../src/local-stats'

let tmpDir: string

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-local-stats-test-'))
})

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

function writeEvents(lines: object[]) {
  fs.writeFileSync(path.join(tmpDir, 'events.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf8')
}

const NOW = Date.parse('2026-09-05T12:00:00.000Z')
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

describe('readLocalActivityStats — no file', () => {
  it('returns all zeros when events.jsonl does not exist', () => {
    const stats = readLocalActivityStats(tmpDir, NOW)
    expect(stats).toEqual({ blockedLast24h: 0, blockedLast7d: 0, askedLast24h: 0, askedLast7d: 0, totalEvents: 0 })
  })
})

describe('readLocalActivityStats — counting', () => {
  it('counts blocked and critical (ask) events within the last 24h', () => {
    writeEvents([
      { timestamp: new Date(NOW - 1 * HOUR).toISOString(), riskLevel: 'critical', decision: 'blocked' },
      { timestamp: new Date(NOW - 2 * HOUR).toISOString(), riskLevel: 'critical', decision: 'approved' },
      { timestamp: new Date(NOW - 3 * HOUR).toISOString(), riskLevel: 'allow', decision: 'allowed' },
    ])
    const stats = readLocalActivityStats(tmpDir, NOW)
    expect(stats.blockedLast24h).toBe(1)
    expect(stats.askedLast24h).toBe(2) // both critical events, regardless of outcome
    expect(stats.totalEvents).toBe(3)
  })

  it('separates the 24h window from the 7-day window', () => {
    writeEvents([
      { timestamp: new Date(NOW - 1 * HOUR).toISOString(), riskLevel: 'critical', decision: 'blocked' },
      { timestamp: new Date(NOW - 3 * DAY).toISOString(), riskLevel: 'critical', decision: 'blocked' },
      { timestamp: new Date(NOW - 6 * DAY).toISOString(), riskLevel: 'critical', decision: 'temp_allowed' },
    ])
    const stats = readLocalActivityStats(tmpDir, NOW)
    expect(stats.blockedLast24h).toBe(1)
    expect(stats.blockedLast7d).toBe(2)
    expect(stats.askedLast24h).toBe(1)
    expect(stats.askedLast7d).toBe(3)
  })

  it('excludes events older than 7 days', () => {
    writeEvents([
      { timestamp: new Date(NOW - 8 * DAY).toISOString(), riskLevel: 'critical', decision: 'blocked' },
    ])
    const stats = readLocalActivityStats(tmpDir, NOW)
    expect(stats.blockedLast7d).toBe(0)
    expect(stats.askedLast7d).toBe(0)
    expect(stats.totalEvents).toBe(1) // still counted toward totalEvents (all-time)
  })

  it('does not count warn or allow-decision events as blocked/asked', () => {
    writeEvents([
      { timestamp: new Date(NOW - 1 * HOUR).toISOString(), riskLevel: 'warn', decision: 'warned' },
      { timestamp: new Date(NOW - 1 * HOUR).toISOString(), riskLevel: 'allow', decision: 'allowed' },
    ])
    const stats = readLocalActivityStats(tmpDir, NOW)
    expect(stats.blockedLast24h).toBe(0)
    expect(stats.askedLast24h).toBe(0)
    expect(stats.totalEvents).toBe(2)
  })

  it('skips malformed lines without throwing', () => {
    fs.writeFileSync(
      path.join(tmpDir, 'events.jsonl'),
      'not json\n' + JSON.stringify({ timestamp: new Date(NOW - 1 * HOUR).toISOString(), riskLevel: 'critical', decision: 'blocked' }) + '\n\n',
      'utf8',
    )
    const stats = readLocalActivityStats(tmpDir, NOW)
    expect(stats.blockedLast24h).toBe(1)
    expect(stats.totalEvents).toBe(1)
  })

  it('ignores an event with an unparseable timestamp', () => {
    writeEvents([{ timestamp: 'not-a-date', riskLevel: 'critical', decision: 'blocked' }])
    const stats = readLocalActivityStats(tmpDir, NOW)
    expect(stats.totalEvents).toBe(0)
  })
})
