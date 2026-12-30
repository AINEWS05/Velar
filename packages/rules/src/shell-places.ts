import type { NormalizedOperation } from '@usevelar/shared'
import { changedInPlace, copyOf, downloadsTo, nameOf, placeOf, unpacksInto } from './ci-files'
import { removed } from './hook-files'
import { dataWords } from './listing'
import { filesWritten } from './program-text'
import { dirOfWord, type InlineCode, type ShellCommand } from './shell-analysis'
import { shellAnalysisOf, writingCommandsOf } from './shell-rules'

/**
 * Which files a command names, and which it writes, as whole paths
 * (2026-12-29). For what a person writes into velar.yaml (user-rules.ts) and
 * for velar.yaml itself (policy-file.ts). The reading of the commands is that of
 * the rules about CI files (ci-files.ts) and hooks (hook-files.ts).
 */

/** The folders a word can be read from: inside a substitution there can be several. */
const from = (word: string, c: ShellCommand, cwd: string | undefined): string[] => [dirOfWord(c, word), ...(c.maybeIn ?? [])].map((dir) => placeOf(word, dir, cwd))

/** A path in quotes, in a program that is not read further. */
const QUOTED_RE = /(['"`])([^'"`\n\s]{1,300})\1/g
const WRITES_RE = /write|\bdump\b|\bappend|truncate|rename|unlink|remove|rmtree|\brm\w*\s*\(|copy|\bmove\b|['"](?:[wax]\+?[bt]?|r\+b?)['"]|>/i
const quoted = (code: string): string[] => [...code.matchAll(QUOTED_RE)].map((m) => m[2])

function programPlaces({ interpreter, code, by }: InlineCode, cwd: string | undefined, written: boolean): string[] {
  const named = written && (interpreter === 'python' || interpreter === 'node') ? filesWritten(interpreter, code) : null
  // Deleting is no writing for filesWritten().
  const words = !written ? quoted(code) : named && named.length > 0 ? named : WRITES_RE.test(code.replace(/\bstd(?:out|err)\s*\.\s*write/g, '').replace(/=>|->|>=|%>/g, '')) ? quoted(code) : []
  return words.map((w) => placeOf(w, by?.dir, cwd))
}

function writtenBy(c: ShellCommand): string[] {
  const files = [...removed(c), ...(changedInPlace(c)?.files ?? [])]
  if (c.name === 'touch' || c.name === 'mkdir') files.push(...c.argv.slice(1).filter((w) => !w.startsWith('-')))
  if (c.name === 'curl' || c.name === 'wget') files.push(...downloadsTo(c))
  const unpacked = unpacksInto(c)
  if (unpacked !== undefined) files.push(unpacked)
  const copy = copyOf(c)
  if (copy) {
    files.push(copy.to)
    const into = copy.to.replace(/[\\/]*$/, '/')
    // `cp a dir`: whether that is a folder, the line does not say. `cp a b.txt` says enough.
    for (const s of copy.folder || !/\.\w+$/.test(copy.to) ? copy.sources : []) {
      const name = nameOf(s)
      if (name !== null) files.push(into + name)
    }
  }
  return files
}

/** What the command creates, changes, moves away or deletes. */
export function placesWritten(op: NormalizedOperation): string[] {
  const a = shellAnalysisOf(op)
  if (!a) return []
  const files = a.fileWrites ?? a.redirectWrites.map((path) => ({ path, dir: undefined, maybeIn: undefined }))
  return [
    ...files.flatMap((w) => [w.dir, ...(w.maybeIn ?? [])].map((dir) => placeOf(w.path, dir, op.cwd))),
    ...writingCommandsOf(op).flatMap((c) => writtenBy(c).flatMap((w) => from(w, c, op.cwd))),
    ...a.inlineCode.flatMap((code) => programPlaces(code, op.cwd, true)),
  ]
}

/** What stands in an argument: `file`, `--file=x`, `if=x`, `@x`. */
function pathWords(c: ShellCommand): string[] {
  const data = dataWords(c)
  return c.argv.flatMap((w, k) => {
    if (k === 0 || data.includes(k)) return []
    const at = w.indexOf('=')
    const value = at > 0 && /^[\w-]+$/.test(w.slice(0, at)) ? [w.slice(at + 1)] : []
    return [...(w.startsWith('-') ? [] : [w]), ...value].map((x) => x.replace(/^@/, '')).filter((x) => x !== '')
  })
}

/** Commands that show their arguments and open none of them. */
const ONLY_TEXT = new Set(['echo', 'printf', 'true', 'false', ':'])

/** Every place that the command names, to read it or to write it. A search term or a commit message is none. */
export function placesNamed(op: NormalizedOperation): string[] {
  const a = shellAnalysisOf(op)
  if (!a) return []
  return [
    ...a.commands.filter((c) => !ONLY_TEXT.has(c.name)).flatMap((c) => [...pathWords(c), ...(c.stdinFile === undefined ? [] : [c.stdinFile])].flatMap((w) => from(w, c, op.cwd))),
    ...a.inlineCode.flatMap((code) => programPlaces(code, op.cwd, false)),
    ...placesWritten(op),
  ]
}
