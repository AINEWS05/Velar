import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { dayOf, daysInFolder, idOf, judgedFolder, NO_ANSWER_RULE_ID, type JudgedAgent } from './judged-log'

/**
 * What Velar did since the last reply ended (0.8.0): how many operations it
 * looked at, what it stopped, what it hid. turn-text.ts makes one to three
 * lines of it, for the person.
 *
 * All of it comes from Velar's own record on this machine (judged-log.ts). The
 * model has no part in it, and no command, path or value can get in: the record
 * does not hold any.
 *
 * What was counted once is not counted again. Up to where the record was read
 * is kept beside it, one small file for each session, and moves on also when
 * there was nothing to say.
 */
export interface Turn {
  /** Operations with a verdict. */
  seen: number
  /** Rule id → how many it stopped. */
  stopped: Map<string, number>
  /** Stopped because the hook had not decided in time (hook-time-limit.ts). No rule spoke against them. */
  late: number
  /** Keys and passwords replaced in the output of commands. */
  hidden: number
}

interface State {
  v: 1
  /** The file of this day was read up to this byte. */
  day: string
  at: number
}

/** More than this in one file since the last reply is no reply: nothing is said of it, and the count goes on after it. */
const MAX_NEW_BYTES = 64 * 1024 * 1024
const DAY = 24 * 60 * 60 * 1000

const stateFile = (dir: string, agent: JudgedAgent, session: string): string =>
  path.join(dir, `reply-${crypto.createHash('sha256').update(`${agent} ${session}`).digest('hex').slice(0, 16)}.json`)

/** null: the first reply of this session, or a file that cannot be read. */
function readState(file: string): State | null {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8')) as State
    return s?.v === 1 && typeof s.day === 'string' && Number.isSafeInteger(s.at) && s.at >= 0 ? s : null
  } catch {
    return null
  }
}

function writeState(file: string, state: State): void {
  const own = `${file}.${process.pid}.tmp`
  try {
    fs.writeFileSync(own, JSON.stringify(state), { encoding: 'utf8', mode: 0o600 })
    fs.renameSync(own, file)
  } catch (err) {
    fs.rmSync(own, { force: true })
    throw err
  }
}

/** The whole lines from `from` on, and where they end: a hook may be writing the last one. */
function newLines(file: string, from: number): { lines: string[]; end: number } {
  const fd = fs.openSync(file, 'r')
  try {
    const { size } = fs.fstatSync(fd)
    // Shorter than it was: another file. What in it is new cannot be told.
    if (size <= from || size - from > MAX_NEW_BYTES) return { lines: [], end: size }
    const bytes = Buffer.alloc(size - from)
    const got = fs.readSync(fd, bytes, 0, bytes.length, from)
    const whole = bytes.subarray(0, got).lastIndexOf(10) + 1
    return { lines: bytes.toString('utf8', 0, whole).split('\n'), end: from + whole }
  } finally {
    fs.closeSync(fd)
  }
}

/**
 * Counts what is new for this session, and notes that it was counted. null =
 * nothing can be told. Throws when the record cannot be read or the note cannot
 * be written. Then nothing is said: the same would be counted again next time.
 */
export function takeTurn(agent: JudgedAgent, session: unknown, options: { dir?: string; now?: number } = {}): Turn | null {
  const id = idOf(session)
  if (id === '') return null
  const dir = options.dir ?? judgedFolder()
  const file = stateFile(dir, agent, id)
  const known = readState(file)
  // The first time, yesterday too: a reply that began before midnight.
  const from = known?.day ?? dayOf((options.now ?? Date.now()) - DAY)
  const calls = new Map<string, string | null>()
  let hidden = 0
  let next = known
  for (const day of daysInFolder(dir)) {
    if (day < from) continue
    const { lines, end } = newLines(path.join(dir, `${day}.jsonl`), known?.day === day ? known.at : 0)
    next = { v: 1, day, at: end }
    for (const line of lines) {
      if (!line.includes(id)) continue
      let r: Record<string, unknown>
      try {
        r = JSON.parse(line) as Record<string, unknown>
      } catch {
        continue
      }
      if (r?.a !== agent || r.s !== id) continue
      if (Number.isSafeInteger(r.h) && (r.h as number) > 0) hidden += r.h as number
      // A verdict has `r`. Lines of versions before 0.8.0 have none, and their replies are over.
      if (typeof r.r !== 'string') continue
      const call = typeof r.i === 'string' && r.i !== '' ? r.i : `#${calls.size}`
      // A hook can reach its time limit after its verdict, while it reports. Then a let-through became a stop; a stop keeps its reason.
      if (r.r === NO_ANSWER_RULE_ID && calls.get(call)) continue
      calls.set(call, r.v === 'critical' ? r.r : null)
    }
  }
  if (!next) return null
  if (next.day !== known?.day || next.at !== known.at) writeState(file, next)
  const stopped = new Map<string, number>()
  for (const ruleId of calls.values()) if (ruleId !== null) stopped.set(ruleId, (stopped.get(ruleId) ?? 0) + 1)
  const late = stopped.get(NO_ANSWER_RULE_ID) ?? 0
  stopped.delete(NO_ANSWER_RULE_ID)
  return { seen: calls.size, stopped, late, hidden }
}
