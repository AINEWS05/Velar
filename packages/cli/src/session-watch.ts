import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readInstallReceipt } from './install-receipt'
import { judgedFolder, keptSince, readJudged, sessionKey } from './judged-log'
import type { Language } from './language'
import { callKey, readSessionLogs } from './session-log'

/**
 * How many calls of one Claude Code session ran without a verdict of Velar
 * (0.5.1), for the status line and for the end of the session.
 *
 * The status line is drawn many times and a log can be large, so each time
 * only what was added since is read. Where the last reading ended is kept
 * beside Velar's record (judged-log.ts): sizes, ids of calls without a result
 * yet, and the count so far.
 *
 * The record is written before a tool runs and its result is logged after, so
 * a result without a record means that the call was not judged.
 */

interface WatchState {
  v: 1
  /** Per log file, by its name without the folder: up to which byte it was read. */
  files: Record<string, number>
  /** Calls without a result so far. */
  pending: Record<string, { at: number | null; session: string }>
  unseen: number
  /** A call had a record, so the ids of the log and of the record can be compared. */
  matched?: boolean
  /** The session has records and not one id is the same: `unseen` means nothing so far. */
  noMatch?: boolean
}

const MAX_SUBAGENT_FILES = 1000

function readState(file: string): WatchState {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8')) as WatchState
    if (s?.v === 1 && s.files && typeof s.files === 'object' && s.pending && typeof s.pending === 'object' && Number.isInteger(s.unseen)) return s
  } catch {
    // The first time, or not readable: begin again.
  }
  return { v: 1, files: {}, pending: {}, unseen: 0 }
}

/** The log of the session and those of its subagents, which lie in a folder of the same name. */
function filesOf(transcript: string): string[] {
  const dir = path.join(transcript.replace(/\.jsonl$/, ''), 'subagents')
  let subagents: string[] = []
  try {
    subagents = fs.readdirSync(dir).filter((n) => n.endsWith('.jsonl')).sort().slice(0, MAX_SUBAGENT_FILES).map((n) => path.join(dir, n))
  } catch {
    // None were started.
  }
  return [transcript, ...subagents]
}

/** null = cannot be told: no log, or an install that keeps no record. Never throws. */
export function unseenInSession(options: { transcript: unknown; velarDir: string; home?: string }): number | null {
  try {
    const { transcript, velarDir, home = os.homedir() } = options
    if (typeof transcript !== 'string' || !transcript.endsWith('.jsonl') || !fs.existsSync(transcript)) return null
    const begun = Date.parse(readInstallReceipt(velarDir)?.judgedLogSince ?? '')
    if (Number.isNaN(begun)) return null
    // An old session that is resumed: what was noted of its first calls is gone.
    const since = Math.max(begun, keptSince(Date.now()) + 1)

    const dir = judgedFolder(home)
    const stateFile = path.join(dir, `session-${crypto.createHash('sha256').update(transcript).digest('hex').slice(0, 16)}.json`)
    let state = readState(stateFile)
    const files = filesOf(transcript)
    const sizes = new Map(files.map((f) => [f, fs.statSync(f).size]))
    const readTo = (f: string) => state.files[path.basename(f)] ?? 0
    // Written anew: what was counted belongs to a log that is gone.
    if (files.some((f) => sizes.get(f)! < readTo(f))) state = { v: 1, files: {}, pending: {}, unseen: 0 }
    const grown = files.filter((f) => sizes.get(f)! > readTo(f))
    if (grown.length === 0) return state.noMatch ? null : state.unseen

    const ran: Array<{ id: string; at: number | null; session: string }> = []
    const reports = readSessionLogs({
      only: { agent: 'claude-code', files: grown.map((file) => ({ file, from: readTo(file) })) },
      onCall: (c) => {
        if (c.at === null || c.at >= since) state.pending[c.id] = { at: c.at, session: c.session }
      },
      onResult: (_agent, id, result) => {
        const call = state.pending[id]
        if (!call) return
        delete state.pending[id]
        if (result === 'ran') ran.push({ id, ...call })
      },
      onRead: (file, end) => {
        state.files[path.basename(file)] = end
      },
    })
    // Read in part: nothing is kept, or the same calls would be counted twice.
    if (reports.some((r) => r.unreadableFiles > 0)) return null
    if (ran.length > 0) {
      const records = readJudged({ since: ran.reduce((t, c) => Math.min(t, c.at ?? since), Infinity), dir })
      // Judged, but not noted: a number would be wrong. The next time reads the same part again.
      if (records.readOnly || records.unreadableFiles > 0) return null
      const recordOf = (c: (typeof ran)[number]) => records.calls.get(callKey('claude-code', c.session, c.id))
      state.matched ||= ran.some(recordOf)
      state.noMatch = !state.matched && ran.some((c) => records.sessions.has(sessionKey('claude-code', c.session)))
      state.unseen += ran.filter((c) => !recordOf(c)?.verdict).length
    }
    writeState(stateFile, state)
    return state.noMatch ? null : state.unseen
  } catch {
    return null
  }
}

function writeState(file: string, state: WatchState): void {
  const own = `${file}.${process.pid}.tmp`
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    fs.writeFileSync(own, JSON.stringify(state), { encoding: 'utf8', mode: 0o600 })
    fs.renameSync(own, file)
  } catch {
    // Then the next time reads more.
    fs.rmSync(own, { force: true })
  }
}

export const unseenText = (n: number, language: Language): string => (language === 'ja' ? `見ていない操作: ${n} 件` : `operations not seen: ${n}`)
