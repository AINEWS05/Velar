import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { AddedRule } from '@usevelar/rules/dist/user-rules'
import { readLocalKey, readOrCreateLocalKey } from './actor-key'
import type { RuleException } from './policy-content'
import { appendRecord } from './record-chain'

/**
 * What a person has confirmed with `velar policy trust` (0.8.0): one line for
 * each time, in `~/.velar/policy-trust.jsonl`. It holds when, why, what, and the
 * SHA-256 of the velar.yaml it was, and nothing about who. It stays on this
 * computer and is sent nowhere.
 *
 * Outside the project, so that no repository can bring one along, and bound to
 * the folder, so that a copy of the file somewhere else is not confirmed. Each
 * line is signed with the key of the records (record-chain.ts): one that Velar
 * did not write counts as none. As there, whoever owns the computer can read that
 * key; an agent is stopped from it by the rules.
 */
export interface TrustRecord {
  timestamp: string
  type: 'policy_trust'
  /** The folder of velar.yaml, as a hash: a path can name a person or a customer. */
  folder: string
  /** SHA-256 of velar.yaml. Of nothing, when it was deleted. */
  file: string
  reason: string
  /** What this confirmed: exceptions, and rules of the person that no longer hold. */
  exceptions: RuleException[]
  removed: string[]
  /** The person's own rules from then on. They hold until a later line says otherwise, whatever becomes of the file. */
  rules: AddedRule[]
  /** The branch it was confirmed on (branchOf in policy-watch.ts). */
  branch?: string | null
}

/**
 * What the hooks saw afterwards (policy-watch.ts). `policy_end`: velar.yaml was
 * another one, so this confirmation is over, also when the file comes back.
 * `policy_seen`: this version lay on this branch, and nobody had changed it.
 */
export interface WatchRecord {
  timestamp: string
  type: 'policy_end' | 'policy_seen'
  folder: string
  /** SHA-256 of the velar.yaml that was there. */
  file: string
  /** Of the confirmation it is about: `timestamp`. A new one starts afresh. */
  of: string
  branch: string | null
}

export interface TrustState {
  record: TrustRecord
  ended: boolean
  /** seenKey() of each version that a branch had. */
  seen: Set<string>
}

export const seenKey = (branch: string, file: string): string => `${branch} ${file}`

export const trustFile = (home: string = os.homedir()): string => path.join(home, '.velar', 'policy-trust.jsonl')
const keyFile = (home: string): string => path.join(home, '.velar', 'record-key')

export const hashOf = (bytes: Buffer | string): string => crypto.createHash('sha256').update(bytes).digest('hex')

export function realFolder(folder: string): string {
  try {
    return fs.realpathSync.native(folder)
  } catch {
    return path.resolve(folder)
  }
}
export const folderKey = (folder: string): string => hashOf(realFolder(folder)).slice(0, 32)

const markOf = (key: Buffer, record: TrustRecord | WatchRecord): string => crypto.createHmac('sha256', key).update(`policy-trust\n${JSON.stringify(record)}`).digest('hex')

function same(a: string, b: unknown): boolean {
  return typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b))
}

/** The last valid confirmation for each folder, and what was seen since. Never throws: what cannot be read is not confirmed. */
export function readTrust(home: string = os.homedir()): Map<string, TrustState> {
  const last = new Map<string, TrustState>()
  try {
    const raw = fs.readFileSync(trustFile(home), 'utf8')
    const key = readLocalKey(keyFile(home))
    if (!key) return last
    for (const line of raw.split('\n')) {
      if (line === '') continue
      try {
        const { chain: _chain, mark, ...record } = JSON.parse(line) as (TrustRecord | WatchRecord) & { chain?: unknown; mark?: unknown }
        if (!same(markOf(key, record as TrustRecord | WatchRecord), mark)) continue
        const now = last.get(record.folder)
        if (record.type === 'policy_trust') last.set(record.folder, { record, ended: false, seen: new Set(typeof record.branch === 'string' ? [seenKey(record.branch, record.file)] : []) })
        else if (now?.record.timestamp !== record.of) continue
        else if (record.type === 'policy_end') now.ended = true
        else if (record.branch !== null) now.seen.add(seenKey(record.branch, record.file))
      } catch {
        // A line that was cut off.
      }
    }
  } catch {
    // Nothing was ever confirmed here.
  }
  return last
}

function append(record: TrustRecord | WatchRecord, home: string): void {
  const key = readOrCreateLocalKey(keyFile(home))
  if (!key) throw new Error(`${keyFile(home)} cannot be read`)
  // As JSON gives it back: without what is undefined.
  const plain = JSON.parse(JSON.stringify(record)) as TrustRecord | WatchRecord
  appendRecord(trustFile(home), { ...plain, mark: markOf(key, plain) }, home)
  if (process.platform !== 'win32') fs.chmodSync(trustFile(home), 0o600)
}

export const writeWatch = (record: WatchRecord, home: string = os.homedir()): void => append(record, home)

/** Throws when it cannot be written, and when what was written does not count. */
export function writeTrust(record: TrustRecord, home: string = os.homedir()): void {
  append(record, home)
  if (readTrust(home).get(record.folder)?.record.timestamp !== record.timestamp) throw new Error(`${trustFile(home)} does not hold what was written`)
}
