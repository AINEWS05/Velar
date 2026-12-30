import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { RiskLevel } from '@usevelar/shared'
import { noteIfEnded } from './hook-time-limit'
import { isSelfTestCall } from './self-test-call'
import { callKey, type LogAgent } from './session-log'

/**
 * Which tool calls Velar judged (0.5.1), so that `velar coverage` can say
 * which ones it did not see.
 *
 * One line when a hook has read a call and one when it has judged it: a hook
 * that is cut off from outside leaves only the first. A line holds the
 * time, the agent, the ids of the session and of the call, and the verdict; the
 * line of a stop also the id of the rule. Since 0.8.0 there is one more kind,
 * with how many keys and passwords were hidden in the output of a command. These
 * are what the end of a reply is told from (turn-summary.ts).
 * Nothing of the call itself: no command, no path, no tool name, no folder.
 *
 * It is kept in the home folder, one file per day, and removed after 30 days.
 * Not in the project's `.velar`: the folder a hook is given moves with the
 * agent's `cd`, and the lines of one session would be spread over several.
 *
 * Writing never throws and never changes a verdict.
 */

/** Files older than this are removed when a new day begins. */
export const KEEP_DAYS = 30
const DAY = 24 * 60 * 60 * 1000
export const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 10)
const FILE_RE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/
/** What else may lie in the folder: where the status line (session-watch.ts) and the end of a reply (turn-summary.ts) have read up to. */
const WATCH_RE = /^(?:session|reply)-[0-9a-f]{16}\.json$/
/** Ids of the agents look like this. Anything else is not written, so that nothing of a call can get in as an id. */
const ID_RE = /^[\w.:-]{1,200}$/
/** Calls and sessions of one day of one person stay far below; a file above is not read. */
const MAX_FILE_BYTES = 256 * 1024 * 1024

/** Whose calls are noted. `velar coverage` has logs to compare with for the first two only. */
export type JudgedAgent = LogAgent | 'copilot-cli' | 'grok-build'

/** In place of a rule: the hook's own time limit answered no (hook-time-limit.ts). */
export const NO_ANSWER_RULE_ID = 'velar-no-answer'

/** Calls before this time have no record any more. */
export const keptSince = (now: number): number => Date.parse(dayOf(now - KEEP_DAYS * DAY))

export const judgedFolder = (home: string = os.homedir()): string => path.join(home, '.velar', 'judged')

export const idOf = (v: unknown): string => (typeof v === 'string' && ID_RE.test(v) ? v : '')

const fileOf = (dir: string, at: number): string => path.join(dir, `${dayOf(at)}.jsonl`)

function append(dir: string, at: number, line: Record<string, unknown>): void {
  try {
    const file = fileOf(dir, at)
    if (!fs.existsSync(file)) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      removeOld(dir, at)
    }
    fs.appendFileSync(file, JSON.stringify(line) + '\n', { encoding: 'utf8', mode: 0o600 })
  } catch {
    // A disk that is full or read-only must not change what the hook answers.
  }
}

function removeOld(dir: string, now: number): void {
  const oldest = dayOf(now - KEEP_DAYS * DAY)
  for (const name of fs.readdirSync(dir)) {
    try {
      const day = FILE_RE.exec(name)?.[1]
      if (day !== undefined ? day < oldest : WATCH_RE.test(name) && fs.statSync(path.join(dir, name)).mtimeMs < now - KEEP_DAYS * DAY) fs.rmSync(path.join(dir, name))
    } catch {
      // Another hook may have removed it already.
    }
  }
}

/** The days that have a file, oldest first. */
export const daysInFolder = (dir: string): string[] => fs.readdirSync(dir).flatMap((name) => FILE_RE.exec(name)?.[1] ?? []).sort()

/** Notes that a hook has read a call; the function it returns notes the verdict, and the rule when it is a stop. `payload`: what the agent gave the hook. */
export function startJudging(agent: JudgedAgent, payload: Record<string, unknown>, dir: string = judgedFolder()): (verdict: RiskLevel, ruleId: string) => void {
  // `velar init` / `doctor` / `test` / `verify` run the hook with calls of their own.
  if (isSelfTestCall(payload)) return () => {}
  const line = { a: agent, s: idOf(payload.session_id), i: idOf(payload.tool_use_id) }
  const at = Date.now()
  append(dir, at, { t: at, ...line, v: 'start' })
  noteIfEnded(fileOf(dir, at), { ...line, v: 'critical', r: NO_ANSWER_RULE_ID })
  return (verdict, ruleId) => {
    const now = Date.now()
    append(dir, now, { t: now, ...line, v: verdict, r: verdict === 'critical' ? idOf(ruleId) : '' })
  }
}

/** Notes how many keys and passwords were replaced in the output of one command. Without the id of a call, so that no reader takes it for one. */
export function noteHidden(agent: JudgedAgent, session: unknown, count: number, dir: string = judgedFolder()): void {
  const now = Date.now()
  append(dir, now, { t: now, a: agent, s: idOf(session), h: count })
}

export interface JudgedCall {
  at: number
  /** null = the hook began and gave no verdict: it was cut off. */
  verdict: RiskLevel | null
}

export interface SessionRecords {
  first: number
  last: number
  /** Calls with a record. */
  calls: number
}

export interface JudgedRecords {
  /** The folder is there. */
  found: boolean
  /** Nothing can be written there: calls are judged and leave no record. */
  readOnly: boolean
  /** Files that could not be read; what they hold is missing below. */
  unreadableFiles: number
  calls: Map<string, JudgedCall>
  sessions: Map<string, SessionRecords>
}

function writable(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.W_OK)
    return true
  } catch {
    return false
  }
}

export const sessionKey = (agent: LogAgent, session: string): string => `${agent} ${session}`

/** Reads the records of all days from `since` on. */
export function readJudged(options: { since?: number; dir?: string } = {}): JudgedRecords {
  const dir = options.dir ?? judgedFolder()
  const out: JudgedRecords = { found: false, readOnly: false, unreadableFiles: 0, calls: new Map(), sessions: new Map() }
  let names: string[]
  try {
    names = fs.readdirSync(dir)
  } catch {
    // Not there yet, or never: a hook has to be able to make it.
    let parent = dir
    while (!fs.existsSync(parent) && path.dirname(parent) !== parent) parent = path.dirname(parent)
    out.readOnly = !writable(parent)
    return out
  }
  out.found = true
  out.readOnly = !writable(dir)
  const from = options.since === undefined ? '' : dayOf(options.since)
  for (const name of names.sort()) {
    const day = FILE_RE.exec(name)?.[1]
    if (day === undefined || day < from) continue
    let text: string
    try {
      const file = path.join(dir, name)
      if (!writable(file)) out.readOnly = true
      if (fs.statSync(file).size > MAX_FILE_BYTES) throw new Error('too large')
      text = fs.readFileSync(file, 'utf8')
    } catch {
      out.unreadableFiles++
      continue
    }
    for (const line of text.split('\n')) {
      if (line === '') continue
      let r: { t?: unknown; a?: unknown; s?: unknown; i?: unknown; v?: unknown }
      try {
        r = JSON.parse(line) as typeof r
      } catch {
        continue
      }
      if (!r || typeof r !== 'object' || typeof r.t !== 'number' || typeof r.s !== 'string' || typeof r.i !== 'string' || (r.a !== 'claude-code' && r.a !== 'codex')) continue
      const verdict = r.v === 'allow' || r.v === 'warn' || r.v === 'critical' ? r.v : null
      const s = out.sessions.get(sessionKey(r.a, r.s)) ?? { first: r.t, last: r.t, calls: 0 }
      s.first = Math.min(s.first, r.t)
      s.last = Math.max(s.last, r.t)
      out.sessions.set(sessionKey(r.a, r.s), s)
      if (verdict === null) s.calls++
      if (r.i === '') continue
      const key = callKey(r.a, r.s, r.i)
      const known = out.calls.get(key)
      if (!known) out.calls.set(key, { at: r.t, verdict })
      else if (verdict !== null) known.verdict = verdict
    }
  }
  return out
}
