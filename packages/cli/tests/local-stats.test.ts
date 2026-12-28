import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readLocalActivityStats, formatWindow } from '../src/local-stats'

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

const W = (o: Partial<Record<string, number>> = {}) => ({ critical: 0, askedHuman: 0, blockedWithoutAsking: 0, tempAllowReused: 0, hostAsked: 0, blocked: 0, ...o })
const at = (ms: number) => new Date(NOW - ms).toISOString()

describe('readLocalActivityStats — no file', () => {
  it('returns all zeros when events.jsonl does not exist', () => {
    expect(readLocalActivityStats(tmpDir, NOW)).toEqual({ last24h: W(), last7d: W(), totalEvents: 0, unreadableLines: 0 })
  })
})

describe('readLocalActivityStats — what counts as "asked a person" (2026-12-20)', () => {
  it('only terminal / slack / timeout count as asked; critical stopped with approvalMethod none is "stopped without asking"', () => {
    writeEvents([
      { timestamp: at(1 * HOUR), riskLevel: 'critical', decision: 'blocked', approvalMethod: 'none' }, // no terminal / Codex / Cursor
      { timestamp: at(1 * HOUR), riskLevel: 'critical', decision: 'blocked', approvalMethod: 'terminal' },
      { timestamp: at(1 * HOUR), riskLevel: 'critical', decision: 'approved', approvalMethod: 'slack' },
      { timestamp: at(1 * HOUR), riskLevel: 'critical', decision: 'blocked', approvalMethod: 'timeout' },
      { timestamp: at(1 * HOUR), riskLevel: 'critical', decision: 'temp_allowed', approvalMethod: 'slack' }, // reuse: nobody asked
      { timestamp: at(1 * HOUR), riskLevel: 'critical', decision: 'asked', approvalMethod: 'none' }, // Claude Code's own prompt
      { timestamp: at(1 * HOUR), riskLevel: 'warn', decision: 'warned', approvalMethod: 'none' },
      { timestamp: at(1 * HOUR), riskLevel: 'allow', decision: 'allowed', approvalMethod: 'none' },
    ])
    const s = readLocalActivityStats(tmpDir, NOW)
    expect(s.last24h).toEqual(W({ critical: 6, askedHuman: 3, blockedWithoutAsking: 1, tempAllowReused: 1, hostAsked: 1, blocked: 3 }))
    expect(s.totalEvents).toBe(8)
  })

  it('an unreadable hook input (hook-input-unreadable) counts as stopped without asking', () => {
    writeEvents([{ timestamp: at(HOUR), riskLevel: 'critical', decision: 'blocked', approvalMethod: 'none', matchedRuleId: 'hook-input-unreadable' }])
    expect(readLocalActivityStats(tmpDir, NOW).last24h.blockedWithoutAsking).toBe(1)
  })
})

describe('readLocalActivityStats — windows', () => {
  it('separates the 24h window from the 7-day window and drops events older than 7 days', () => {
    writeEvents([
      { timestamp: at(1 * HOUR), riskLevel: 'critical', decision: 'blocked', approvalMethod: 'none' },
      { timestamp: at(3 * DAY), riskLevel: 'critical', decision: 'blocked', approvalMethod: 'terminal' },
      { timestamp: at(6 * DAY), riskLevel: 'critical', decision: 'temp_allowed', approvalMethod: 'slack' },
      { timestamp: at(8 * DAY), riskLevel: 'critical', decision: 'blocked', approvalMethod: 'none' },
    ])
    const s = readLocalActivityStats(tmpDir, NOW)
    expect(s.last24h).toEqual(W({ critical: 1, blockedWithoutAsking: 1, blocked: 1 }))
    expect(s.last7d).toEqual(W({ critical: 3, blockedWithoutAsking: 1, askedHuman: 1, tempAllowReused: 1, blocked: 2 }))
    expect(s.totalEvents).toBe(4)
  })
})

describe('readLocalActivityStats — unreadable lines', () => {
  it('counts lines that are not JSON or have no valid timestamp, and keeps going', () => {
    fs.writeFileSync(
      path.join(tmpDir, 'events.jsonl'),
      'not json\n' + JSON.stringify({ timestamp: 'not-a-date', riskLevel: 'critical' }) + '\n' + JSON.stringify({ timestamp: at(HOUR), riskLevel: 'critical', decision: 'blocked', approvalMethod: 'none' }) + '\n\n',
      'utf8',
    )
    const s = readLocalActivityStats(tmpDir, NOW)
    expect(s.unreadableLines).toBe(2)
    expect(s.totalEvents).toBe(1)
    expect(s.last24h.blockedWithoutAsking).toBe(1)
  })

  it('a JSON null line and a JSON array line are counted as unreadable, not a crash', () => {
    fs.writeFileSync(
      path.join(tmpDir, 'events.jsonl'),
      'null\n[]\n[1,2]\n"text"\n42\n' + JSON.stringify({ timestamp: at(HOUR), riskLevel: 'critical', decision: 'blocked', approvalMethod: 'none' }) + '\n',
      'utf8',
    )
    const s = readLocalActivityStats(tmpDir, NOW)
    expect(s.unreadableLines).toBe(5)
    expect(s.totalEvents).toBe(1)
    expect(s.last24h.blockedWithoutAsking).toBe(1)
  })
})

describe('formatWindow', () => {
  it('says "judged critical", not "blocked", and nothing about asking: Velar asks nobody', () => {
    expect(formatWindow(W({ critical: 3, blockedWithoutAsking: 3 }))).toBe('3 judged critical (3 stopped without asking)')
    expect(formatWindow(W())).toBe('0 judged critical (0 stopped without asking)')
  })

  it('names what only older versions did when the log has it', () => {
    expect(formatWindow(W({ critical: 7, askedHuman: 1, blockedWithoutAsking: 3, tempAllowReused: 2, hostAsked: 1 }))).toBe(
      "7 judged critical (3 stopped without asking, 1 asked a person (older versions), 2 temp-allow reused (older versions), 1 sent to the agent's own confirm prompt (older versions))",
    )
  })
})
