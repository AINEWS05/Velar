import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * Who ran an operation, as the dashboard sees it (2026-12-25): an HMAC-SHA256
 * of the computer and user name under a random key that stays in
 * `~/.velar/actor-key` (mode 0600). Before 0.5.0 it was an unkeyed SHA-256,
 * which anyone holding the data could check against guessed names.
 *
 * The key is never sent, logged or shown. Without a key the actor is
 * "unknown": there is no fallback to the unkeyed form.
 *
 * 64 hex characters; the form of before 0.5.0 has 32.
 */
export const UNKNOWN_ACTOR = 'unknown'

const KEY_RE = /^[0-9a-f]{64}$/

function readKey(file: string): Buffer | null {
  let hex: string
  try {
    hex = fs.readFileSync(file, 'utf8').trim()
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err // there, but not readable: do not replace it
  }
  if (!KEY_RE.test(hex)) return null
  if (process.platform !== 'win32' && (fs.statSync(file).mode & 0o077) !== 0) fs.chmodSync(file, 0o600)
  return Buffer.from(hex, 'hex')
}

/** Several hooks can start at once: the key appears complete or not at all, and all of them use the one that is there in the end. */
function createKey(file: string): Buffer | null {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const own = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
  fs.writeFileSync(own, crypto.randomBytes(32).toString('hex') + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' })
  try {
    fs.linkSync(own, file)
  } catch {
    // Another hook was first; or the file holds something that is not a key; or there are no hard links here.
    const there = readKey(file)
    if (there) return there
    fs.renameSync(own, file)
  } finally {
    fs.rmSync(own, { force: true })
  }
  return readKey(file)
}

export const readLocalKey = readKey
/** One of Velar's random keys on this machine; made when it is not there yet. */
export const readOrCreateLocalKey = (file: string): Buffer | null => readKey(file) ?? createKey(file)

export function computeActor(homeDir?: string): string {
  try {
    const file = path.join(homeDir ?? os.homedir(), '.velar', 'actor-key')
    const key = readOrCreateLocalKey(file)
    if (!key) return UNKNOWN_ACTOR
    return crypto.createHmac('sha256', key).update(`${os.hostname()}:${os.userInfo().username}`).digest('hex')
  } catch {
    return UNKNOWN_ACTOR
  }
}

/** An event that an older version queued still carries the unkeyed form. It is replaced before it is sent. */
export function withKeyedActor<T extends { actor: string }>(event: T): T {
  return /^[0-9a-f]{32}$/.test(event.actor) ? { ...event, actor: computeActor() } : event
}
