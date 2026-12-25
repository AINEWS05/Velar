import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { folderOf as folderFrom, resolveFolder } from './git-state'
import { FOLDER_NAME } from './path-value'
import type { PathFolder, PathState } from './path-value'
import { REPO_ROOT_DIR } from './shell-analysis'
import type { ShellAnalysis, ShellCommand } from './shell-analysis'

/**
 * `PATH="$(pwd)/evil:$PATH" git status` runs `evil/git` (2026-12-25). The line
 * reads like an ordinary command, but what runs is a file of the project.
 *
 * Adding a project folder to PATH is everyday work (`node_modules/.bin`,
 * `.venv/bin`), so the folder alone says nothing. Stopped only when a command
 * that every system has is really taken from there: the program exists in the
 * project or a temporary folder, or this line puts it there.
 */
const SYSTEM_COMMANDS = new Set([
  'git', 'ssh', 'scp', 'sftp', 'rsync', 'curl', 'wget', 'sudo', 'su', 'env', 'sh', 'bash', 'zsh', 'dash',
  'ls', 'cat', 'head', 'tail', 'grep', 'egrep', 'fgrep', 'find', 'sed', 'awk', 'cut', 'sort', 'uniq', 'wc', 'tr', 'diff', 'tee', 'xargs',
  'rm', 'cp', 'mv', 'ln', 'mkdir', 'rmdir', 'touch', 'chmod', 'chown', 'stat', 'du', 'df', 'date', 'id', 'whoami', 'uname', 'ps', 'tar', 'gzip', 'which',
])
/** Put files under a name, or into a folder. */
const COPIES = new Set(['cp', 'mv', 'ln', 'install', 'rsync'])
/** Stands for the working folder when the caller does not know it. Never looked at. */
const NO_FOLDER = '/no-working-folder'
/** No ordinary line needs this many different look-ups. */
const MAX_LOOK_UPS = 100

const isInside = (parent: string, child: string): boolean => {
  const rel = path.relative(parent, child)
  return rel === '' || !(rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel))
}
const realPath = (p: string): string => {
  try {
    return fs.realpathSync(p)
  } catch {
    return path.resolve(p)
  }
}

/** The nearest folder above that holds `.git`, or the folder itself. */
function projectRoot(dir: string): string {
  for (let d = dir; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.git'))) return d
    if (path.dirname(d) === d) return dir
  }
}

/** git answers for the whole repository; a folder of PATH needs the real place of its root. */
function folderOf(c: Pick<ShellCommand, 'dir'>, root: string): string | null {
  const rest = c.dir?.startsWith(REPO_ROOT_DIR) ? c.dir.slice(REPO_ROOT_DIR.length) : undefined
  return rest === undefined || root === NO_FOLDER ? folderFrom(c, root) : path.join(projectRoot(root), rest)
}

const isRelative = (p: string): boolean => !/^(?:[\\/~]|[A-Za-z]:|\$HOME\b|\$\{HOME\})/.test(p)
const fromWorkingFolder = (p: string): boolean => /^\$(?:PWD\b|\{PWD\})/.test(p)
const trimmed = (p: string): string => p.replace(/[\\/]+$/, '')
const lastPart = (p: string): string => trimmed(p).split(/[\\/]/).pop() ?? ''

/** Files named like a system command that this line writes. */
interface Placed {
  /** Where. */
  at: Set<string>
  /** As written, when the text does not say where (`$TMP/git`). */
  text: Set<string>
  /** In a folder that is not known: the line moved to one before. */
  somewhere: Set<string>
}

/** `-t DIR`, `-rtDIR`, `--target-directory=DIR`. */
const TARGET_OPTION_RE = /^(?:-[A-Za-su-z]*t[\s\S]*|--target-directory(?:=[\s\S]*)?)$/

/** `cp a b DIR`, `cp -t DIR a b`: what it copies, and to where. */
function copied(c: ShellCommand): { from: string[]; to?: string } {
  const words = c.argv.slice(1)
  let to: string | undefined
  // rsync -t keeps the times.
  const k = c.name === 'rsync' ? -1 : words.findIndex((w) => TARGET_OPTION_RE.test(w))
  if (k >= 0) {
    const [option] = words.splice(k, 1)
    const attached = option.startsWith('--') ? /=([\s\S]*)$/.exec(option)?.[1] : /t([\s\S]+)$/.exec(option.replace(/^-[^t]*/, ''))?.[1]
    to = attached ?? words.splice(k, 1)[0]
  }
  const from = words.filter((w) => !w.startsWith('-'))
  return { to: to ?? (from.length > 1 ? from.pop() : undefined), from }
}

/** The files a command writes under a name it gives, or makes a program. A download only when the name is written out. */
function namedFiles(c: ShellCommand): string[] {
  const words = c.argv.slice(1)
  if (c.name === 'tee' || c.name === 'chmod' || c.name === 'touch') return words.filter((w) => !w.startsWith('-'))
  if (c.name === 'dd') return words.flatMap((w) => /^of=([\s\S]+)$/.exec(w)?.[1] ?? [])
  // `--next`: another transfer, with options of its own.
  const next = c.name === 'curl' ? words.findIndex((w) => w === '--next' || w === '-:') : -1
  if (next >= 0) return [words.slice(0, next), words.slice(next + 1)].flatMap((part) => namedFiles({ ...c, argv: [c.argv[0], ...part] }))
  const into = c.name === 'curl' ? words.flatMap((w, k) => /^--output-dir(?:=([\s\S]*))?$/.exec(w)?.slice(1).map((v) => v ?? words[k + 1] ?? '') ?? []).pop() : undefined
  const option = c.name === 'curl' ? /^(?:-[A-Za-z#0-9]*?o|--output(?:=|$))([\s\S]*)$/ : c.name === 'wget' ? /^(?:-[A-Za-z]*?O|--output-document(?:=|$))([\s\S]*)$/ : undefined
  return option ? words.flatMap((w, k) => option.exec(w)?.slice(1).map((v) => (into === undefined ? '' : `${trimmed(into)}/`) + (v || (words[k + 1] ?? ''))) ?? []) : []
}

function placedOnLine(a: ShellAnalysis, root: string): Placed {
  const placed: Placed = { at: new Set(), text: new Set(), somewhere: new Set() }
  const add = (word: string, dir: string | null | undefined) => {
    const file = trimmed(word).replace(/\.exe$/i, '')
    const name = lastPart(file)
    if (!SYSTEM_COMMANDS.has(name)) return
    const base = folderOf({ dir }, root)
    if (base === null && (isRelative(file) || fromWorkingFolder(file))) placed.somewhere.add(name)
    else {
      const full = resolveFolder(file, base ?? root)
      if (full) placed.at.add(full)
      else placed.text.add(file)
    }
  }
  for (const w of a.fileWrites ?? []) add(w.path, w.dir)
  for (const c of a.commands) {
    for (const w of namedFiles(c)) add(w, c.dir)
    if (!COPIES.has(c.name)) continue
    const { from, to } = copied(c)
    if (to === undefined) continue
    add(to, c.dir)
    for (const f of from) add(`${trimmed(to)}/${lastPart(f)}`, c.dir)
  }
  return placed
}

/** Where a folder of PATH is, seen from the folder the command runs in. More than one when that is not known. */
function placesOf(f: PathFolder, c: ShellCommand, base: string | null, root: string): string[] {
  const setIn = folderOf({ dir: f.setIn }, root)
  const maybe = (c.maybeIn ?? []).map((dir) => folderOf({ dir }, root))
  if (f.text.includes(FOLDER_NAME)) {
    const names = new Set((setIn === null ? [root, ...maybe] : [setIn]).flatMap((d) => (d === null ? [] : path.basename(d))))
    return [...names].flatMap((name) => placesOf({ ...f, text: f.text.replaceAll(FOLDER_NAME, () => name) }, c, base, root))
  }
  const text = f.text === '' ? '.' : f.text
  const bases = fromWorkingFolder(text) ? [setIn, ...maybe] : !isRelative(text) ? [root] : base !== null ? [base, ...maybe] : [setIn, root, ...maybe]
  return [...new Set(bases.flatMap((b) => (b === null ? [] : resolveFolder(text, b) ?? [])))]
}

interface Look {
  placed: Placed
  root: string
  /** The folders whose programs are the project's own. Absent = the working folder is not known. */
  own?: string[]
  /** A file counts as a program without its execute bit. */
  anyMode: boolean
}

/** The program `name` in `dir`: one of the project's own, another one, or none. */
function programIn(dir: string, name: string, look: Look): 'own' | 'other' | undefined {
  if (!look.own) return undefined
  const file = (process.platform === 'win32' ? [name, `${name}.exe`] : [name]).map((n) => path.join(dir, n)).find((p) => {
    try {
      if (!fs.statSync(p).isFile()) return false
      // The shell passes over a file it may not run.
      if (!look.anyMode) fs.accessSync(p, fs.constants.X_OK)
      return true
    } catch {
      return false
    }
  })
  if (!file) return undefined
  // A link to an installed program (nix) is not the project's own.
  const real = realPath(file)
  return look.own.some((d) => isInside(d, real)) ? 'own' : 'other'
}

function takenFromFolder(state: PathState, c: ShellCommand, base: string | null, look: Look): boolean {
  const { name } = c
  if (state.folders.length > 0 && look.placed.somewhere.has(name)) return true
  for (const f of state.folders) {
    const places = placesOf(f, c, base, look.root)
    if (places.length === 0 && look.placed.text.has(`${trimmed(f.text)}/${name}`)) return true
    if (places.some((d) => look.placed.at.has(path.join(d, name)))) return true
    const found = places.map((d) => programIn(d, name, look))
    if (found.includes('own')) return true
    // The search ends at the first program found.
    if (found.length === 1 && found[0] === 'other') return false
  }
  return false
}

/** A command of the line that every system has is taken from a folder the line put in front of PATH. */
export function runsFromAddedFolder(a: ShellAnalysis, cwd: string | undefined): boolean {
  const commands = a.commands.filter((c) => c.paths && SYSTEM_COMMANDS.has(c.name) && !/[\\/]/.test(c.argv[0]))
  if (commands.length === 0) return false
  const known = cwd !== undefined && path.isAbsolute(cwd)
  const root = known ? cwd : NO_FOLDER
  const look: Look = {
    placed: placedOnLine(a, root),
    root,
    own: known ? [projectRoot(cwd), os.tmpdir(), '/tmp', '/var/tmp'].map(realPath) : undefined,
    anyMode: process.platform === 'win32' || a.commands.some((c) => c.name === 'chmod'),
  }
  const seen = new Map<PathState, Set<string>>()
  let lookUps = 0
  for (const c of commands) {
    const base = folderOf(c, root)
    for (const state of c.paths!) {
      if (state.unclear) return true
      const done = seen.get(state) ?? new Set<string>()
      seen.set(state, done)
      const key = [c.name, base, ...(c.maybeIn ?? [])].join('\0')
      if (done.has(key)) continue
      done.add(key)
      if (++lookUps > MAX_LOOK_UPS || takenFromFolder(state, c, base, look)) return true
    }
  }
  return false
}
