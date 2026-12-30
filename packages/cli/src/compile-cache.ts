import fs from 'node:fs'
import Module from 'node:module'
import path from 'node:path'

/**
 * Node.js keeps what it has compiled of the hook (0.8.0). Every hook is a new
 * process, and compiling the same files again was the largest part of what an
 * everyday check took. index.ts loads this file before any other.
 *
 * What lies there is run as code by the next hook. So:
 *  - It is under the `.velar` folder that holds the running copy of the CLI,
 *    `~/.velar/compile-cache/<version>`, whatever HOME says. The rule
 *    velar-self-protection keeps agents out of it, as out of the copy itself.
 *  - Only the person may read or write it. A folder that belongs to somebody
 *    else, that others may open, or that is a link is not used.
 *  - Each version has its own, named like its copy under `vendor/`. Node.js
 *    makes one for each of its own versions inside.
 *
 * Node.js compares what it reads with the source and compiles again when it does
 * not fit. Nothing here may keep the hook from judging: without the folder, or
 * before Node.js 22.1, it is as slow as before and decides the same.
 */
const VENDORED_RE = /^(.*[\\/]\.velar)[\\/]vendor[\\/]([^\\/]+)[\\/]node_modules[\\/]/

/** The two folders to make, the outer one first. null: not a copy that `velar init` has made. */
export function compileCacheFolders(file: string): [string, string] | null {
  const m = VENDORED_RE.exec(file)
  if (!m) return null
  const all = path.join(m[1], 'compile-cache')
  return [all, path.join(all, m[2])]
}

function isOnlyMine(dir: string): boolean {
  if (!fs.lstatSync(dir, { throwIfNoEntry: false })) fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const s = fs.lstatSync(dir)
  if (!s.isDirectory()) return false
  // Windows has no such bits; the profile of a user is closed to others there.
  return process.platform === 'win32' || (s.uid === process.getuid!() && (s.mode & 0o077) === 0)
}

export function useCompileCache(file: string): void {
  try {
    // Not in the types of Node.js 20.
    const { enableCompileCache } = Module as unknown as { enableCompileCache?: (dir: string) => unknown }
    const folders = enableCompileCache && compileCacheFolders(file)
    if (folders && folders.every(isOnlyMine)) enableCompileCache(folders[1])
  } catch {
    // Compiled as before.
  }
}

if (process.argv[2] === 'hook') useCompileCache(__filename)
