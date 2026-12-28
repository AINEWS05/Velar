import fs from 'node:fs'
import path from 'node:path'

/**
 * Reads `.velar/events.jsonl` (written by log.ts / buildVelarEvent — never
 * containing a raw path, command, or file content, see log.ts's own
 * comment) and counts Velar's critical decisions in the last 24h / 7 days.
 * Purely local: sends nothing anywhere.
 *
 * These are Velar's DECISIONS as logged by the hook, not proof that the
 * agent actually stopped (that depends on the host honouring the answer).
 *
 * "Asked a human" (2026-12-20): only approvalMethod terminal / slack /
 * timeout. Before, every critical event counted as asked — but Claude Code
 * without a terminal, Codex and Cursor stop critical operations without
 * asking anyone (approvalMethod none), and a reused temp-allow asks nobody
 * either. `asked` (Claude Code's own confirm prompt, only in logs from
 * before 2026-12-25: Velar no longer asks) is
 * counted on its own.
 */
export interface WindowCounts {
  /** riskLevel === 'critical': Velar judged the operation should not run unattended. */
  critical: number
  /** critical, approvalMethod terminal / slack / timeout (not a temp-allow reuse): a person was asked. Only in logs from before 2026-12-25. */
  askedHuman: number
  /** critical, decision blocked, approvalMethod none: stopped without asking. All that Velar does today. */
  blockedWithoutAsking: number
  /** decision temp_allowed: an earlier Slack approval was reused; nobody was asked this time. */
  tempAllowReused: number
  /** decision asked: handed to the agent's own confirm prompt (Claude Code permissionDecision "ask"). */
  hostAsked: number
  /** decision === 'blocked', any approval method. */
  blocked: number
}

export interface LocalActivityStats {
  last24h: WindowCounts
  last7d: WindowCounts
  /** Readable event lines found, regardless of window — 0 means no history yet. */
  totalEvents: number
  /** Non-empty lines that are not JSON or carry no valid timestamp. */
  unreadableLines: number
}

interface MinimalVelarEvent {
  timestamp?: unknown
  riskLevel?: unknown
  decision?: unknown
  approvalMethod?: unknown
}

const DAY_MS = 24 * 60 * 60 * 1000
const WEEK_MS = 7 * DAY_MS
const HUMAN_METHODS = new Set(['terminal', 'slack', 'timeout'])

function emptyWindow(): WindowCounts {
  return { critical: 0, askedHuman: 0, blockedWithoutAsking: 0, tempAllowReused: 0, hostAsked: 0, blocked: 0 }
}

function add(w: WindowCounts, e: MinimalVelarEvent): void {
  if (e.decision === 'blocked') w.blocked += 1
  if (e.decision === 'temp_allowed') w.tempAllowReused += 1
  if (e.riskLevel !== 'critical') return
  w.critical += 1
  if (e.decision === 'asked') w.hostAsked += 1
  else if (e.decision !== 'temp_allowed' && HUMAN_METHODS.has(String(e.approvalMethod))) w.askedHuman += 1
  else if (e.decision === 'blocked' && (e.approvalMethod === 'none' || e.approvalMethod === undefined)) w.blockedWithoutAsking += 1
}

export function readLocalActivityStats(velarDir: string, now: number = Date.now()): LocalActivityStats {
  const stats: LocalActivityStats = { last24h: emptyWindow(), last7d: emptyWindow(), totalEvents: 0, unreadableLines: 0 }

  let raw: string
  try {
    raw = fs.readFileSync(path.join(velarDir, 'events.jsonl'), 'utf8')
  } catch {
    return stats
  }

  for (const line of raw.split('\n')) {
    if (line.trim() === '') continue
    let event: MinimalVelarEvent
    try {
      event = JSON.parse(line) as MinimalVelarEvent
    } catch {
      stats.unreadableLines += 1
      continue
    }
    const ts = event && typeof event === 'object' && typeof event.timestamp === 'string' ? Date.parse(event.timestamp) : NaN
    if (Number.isNaN(ts)) {
      stats.unreadableLines += 1
      continue
    }
    stats.totalEvents += 1
    const age = now - ts
    if (age < 0 || age > WEEK_MS) continue
    add(stats.last7d, event)
    if (age <= DAY_MS) add(stats.last24h, event)
  }
  return stats
}

/** One window for `velar doctor`: "N judged critical (M stopped without asking)". What only older versions did is named when the log has it. */
export function formatWindow(w: WindowCounts): string {
  const parts = [`${w.blockedWithoutAsking} stopped without asking`]
  if (w.askedHuman > 0) parts.push(`${w.askedHuman} asked a person (older versions)`)
  if (w.tempAllowReused > 0) parts.push(`${w.tempAllowReused} temp-allow reused (older versions)`)
  if (w.hostAsked > 0) parts.push(`${w.hostAsked} sent to the agent's own confirm prompt (older versions)`)
  return `${w.critical} judged critical (${parts.join(', ')})`
}
