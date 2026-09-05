import fs from 'node:fs'
import path from 'node:path'

/**
 * Reads `.velar/events.jsonl` (written by log.ts / buildVelarEvent — never
 * containing a raw path, command, or file content, see log.ts's own
 * comment) and counts how many operations were blocked or required an
 * approval prompt in the last 24h / 7 days. Purely local: this reads the
 * same file `doctor`/`test` already read, sends nothing anywhere, and adds
 * no new field to what's reported to the cloud (ActionEnvelope reporting in
 * wire-mapper.ts is untouched by this file).
 */
export interface LocalActivityStats {
  /** decision === 'blocked', i.e. the operation was actually stopped. */
  blockedLast24h: number
  blockedLast7d: number
  /** riskLevel === 'critical', i.e. a human approval was requested (blocked, approved, or temp_allowed). */
  askedLast24h: number
  askedLast7d: number
  /** Total parseable event lines found, regardless of window — 0 means no history yet. */
  totalEvents: number
}

interface MinimalVelarEvent {
  timestamp: string
  riskLevel: string
  decision: string
}

const DAY_MS = 24 * 60 * 60 * 1000
const WEEK_MS = 7 * DAY_MS

export function readLocalActivityStats(velarDir: string, now: number = Date.now()): LocalActivityStats {
  const stats: LocalActivityStats = {
    blockedLast24h: 0,
    blockedLast7d: 0,
    askedLast24h: 0,
    askedLast7d: 0,
    totalEvents: 0,
  }

  const eventsPath = path.join(velarDir, 'events.jsonl')
  let raw: string
  try {
    raw = fs.readFileSync(eventsPath, 'utf8')
  } catch {
    return stats
  }

  for (const line of raw.split('\n')) {
    if (line.trim() === '') continue

    let event: MinimalVelarEvent
    try {
      event = JSON.parse(line) as MinimalVelarEvent
    } catch {
      continue
    }

    const ts = Date.parse(event.timestamp)
    if (Number.isNaN(ts)) continue

    stats.totalEvents += 1

    const age = now - ts
    if (age < 0 || age > WEEK_MS) continue

    const isBlocked = event.decision === 'blocked'
    const isAsk = event.riskLevel === 'critical'

    if (isBlocked) stats.blockedLast7d += 1
    if (isAsk) stats.askedLast7d += 1
    if (age <= DAY_MS) {
      if (isBlocked) stats.blockedLast24h += 1
      if (isAsk) stats.askedLast24h += 1
    }
  }

  return stats
}
