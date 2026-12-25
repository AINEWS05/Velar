import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

/**
 * Keyed digest of an operation's target (command or path) — 2026-12-01.
 *
 * HMAC-SHA256 with a random 32-byte key generated per project and stored
 * only in `.velar/fingerprint-salt` (mode 0600 where the OS supports it).
 * The key is never sent, logged or printed. Without it the server — or
 * anyone who obtains the dashboard data — cannot confirm a guessed command
 * by hashing it, which an unsalted SHA-256 allowed.
 *
 * Used by both the Action Envelope's `canonicalizedParameterDigest` and the
 * ask evidence's `paramDigest`, so an ask and its event carry the same value
 * within one project (and different values across projects).
 *
 * Format: 64 lowercase hex chars. The pre-0.5.0 unsalted digest was 32 hex
 * chars, so the length tells the two schemes apart; they must never be
 * compared with each other.
 */
const saltPath = (velarDir: string) => path.join(velarDir, 'fingerprint-salt')

export function fingerprintSalt(velarDir: string): Buffer {
  const p = saltPath(velarDir)
  try {
    const hex = fs.readFileSync(p, 'utf8').trim()
    if (/^[0-9a-f]{64}$/.test(hex)) return Buffer.from(hex, 'hex')
  } catch {
    // fall through: create
  }
  fs.mkdirSync(velarDir, { recursive: true })
  const salt = crypto.randomBytes(32)
  try {
    fs.writeFileSync(p, salt.toString('hex') + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    return salt
  } catch {
    // Another hook created it first (or it held garbage): use what is there if valid.
    const hex = fs.readFileSync(p, 'utf8').trim()
    if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error('invalid .velar/fingerprint-salt')
    return Buffer.from(hex, 'hex')
  }
}

/** HMAC-SHA256(project key, trimmed value), hex. Throws if the key cannot be read or created. */
export function keyedDigest(velarDir: string, value: string): string {
  return crypto.createHmac('sha256', fingerprintSalt(velarDir)).update(value.trim()).digest('hex')
}
