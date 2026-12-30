import fs from 'node:fs'
import path from 'node:path'
import { globMatcher } from '@usevelar/rules/dist/glob-match'
import type { NormalizedOperation } from '@usevelar/shared'
import { realFolder } from './policy-trust'

/**
 * Whether an operation is the one an exception was made for (0.8.0). An
 * exception takes a rule away, so everything here is read as narrowly as it can
 * be: a command word for word, in the folder of velar.yaml; a file by where it
 * really lies.
 */

const slashes = (p: string): string => p.replace(/\\/g, '/')
const onWindows = process.platform === 'win32'

export const sameFolder = (a: string, b: string): boolean => realFolder(a) === realFolder(b)

/** Where the file lies once links are followed, also when it is not there yet. */
function realPlace(file: string): string {
  const rest: string[] = []
  for (let at = file; ; at = path.dirname(at)) {
    try {
      return path.join(fs.realpathSync.native(at), ...rest)
    } catch {
      // A link that leads nowhere: what would be written there, nobody can say.
      if (isLink(at) || path.dirname(at) === at) return ''
      rest.unshift(path.basename(at))
    }
  }
}
function isLink(p: string): boolean {
  try {
    return fs.lstatSync(p).isSymbolicLink()
  } catch {
    return false
  }
}

/** The way from the folder to a file in it; null = it is not in it. */
function inside(folder: string, file: string): string | null {
  const way = path.relative(folder, file)
  return way === '' || way.startsWith('..') || path.isAbsolute(way) ? null : slashes(way)
}

/** `cwd`: for a path that does not say where it begins. */
export function fitsPath(globs: readonly string[], op: NormalizedOperation, root: string, cwd: string): boolean {
  // Grep over a folder shows many files, and only its folder is known.
  if ((op.operationType !== 'file_read' && op.operationType !== 'file_write') || !op.path || op.contentSearch) return false
  const file = path.resolve(op.cwd ?? cwd, op.path)
  const realRoot = realFolder(root)
  const named = inside(root, file) ?? inside(realRoot, file)
  const real = inside(realRoot, realPlace(file))
  if (named === null || real === null) return false
  return globs.some((g) => {
    const test = globMatcher(slashes(g).replace(/^\.\//, ''), { slashSensitive: true, caseInsensitive: onWindows })
    return test.test(named) && test.test(real)
  })
}
