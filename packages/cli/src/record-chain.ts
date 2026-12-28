import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readLocalKey, readOrCreateLocalKey } from './actor-key'

/**
 * Records that show when they were changed afterwards (0.7.0).
 *
 * Every line of a record file ends with `"chain":{"n":…,"mac":"…","key":"…"}`:
 * its number, an HMAC-SHA256 over the line before and this one, and which key it
 * was made with (not the key). The key is random and lies in
 * `~/.velar/record-key`. A line that is changed, taken out, put in or moved no
 * longer fits. The last number and MAC are also kept apart from the file, in
 * `~/.velar/record-heads`, so that a missing end shows too.
 *
 * What it cannot do: whoever owns the computer can read the key and make
 * everything anew. A copy of the last number and MAC in somebody else's hands
 * (`velar report` prints them) shows that as well.
 *
 * Lines from before 0.7.0 have no link. The first linked line covers what
 * stands before it, so they are fixed from then on.
 *
 * To record never fails over this: without a key or a lock the line is written
 * without a link, and is counted as such.
 */

export interface Link {
  n: number
  mac: string
}

const LINK_RE = /,"chain":\{"n":(\d{1,15}),"mac":"([0-9a-f]{64})","key":"([0-9a-f]{8})"(,"start":true)?\}\}$/
const LOCK_WAIT_MS = 400
const LOCK_STALE_MS = 10_000

const keyFile = (home: string) => path.join(home, '.velar', 'record-key')
/** Tells the keys of two machines apart, and says nothing about the key. */
const idOf = (key: Buffer) => crypto.createHmac('sha256', key).update('which key').digest('hex').slice(0, 8)
const macOf = (key: Buffer, before: string, n: number, body: string) => crypto.createHmac('sha256', key).update(`${before}\n${n}\n${body}`).digest('hex')

/** Named after the file it belongs to, without saying which that is. */
function headFile(file: string, home: string): string {
  let folder = path.dirname(path.resolve(file))
  try {
    folder = fs.realpathSync(folder)
  } catch {
    // Not there (any more): the path as it was given.
  }
  return path.join(home, '.velar', 'record-heads', `${crypto.createHash('sha256').update(path.join(folder, path.basename(file))).digest('hex').slice(0, 32)}.json`)
}

/** null: none, or one that was made with another key. */
function readHead(file: string, key: Buffer): Link | null {
  try {
    const h = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Link & { key: string }>
    return h.key === idOf(key) && Number.isSafeInteger(h.n) && typeof h.mac === 'string' && /^[0-9a-f]{64}$/.test(h.mac) ? { n: h.n as number, mac: h.mac } : null
  } catch {
    return null
  }
}

/** Never half written: a hook can be cut off at any time. */
function writeHead(file: string, head: Link, key: Buffer): void {
  const own = `${file}.${process.pid}.tmp`
  fs.writeFileSync(own, JSON.stringify({ ...head, key: idOf(key) }), { encoding: 'utf8', mode: 0o600 })
  fs.renameSync(own, file)
}

const pause = (ms: number) => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

/** Hooks of several operations run at the same time. null = the others did not finish in time. */
function lock(file: string): (() => void) | null {
  const name = `${file}.lock`
  const until = Date.now() + LOCK_WAIT_MS
  for (;;) {
    try {
      fs.closeSync(fs.openSync(name, 'wx', 0o600))
      return () => fs.rmSync(name, { force: true })
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'ENOENT') fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      else if (code !== 'EEXIST' && code !== 'EPERM') return null
      else {
        try {
          // Left behind by a hook that was cut off.
          if (Date.now() - fs.statSync(name).mtimeMs > LOCK_STALE_MS) fs.rmSync(name, { force: true })
        } catch {
          // Gone in the meantime.
        }
      }
    }
    if (Date.now() > until) return null
    pause(2)
  }
}

const countLines = (bytes: Buffer): number => bytes.toString('utf8').split('\n').filter((l) => l !== '').length
const NEW_LINE = 10

/** The last link in the file, whoever wrote it, and whether the last line is whole. Looks at the end only: most files are long. */
function endOf(file: string): { link: (Link & { key: string }) | null; whole: boolean } {
  let fd: number
  try {
    fd = fs.openSync(file, 'r')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { link: null, whole: true }
    throw err
  }
  try {
    const size = fs.fstatSync(fd).size
    const part = Buffer.alloc(Math.min(size, 64 * 1024))
    fs.readSync(fd, part, 0, part.length, size - part.length)
    const lines = part.toString('utf8').split('\n')
    for (let k = lines.length - 1; k >= 0; k--) {
      const m = LINK_RE.exec(lines[k])
      if (m) return { link: { n: Number(m[1]), mac: m[2], key: m[3] }, whole: part.at(-1) === NEW_LINE }
    }
    return { link: null, whole: size === 0 || part.at(-1) === NEW_LINE }
  } finally {
    fs.closeSync(fd)
  }
}

/** What the next record links to; null = the chain begins (again). */
function linkToFollow(file: string, key: Buffer, head: Link | null, end: (Link & { key: string }) | null): Link | null {
  if (!head) return null
  if (end && end.n === head.n && end.mac === head.mac) return head
  // Something was written that this path does not know of: by a hook that was cut off before noting it, while the
  // folder had another name, or with the key of another machine. If all that is known here is still there, go on after it.
  const s = scan(fs.existsSync(file) ? fs.readFileSync(file) : Buffer.alloc(0), key, head)
  // Known records are gone: a link to them keeps that visible.
  if (!s.headSeen) return head
  return s.last && s.goesOn ? s.last : null
}

/** Adds one record. Throws only when the file itself cannot be written, as `appendFileSync` does. */
export function appendRecord(file: string, record: object, home: string = os.homedir()): void {
  const body = JSON.stringify(record)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  let written = false
  let release: (() => void) | null = null
  try {
    const key = readOrCreateLocalKey(keyFile(home))
    const headPath = headFile(file, home)
    release = key && lock(headPath)
    if (key && release) {
      const end = endOf(file)
      // The rest of a line that was cut off stays a line of its own.
      const gap = end.whole ? '' : '\n'
      const after = linkToFollow(file, key, readHead(headPath, key), end.link)
      let next: Link
      if (after) next = { n: after.n + 1, mac: macOf(key, after.mac, after.n + 1, body) }
      else {
        const there = Buffer.concat([fs.existsSync(file) ? fs.readFileSync(file) : Buffer.alloc(0), Buffer.from(gap)])
        const n = countLines(there) + 1
        next = { n, mac: macOf(key, crypto.createHash('sha256').update(there).digest('hex'), n, body) }
      }
      const link = { ...next, key: idOf(key), ...(after ? {} : { start: true }) }
      fs.appendFileSync(file, `${gap}${body.slice(0, -1)},"chain":${JSON.stringify(link)}}\n`, 'utf8')
      written = true
      writeHead(headPath, next, key)
    }
  } catch {
    // Below, without a link.
  } finally {
    try {
      release?.()
    } catch {
      // It counts as left behind after a while.
    }
  }
  if (!written) fs.appendFileSync(file, body + '\n', 'utf8')
}

/** After `velar uninstall` has removed the records themselves. */
export function forgetRecords(file: string, home: string = os.homedir()): void {
  fs.rmSync(headFile(file, home), { force: true })
}

export interface RecordCheck {
  /** Lines that hold something. */
  lines: number
  /** With a link, the foreign ones too. */
  linked: number
  /** Linked with a key that is not here: on another computer, by another user, or before the key was lost. They cannot be checked. */
  foreign: number
  /** Before the first link: fixed only since then. */
  older: number
  /** Written without a link, after the first one. */
  unlinked: number
  /** Places where a line does not fit the one before: changed, taken out, put in or moved. */
  broken: number
  /** The chain began again, because its end was not known: a folder that was moved, or a lost file in the home folder. */
  restarts: number
  /** The file ends before the last record that was written. null = the last one is not known. */
  endMissing: boolean | null
  /** `no-key`: none of the links was made with the key that is here. */
  state: 'checked' | 'no-key' | 'no-links' | 'unreadable'
  last: Link | null
}

/** A record that somebody noted: as it was, there but not as it was, with a foreign key, or not there. */
export type Noted = 'fits' | 'altered' | 'cannot-tell' | 'not-found'

interface Scan extends Pick<RecordCheck, 'lines' | 'linked' | 'foreign' | 'older' | 'unlinked' | 'broken' | 'restarts' | 'last'> {
  headSeen: boolean
  /** After the record of `head` only links that fit, made with this key. */
  goesOn: boolean
  noted: Noted
}

function scan(bytes: Buffer, key: Buffer | null, head: Link | null, at?: Link): Scan {
  const out: Scan = { lines: 0, linked: 0, foreign: 0, older: 0, unlinked: 0, broken: 0, restarts: 0, last: null, headSeen: false, goesOn: false, noted: 'not-found' }
  const id = key && idOf(key)
  const before = crypto.createHash('sha256')
  for (let from = 0; from < bytes.length; ) {
    const nl = bytes.indexOf(NEW_LINE, from)
    const end = nl < 0 ? bytes.length : nl
    const line = bytes.toString('utf8', from, end)
    const m = LINK_RE.exec(line)
    if (line !== '') out.lines++
    if (m) {
      const link: Link = { n: Number(m[1]), mac: m[2] }
      const isNoted = at !== undefined && link.n === at.n && link.mac.startsWith(at.mac)
      out.linked++
      if (!key || m[3] !== id) {
        out.foreign++
        out.goesOn = false
        if (isNoted && out.noted === 'not-found') out.noted = 'cannot-tell'
      } else {
        const body = line.slice(0, m.index) + '}'
        const prev = out.last
        const fits = m[4]
          ? link.n === out.lines && macOf(key, before.copy().digest('hex'), link.n, body) === link.mac
          : prev !== null && link.n === prev.n + 1 && macOf(key, prev.mac, link.n, body) === link.mac
        if (!fits) {
          out.broken++
          out.goesOn = false
        } else if (m[4] && prev) out.restarts++
        if (head && link.n === head.n && link.mac === head.mac) out.headSeen = out.goesOn = true
        if (isNoted && out.noted !== 'fits') out.noted = fits ? 'fits' : 'altered'
        out.last = link
      }
    } else if (line !== '') {
      if (out.linked > 0) out.unlinked++
      else out.older++
    }
    before.update(bytes.subarray(from, nl < 0 ? end : nl + 1))
    from = nl < 0 ? end : nl + 1
  }
  return out
}

/** Reads a record file and checks every link. `at`: also says what became of that record (a printed code; the beginning of its MAC is enough). */
export function checkRecords(file: string, home: string = os.homedir(), at?: Link): RecordCheck & { noted: Noted } {
  let key: Buffer | null = null
  try {
    key = readLocalKey(keyFile(home))
  } catch {
    // As if it were not there.
  }
  const head = key && readHead(headFile(file, home), key)
  let bytes = Buffer.alloc(0)
  let unreadable = false
  try {
    bytes = fs.readFileSync(file)
  } catch (err) {
    unreadable = (err as NodeJS.ErrnoException).code !== 'ENOENT'
  }
  const { headSeen, goesOn: _goesOn, ...found } = scan(bytes, key, head, at)
  const state = unreadable ? 'unreadable' : head || found.linked > found.foreign ? 'checked' : found.linked > 0 ? 'no-key' : 'no-links'
  return { ...found, state, endMissing: head && !unreadable ? !headSeen : null }
}
