import fs from 'node:fs'
import path from 'node:path'

const LOCK_WAIT_MS = 400
const LOCK_STALE_MS = 10_000

const pause = (ms: number) => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

/**
 * Holds `<file>.lock` until the function that comes back is called. Hooks of
 * several operations run at the same time, and next to them the program that
 * sends the records (report-sender.ts). null = the others did not finish in time.
 */
export function lock(file: string): (() => void) | null {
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

/**
 * Reads and writes a queue file as one step. Without the lock two processes
 * read the same file, and the one that writes last takes out what the other put
 * in. When the lock does not come free the step is done all the same: a record
 * that may get lost for the dashboard holds up no operation.
 */
export function whileLocked<T>(file: string, step: () => T): T {
  const release = lock(file)
  try {
    return step()
  } finally {
    try {
      release?.()
    } catch {
      // It counts as left behind after a while.
    }
  }
}
