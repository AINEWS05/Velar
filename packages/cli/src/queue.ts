import fs from 'node:fs'
import path from 'node:path'
import type { ActionEnvelope } from '@usevelar/shared'
import { whileLocked } from './file-lock'

/**
 * Offline queue for events that couldn't reach apps/api. The local
 * allow/block decision has already been finalized before anything touches
 * this queue — a full outage here never affects enforcement, only how soon
 * the dashboard finds out about it.
 */
export const QUEUE_MAX = 1000

function queuePath(velarDir: string): string {
  return path.join(velarDir, 'queue', 'pending.jsonl')
}
/** The queue of ask-evidence.ts; here so that the sender can look for it without loading that. */
export const askEvidenceQueuePath = (velarDir: string): string => path.join(velarDir, 'queue', 'ask-evidence.jsonl')

/**
 * Skips (rather than crashes on) a line that isn't valid JSON or doesn't
 * look like an ActionEnvelope — e.g. a queue file left behind by a CLI
 * version before the 4a-2 wire-format change. Losing an already-stale,
 * already-unsendable queued event is the safe failure mode here; the local
 * allow/block enforcement decision it came from was already finalized long
 * before it ever reached this queue.
 */
function parseQueueLine(line: string): ActionEnvelope | null {
  try {
    const parsed = JSON.parse(line)
    if (parsed && typeof parsed === 'object' && typeof parsed.actionId === 'string') {
      return parsed as ActionEnvelope
    }
    return null
  } catch {
    return null
  }
}

export function readQueue(velarDir: string): ActionEnvelope[] {
  const qPath = queuePath(velarDir)
  if (!fs.existsSync(qPath)) return []
  return fs
    .readFileSync(qPath, 'utf8')
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map(parseQueueLine)
    .filter((e): e is ActionEnvelope => e !== null)
}

function writeQueue(velarDir: string, items: ActionEnvelope[]): void {
  const qPath = queuePath(velarDir)
  fs.mkdirSync(path.dirname(qPath), { recursive: true })
  const body = items.map((i) => JSON.stringify(i)).join('\n')
  fs.writeFileSync(qPath, items.length ? body + '\n' : '', 'utf8')
}

export function appendToQueue(velarDir: string, event: ActionEnvelope, warn: (msg: string) => void = () => {}): void {
  const qPath = queuePath(velarDir)
  fs.mkdirSync(path.dirname(qPath), { recursive: true })
  whileLocked(qPath, () => {
    fs.appendFileSync(qPath, JSON.stringify(event) + '\n', 'utf8')
    enforceQueueLimit(velarDir, warn)
  })
}

/** For records that the server has, or will never take. */
export function removeFromQueue(velarDir: string, ...actionIds: string[]): void {
  // After `velar uninstall` there is no folder any more, and none is made again.
  if (!fs.existsSync(queuePath(velarDir))) return
  whileLocked(queuePath(velarDir), () => {
    const before = readQueue(velarDir)
    const ids = new Set(actionIds)
    writeQueue(velarDir, before.filter((e) => !ids.has(e.actionId)))
    // Discarded while it was on its way: it did arrive.
    for (const e of before) ids.delete(e.actionId)
    if (ids.size > 0) countDiscarded(velarDir, -ids.size)
  })
}

const discardedPath = (velarDir: string): string => path.join(velarDir, 'queue', 'discarded.json')

/** Records that the size limit of the queue has cost the dashboard: how many, and when the last one. Counted since 0.8.0. */
export function readDiscarded(velarDir: string): { count: number; lastAt: string | null } {
  try {
    const { count, lastAt } = JSON.parse(fs.readFileSync(discardedPath(velarDir), 'utf8')) as { count?: unknown; lastAt?: unknown }
    if (Number.isSafeInteger(count) && (count as number) > 0) return { count: count as number, lastAt: typeof lastAt === 'string' && !Number.isNaN(Date.parse(lastAt)) ? lastAt : null }
  } catch {
    // None yet.
  }
  return { count: 0, lastAt: null }
}

/** Within the lock of the queue. Never throws. */
function countDiscarded(velarDir: string, more: number): void {
  try {
    const { count, lastAt } = readDiscarded(velarDir)
    if (count + more !== count && count + more >= 0) fs.writeFileSync(discardedPath(velarDir), JSON.stringify({ count: count + more, lastAt: more > 0 ? new Date().toISOString() : lastAt }) + '\n', 'utf8')
  } catch {
    // The count is information only.
  }
}

/** What came of sending one record: `sent`, no answer in time, no connection, or the number that the server answered (HTTP). */
export type SendAnswer = 'sent' | 'timeout' | 'no-connection' | number

const lastSendPath = (velarDir: string): string => path.join(velarDir, 'queue', 'last-send.json')

/** For `velar doctor`: the time and the answer. Nothing of the login or of the records. Never throws. */
export function noteLastSend(velarDir: string, answer: SendAnswer): void {
  try {
    fs.writeFileSync(lastSendPath(velarDir), JSON.stringify({ at: new Date().toISOString(), result: answer }) + '\n', 'utf8')
  } catch {
    // Information only. After `velar uninstall` there is no folder.
  }
}

export function readLastSend(velarDir: string): { at: string; result: SendAnswer } | null {
  try {
    const { at, result } = JSON.parse(fs.readFileSync(lastSendPath(velarDir), 'utf8')) as { at?: unknown; result?: unknown }
    if (typeof at === 'string' && !Number.isNaN(Date.parse(at)) && (result === 'sent' || result === 'timeout' || result === 'no-connection' || Number.isInteger(result))) return { at, result: result as SendAnswer }
  } catch {
    // Nothing was sent yet, or not since 0.8.0.
  }
  return null
}

const refusedPath = (velarDir: string): string => path.join(velarDir, 'queue', 'refused.jsonl')

/** Counts a record that the server refused: its id and the time, nothing of what is in it. Never throws. */
export function recordRefused(velarDir: string, actionId: string): void {
  try {
    fs.appendFileSync(refusedPath(velarDir), JSON.stringify({ actionId, at: new Date().toISOString() }) + '\n', 'utf8')
  } catch {
    // The count is information only.
  }
}

/** How many records were refused, and when the last one. Two hooks that sent the same one at the same time count once. */
export function readRefused(velarDir: string): { count: number; lastAt: string | null } {
  const ids = new Set<string>()
  let lastAt: string | null = null
  let lines: string[] = []
  try {
    lines = fs.readFileSync(refusedPath(velarDir), 'utf8').split('\n')
  } catch {
    // None yet.
  }
  for (const line of lines) {
    try {
      const { actionId, at } = JSON.parse(line) as { actionId?: unknown; at?: unknown }
      if (typeof actionId !== 'string') continue
      ids.add(actionId)
      if (typeof at === 'string' && !Number.isNaN(Date.parse(at))) lastAt = at
    } catch {
      // An empty or broken line.
    }
  }
  return { count: ids.size, lastAt }
}

/** Every hook does this. So the records are counted as lines, and not read. */
function enforceQueueLimit(velarDir: string, warn: (msg: string) => void): void {
  const lines = fs.readFileSync(queuePath(velarDir), 'utf8').split('\n').filter((l) => l.trim() !== '')
  if (lines.length > QUEUE_MAX) {
    fs.writeFileSync(queuePath(velarDir), lines.slice(-QUEUE_MAX).join('\n') + '\n', 'utf8')
    countDiscarded(velarDir, lines.length - QUEUE_MAX)
    warn(`⚠ Velar: local event queue exceeded ${QUEUE_MAX} items — oldest entries were discarded.\n`)
  }
}
