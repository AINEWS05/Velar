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

export function removeFromQueue(velarDir: string, actionId: string): void {
  // After `velar uninstall` there is no folder any more, and none is made again.
  if (!fs.existsSync(queuePath(velarDir))) return
  whileLocked(queuePath(velarDir), () => writeQueue(velarDir, readQueue(velarDir).filter((e) => e.actionId !== actionId)))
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

function enforceQueueLimit(velarDir: string, warn: (msg: string) => void): void {
  const items = readQueue(velarDir)
  if (items.length > QUEUE_MAX) {
    const trimmed = items.slice(items.length - QUEUE_MAX)
    writeQueue(velarDir, trimmed)
    warn(`⚠ Velar: local event queue exceeded ${QUEUE_MAX} items — oldest entries were discarded.\n`)
  }
}
