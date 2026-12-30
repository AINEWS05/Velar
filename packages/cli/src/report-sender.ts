import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { ActionEnvelope } from '@usevelar/shared'
import { appendToQueue } from './queue'

/**
 * What a hook does for the dashboard (0.7.1): it writes the record into the
 * queue on this computer and starts another program that sends the queue
 * (send-reports.ts). It uses no network itself.
 *
 * Up to 0.7.0 the hook sent the record after it had decided, and gave up after
 * 1.5 seconds. Giving up does not end a question to a name server: Node keeps
 * the process until the system has given up too, about 10 seconds, and
 * `process.exit` waits for it as well. The hook's own time limit then ended the
 * process, and an operation that had been allowed was blocked.
 *
 * One sender for each project at a time. The file `queue/sender` says that one
 * was started: until it is gone or CLAIM_MS old, no hook starts another. A
 * sender at work makes it new again before each step. One that sent everything
 * takes the file away; one that could not leaves it, so that a network that is
 * down is not tried at every operation. One whose time is up starts the next one,
 * so that a long queue gets shorter also when nobody works.
 */
export const LINGER_MS = 5_000
/** The sender ends itself then, whatever it waits for. The first answer to a new process is the slowest, so it does not end soon. */
export const SENDER_LIFE_MS = 120_000
/** Longer than the longest step of a sender: one answer that never comes (SEND_TIMEOUT_MS in reporter.ts). */
export const CLAIM_MS = 30_000

const claimPath = (velarDir: string): string => path.join(velarDir, 'queue', 'sender')

/** The name of this claim, or null when a sender is there or was there a moment ago. */
export function claimSending(velarDir: string): string | null {
  const file = claimPath(velarDir)
  try {
    // Without the sign: the clock of the file system can be a little ahead.
    if (Math.abs(Date.now() - fs.statSync(file).mtimeMs) < CLAIM_MS) return null
    fs.rmSync(file, { force: true })
  } catch {
    // There is none.
  }
  const name = randomUUID()
  try {
    fs.writeFileSync(file, name, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    return name
  } catch {
    return null
  }
}

/** False after another hook has taken over, and after `velar uninstall`. */
export function holdsClaim(velarDir: string, name: string): boolean {
  try {
    return fs.readFileSync(claimPath(velarDir), 'utf8') === name
  } catch {
    return false
  }
}

/** Before each step of the sender: true while the claim is its own, which counts from now again. */
export function keepClaim(velarDir: string, name: string): boolean {
  if (!holdsClaim(velarDir, name)) return false
  try {
    fs.utimesSync(claimPath(velarDir), new Date(), new Date())
    return true
  } catch {
    return false
  }
}

export const releaseClaim = (velarDir: string): void => fs.rmSync(claimPath(velarDir), { force: true })

/** Starts the sender and does not wait for it. Never throws: without it the records stay in the queue. */
export function startSender(velarDir: string): void {
  try {
    const name = claimSending(velarDir)
    if (name === null) return
    const child = spawn(process.execPath, [path.join(__dirname, 'send-reports.js'), velarDir, name], {
      // Not the project: on Windows a folder that a process stands in cannot be deleted.
      cwd: path.parse(process.execPath).root,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    })
    child.on('error', () => {})
    child.unref()
  } catch {
    // The same.
  }
}

/** For the hooks, after the decision. Never throws: what becomes of the record changes no decision. */
export function reportEvent(velarDir: string, event: ActionEnvelope, options: { warn?: (msg: string) => void; startSender?: (velarDir: string) => void } = {}): void {
  try {
    appendToQueue(velarDir, event, options.warn)
    ;(options.startSender ?? startSender)(velarDir)
  } catch {
    // The local log has the record.
  }
}
