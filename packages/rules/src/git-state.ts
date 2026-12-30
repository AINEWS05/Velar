import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { NormalizedOperation } from '@usevelar/shared'
import { gitInvocation, positionals } from './coverage-rules'
import { analyzeShellCommand, dirOfWord, REPO_ROOT_DIR, type ShellCommand } from './shell-analysis'

/**
 * `git reset --hard` and `git branch -D` destroy work only when there is
 * something to destroy. Velar looks (2026-12-25): uncommitted changes in the
 * working tree, commits that no other branch, tag or remote holds. When it
 * cannot tell (no such folder, a name that is not fixed text, git too slow),
 * the answer is "loses".
 *
 * The checks run git in a folder an agent may have prepared, so nothing in
 * that repository's configuration may run a program: no file system monitor,
 * no clean/process filters, no locks (so no index is written and no hook
 * runs), no fetch of missing objects (it would start the repository's ssh
 * program), no submodules. And git itself never comes from the
 * project.
 */
const TIMEOUT_MS = 1500
/** For all questions about one operation: a line with many of these commands must not outlast the hook. */
const TOTAL_MS = 4000

/** Where git is asked, and the git that is asked. */
export interface Place {
  dir: string
  program: string
  time: { left: number }
  /** The repository is the one in `dir`, whatever GIT_DIR says: asked for `rm`, which does not know that variable. */
  byFolder?: true
}

const TIME = new WeakMap<NormalizedOperation, { left: number }>()

export const realPath = (p: string): string => {
  try {
    return fs.realpathSync(p)
  } catch {
    return path.resolve(p)
  }
}

export const isInside = (parent: string, child: string): boolean => {
  const rel = path.relative(parent, child)
  return rel === '' || !(rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel))
}

/** The nearest folder above that holds `.git`, or the folder itself. */
function repositoryRoot(dir: string): string {
  for (let d = dir; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.git'))) return d
    if (path.dirname(d) === d) return dir
  }
}

/** An absolute path from PATH: never a program in the working folder (Windows looks there first) or elsewhere in the project. */
function gitProgram(folders: string[]): string | null {
  const own = [...new Set(folders.flatMap((d) => [realPath(d), realPath(repositoryRoot(d))]))]
  const name = process.platform === 'win32' ? 'git.exe' : 'git'
  for (const dir of (process.env.PATH ?? process.env.Path ?? '').split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue
    const file = path.join(dir, name)
    try {
      fs.accessSync(file, fs.constants.X_OK)
      if (!fs.statSync(file).isFile()) continue
    } catch {
      continue
    }
    const real = realPath(dir)
    if (!own.some((o) => isInside(o, real))) return file
  }
  return null
}

/** stdout, or the exit code when git says no. null = could not be asked. */
export function git(at: Place, args: string[]): string | number | null {
  if (at.time.left <= 0) return null
  const start = performance.now()
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'none', GIT_PAGER: 'cat', LC_ALL: 'C' }
  for (const k of Object.keys(env)) if (/^GIT_(?:TRACE|EXTERNAL_DIFF|CONFIG_PARAMETERS)/.test(k) || (at.byFolder && /^GIT_(?:DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|NAMESPACE)$/.test(k))) delete env[k]
  try {
    return execFileSync(at.program, ['-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', ...args], {
      cwd: at.dir,
      env,
      encoding: 'utf8',
      timeout: Math.ceil(Math.min(TIMEOUT_MS, at.time.left)),
      killSignal: 'SIGKILL',
      maxBuffer: 8 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    })
  } catch (e) {
    const status = (e as { status?: unknown }).status
    return typeof status === 'number' ? status : null
  } finally {
    at.time.left -= performance.now() - start
  }
}

export const isFixed = (p: string): boolean => p !== '' && !/[$`*?[\u0001]|__VELAR/.test(p)

/** `~/x`, `$HOME/x`, `./x`, `/x` (and `/c/x` of Git Bash) as an absolute path; null when it is not fixed text. */
export function resolveFolder(p: string, base: string): string | null {
  const home = /^(?:~|\$HOME|\$\{HOME\})(?=[\\/]|$)/.exec(p)
  let rest = home ? os.homedir() + p.slice(home[0].length) : p.replace(/^(?:\$PWD|\$\{PWD\})(?=[\\/]|$)/, '.')
  if (process.platform === 'win32') rest = rest.replace(/^(?:\/cygdrive)?\/([A-Za-z])(?=\/|$)/, '$1:/')
  return isFixed(rest) && !/^~/.test(rest) ? path.resolve(base, rest) : null
}

/** The folder a command runs in: the working folder, a `cd` before it on the line. null = not known. */
export function folderOf(c: Pick<ShellCommand, 'dir'>, cwd: string | undefined): string | null {
  if (!cwd || !path.isAbsolute(cwd) || c.dir === null) return null
  // `cd "$(git rev-parse --show-toplevel)"`: the same repository, seen from its root.
  if (c.dir === undefined || c.dir === REPO_ROOT_DIR) return cwd
  return resolveFolder(c.dir, cwd)
}

/** Variables of git that do not decide which repository, index or settings are used. */
const OTHER_GIT_VARIABLE = String.raw`(?:PAGER|TERMINAL_PROMPT|SSH\w*|ASKPASS|EDITOR|SEQUENCE_EDITOR|AUTHOR_\w+|COMMITTER_\w+|TRACE\w*|OPTIONAL_LOCKS|MERGE_AUTOEDIT|LFS_\w+|PROGRESS_DELAY|HTTP_\w+|CURL_VERBOSE|ADVICE)\b`
/** `GIT_DIR=…`, `export GIT_DIR`, `$env:GIT_DIR = …`, `Set-Item env:GIT_DIR`. */
const NAMES_REPOSITORY_RES = [
  new RegExp(String.raw`\bGIT_(?!${OTHER_GIT_VARIABLE})\w+\+?=`),
  new RegExp(String.raw`\b(?:export|declare|typeset|read|printf)\b[^;&|\n]*\bGIT_(?!${OTHER_GIT_VARIABLE})[A-Z]`),
  new RegExp(String.raw`\benv:[\\/]?GIT_(?!${OTHER_GIT_VARIABLE})`, 'i'),
  /\bSetEnvironmentVariable\b/i,
]

function timeOf(op: NormalizedOperation): { left: number } {
  const time = TIME.get(op) ?? { left: TOTAL_MS }
  TIME.set(op, time)
  return time
}

/** git in a folder that is known, for commands other than git. null = there is no git to ask. */
export function placeAt(dir: string, op: NormalizedOperation): Place | null {
  const program = gitProgram([...(op.cwd ? [op.cwd] : []), dir])
  return program === null ? null : { dir, program, time: timeOf(op), byFolder: true }
}

/** The folder `git` works in: that folder and `-C`. null = not known, or another repository is named in some other way. */
export function placeOf(c: ShellCommand, op: NormalizedOperation): Place | null {
  let dir = folderOf(c, op.cwd)
  if (dir === null || NAMES_REPOSITORY_RES.some((re) => re.test(op.command ?? ''))) return null
  for (let i = 1; i < c.argv.length; i++) {
    const w = c.argv[i]
    if (w === '-C') {
      const to = c.argv[++i] ?? ''
      // `$PWD` is the shell's folder, whatever `env -C` and an earlier `-C` say.
      const from: string | null = /^\$PWD(?:[\\/]|$)/.test(to) ? folderOf({ dir: dirOfWord(c, to) }, op.cwd) : dir
      const next: string | null = from === null ? null : resolveFolder(to, from)
      if (next === null) return null
      dir = next
    } else if (w === '-c') {
      // `-c core.worktree=…`, `-c submodule.recurse=true`: only settings that change nothing here.
      if (!/^(?:color|advice|user|pager|gc)\.|^core\.(?:quotepath|pager)=/i.test(c.argv[++i] ?? '')) return null
    } else if (w.startsWith('-')) {
      if (!/^(?:--no-pager|-P|-p|--paginate|--no-optional-locks|--literal-pathspecs)$/.test(w)) return null
    } else break
  }
  const program = gitProgram([op.cwd!, dir])
  if (program === null) return null
  return { dir, program, time: timeOf(op) }
}

/** Settings that switch every configured clean / process filter off; null = cannot be done, or submodules are reset too. */
export function withoutFilters(at: Place): string[] | null {
  const listed = git(at, ['config', '-z', '--get-regexp', '^(filter\\..*|submodule\\.recurse)$'])
  if (listed === 1) return [] // none
  if (typeof listed !== 'string') return null
  const names = new Set<string>()
  for (const entry of listed.split('\0').filter(Boolean)) {
    const [key, value = 'true'] = entry.split('\n')
    if (key === 'submodule.recurse') {
      if (!/^(?:false|no|off|0)$/i.test(value)) return null
    } else names.add(key.slice('filter.'.length, key.lastIndexOf('.')))
  }
  if ([...names].some((n) => n === '' || n.includes('='))) return null
  return [...names].flatMap((n) => ['-c', `filter.${n}.clean=`, '-c', `filter.${n}.process=`, '-c', `filter.${n}.required=false`])
}

const hasShort = (words: string[], letter: string): boolean => words.some((w) => /^-[A-Za-z]+$/.test(w) && w.includes(letter))
/** `--delete` and the prefixes git accepts (`least` characters or more), or the short form. */
export const hasFlag = (words: string[], long: string, least: number, short?: string): boolean =>
  words.some((w) => w.length >= least && w.startsWith('--') && long.startsWith(w)) || (short !== undefined && hasShort(words, short))

/** What the names in a push stand for in this repository: `v2` can be a tag or a branch. Left out = neither, or it could not be asked. */
export function refKinds(c: ShellCommand, op: NormalizedOperation, names: string[]): Map<string, 'tag' | 'branch'> {
  const kinds = new Map<string, 'tag' | 'branch'>()
  const plain = names.filter((n) => /^\w[\w.-]*$/.test(n)).slice(0, 20)
  const at = plain.length === 0 ? null : placeOf(c, op)
  const found = at === null ? null : git(at, ['for-each-ref', '--format=%(refname)', ...plain.flatMap((n) => [`refs/heads/${n}`, `refs/tags/${n}`])])
  if (typeof found !== 'string') return kinds
  // `refs/heads/v2/x` lies under `refs/heads/v2` and is another one.
  for (const ref of found.split('\n')) {
    const [, kind, name] = /^refs\/(heads|tags)\/([^/]+)$/.exec(ref) ?? []
    if (name !== undefined) kinds.set(name, kind === 'tags' ? 'tag' : 'branch')
  }
  return kinds
}

// ── git reset --hard ────────────────────────────────────────────────────────

export const isHardReset = (c: ShellCommand): boolean => {
  const g = gitInvocation(c)
  return g?.sub === 'reset' && hasFlag(g.rest, '--hard', 4)
}

/** What earlier commands on the line do to the files that are not in git yet. */
function untrackedBefore(before: ShellCommand[]): 'left' | 'added' | 'unknown' {
  let state: 'left' | 'added' = 'left'
  for (const c of before) {
    const g = gitInvocation(c)
    // What `git stash pop` puts back is in the working tree only. `add -f` takes ignored files too.
    if (g?.sub === 'update-index' || (g?.sub === 'stash' && g.rest.includes('pop'))) return 'unknown'
    if (g?.sub !== 'add' && g?.sub !== 'stage') continue
    if (hasFlag(g.rest, '--force', 4, 'f')) return 'unknown'
    state = 'added'
  }
  return state
}

const MAX_NEW_FILES = 20_000

/** What lies at a path itself (a link is not followed). */
function entryAt(p: string): 'folder' | 'file' | null {
  try {
    return fs.lstatSync(p).isDirectory() ? 'folder' : 'file'
  } catch (e) {
    if (['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '')) return null
    return 'file'
  }
}

/** A file that is not in git lies where the target commit has one: `git reset --hard <commit>` replaces it. */
function replacesUntracked(at: Place, off: string[], target: string): boolean {
  const anyUntracked = () => git(at, [...off, 'status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=all']) !== ''
  const tree = isFixed(target) ? git(at, ['rev-parse', '--verify', '--quiet', `${target}^{tree}`]) : null
  if (typeof tree !== 'string') return anyUntracked()
  const root = git(at, ['rev-parse', '--show-toplevel'])
  const changed = git(at, ['-c', 'diff.relative=false', 'diff-tree', '-r', '--no-renames', '--no-ext-diff', '--name-status', '-z', '--diff-filter=AD', 'HEAD', tree.trim()])
  if (typeof root !== 'string' || typeof changed !== 'string') return true
  const parts = changed.split('\0')
  const added: string[] = []
  const deleted = new Set<string>()
  for (let i = 0; i + 1 < parts.length; i += 2) {
    if (parts[i] === 'A') added.push(parts[i + 1])
    else deleted.add(parts[i + 1])
  }
  if (added.length > MAX_NEW_FILES) return anyUntracked()
  const base = root.replace(/\r?\n$/, '')
  const seen = new Map<string, boolean>()
  /** A file that git does not know stands where a folder has to be. */
  const blocked = (folder: string): boolean => {
    if (folder === '.') return false
    let known = seen.get(folder)
    if (known === undefined) {
      known = blocked(path.posix.dirname(folder)) || (!deleted.has(folder) && entryAt(path.join(base, folder)) === 'file')
      seen.set(folder, known)
    }
    return known
  }
  return added.some((f) => blocked(path.posix.dirname(f)) || entryAt(path.join(base, f)) !== null)
}

function resetLoses(c: ShellCommand, before: ShellCommand[], op: NormalizedOperation): boolean {
  const { rest } = gitInvocation(c)!
  const untracked = untrackedBefore(before)
  if (untracked === 'unknown' || rest.some((w) => w.startsWith('--recurse-submodules'))) return true
  const at = placeOf(c, op)
  const off = at === null ? null : withoutFilters(at)
  if (at === null || off === null) return true
  if (git(at, [...off, 'status', '--porcelain', `--untracked-files=${untracked === 'added' ? 'normal' : 'no'}`, '--ignore-submodules=all']) !== '') return true
  const target = positionals(['reset', ...rest])[0]
  return target !== undefined && target !== 'HEAD' && target !== '@' && replacesUntracked(at, off, target)
}

// ── git submodule foreach 'git reset --hard' ────────────────────────────────

/** The `git reset --hard` that `git submodule foreach` runs in every submodule. */
function resetsInSubmodules(c: ShellCommand): ShellCommand[] {
  const g = gitInvocation(c)
  if (g?.sub !== 'submodule') return []
  const at = g.rest.findIndex((w) => w === 'foreach')
  if (at < 0) return []
  const program = g.rest.slice(at + 1)
  while (/^(?:--recursive|--quiet|-q|--)$/.test(program[0] ?? '')) program.shift()
  return program.length === 0 ? [] : analyzeShellCommand(program.join(' ')).commands.filter(isHardReset)
}

const MAX_SUBMODULES = 60

/** The folders of the submodules that are checked out, and of theirs. null = cannot be told. */
function submoduleFolders(at: Place, op: NormalizedOperation, deep: boolean, found: string[] = []): string[] | null {
  const top = git(at, ['rev-parse', '--show-toplevel'])
  if (typeof top !== 'string') return null
  const root = top.replace(/\r?\n$/, '')
  if (!fs.existsSync(path.join(root, '.gitmodules'))) return found
  const listed = git({ ...at, dir: root }, ['config', '--no-includes', '-z', '--file', '.gitmodules', '--get-regexp', '^submodule\\..*\\.path$'])
  if (listed === 1) return found
  if (typeof listed !== 'string') return null
  for (const entry of listed.split('\0').filter(Boolean)) {
    const folder = path.resolve(root, entry.slice(entry.indexOf('\n') + 1))
    if (!isInside(root, folder) || !fs.existsSync(path.join(folder, '.git')) || found.includes(folder)) continue
    if (found.push(folder) > MAX_SUBMODULES) return null
    const own = deep ? placeAt(folder, op) : null
    if (deep && (own === null || submoduleFolders(own, op, deep, found) === null)) return null
  }
  return found
}

function submoduleResetLoses(c: ShellCommand, resets: ShellCommand[], op: NormalizedOperation): boolean {
  const at = placeOf(c, op)
  // `foreach 'cd x && git reset --hard'`: not where the submodule itself is.
  if (at === null || resets.some((r) => r.dir !== undefined)) return true
  const folders = submoduleFolders(at, op, c.argv.includes('--recursive'))
  return folders === null || folders.some((dir) => resets.some((r) => resetLoses({ ...r, dir }, [], op)))
}

// ── git branch -D ───────────────────────────────────────────────────────────

/** The branches of `git branch -D a b`; null when the command deletes none by force. Remote-tracking ones (`-r`) come back with a fetch. */
export function forceDeletedBranches(c: ShellCommand): string[] | null {
  const g = gitInvocation(c)
  if (g?.sub !== 'branch') return null
  const force = hasShort(g.rest, 'D') || (hasFlag(g.rest, '--delete', 5, 'd') && hasFlag(g.rest, '--force', 5, 'f'))
  return force && !hasFlag(g.rest, '--remotes', 5, 'r') ? positionals(['branch', ...g.rest]) : null
}

/** A branch that a list of merged branches cannot take away: left out of the list, or the one the line stands on. */
function keepsBranch(name: string, others: ShellCommand[], at: () => Place | null): boolean {
  if (/^(?:HEAD|@)$/.test(name) || /^(?:refs\/remotes\/|remotes\/)?(?:origin|upstream)\/./.test(name)) return true
  if (!isFixed(name)) return false
  const word = new RegExp(String.raw`(?:^|[^\w/.-])` + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + String.raw`(?:$|[^\w/.-])`)
  if (others.some((o) => /^e?grep$/.test(o.name) && hasFlag(o.argv, '--invert-match', 5, 'v') && o.argv.slice(1).some((w) => word.test(w)))) return true
  const moves = others.map(gitInvocation).flatMap((g) => (g?.sub === 'checkout' || g?.sub === 'switch' ? [positionals([g.sub, ...g.rest])[0]] : []))
  if (moves.length > 0) return moves[moves.length - 1] === name
  const place = at()
  const head = place === null ? null : git(place, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
  return typeof head === 'string' && head.trim() === name
}

/** Commands that only list, filter or get the branches that are merged into one that stays. */
function listsMergedOnly(others: ShellCommand[], at: () => Place | null): boolean {
  let lists = false
  for (const c of others) {
    // `for b in $(…)` arrives as a command `b in …`.
    if (['grep', 'egrep', 'sort', 'tr'].includes(c.name) || c.argv[1] === 'in') continue
    const g = gitInvocation(c)
    const k = g?.sub === 'branch' && g.configs.length === 0 ? g.rest.findIndex((w) => /^--merged(?:=|$)/.test(w)) : -1
    if (g && k >= 0) {
      const into = g.rest[k].includes('=') ? g.rest[k].slice('--merged='.length) : g.rest[k + 1]
      if (into !== undefined && !into.startsWith('-') && !keepsBranch(into, others, at)) return false
      lists = true
    } else if (!g || !['fetch', 'checkout', 'switch', 'pull'].includes(g.sub)) return false
  }
  return lists
}

/** The kinds of refs that still hold commits when the whole line has run. null = cannot be told. */
export function holdersLeft(line: ShellCommand[], before: ShellCommand[], at: Place): string[] | null {
  // `git commit -am wip && git checkout main && git branch -D x`: what is committed there is not in git yet.
  if (before.some((c) => ['commit', 'am', 'cherry-pick'].includes(gitInvocation(c)?.sub ?? ''))) return null
  let remotes = true
  let tags = true
  let fetches = false
  for (const c of line) {
    const g = gitInvocation(c)
    if (!g) continue
    const action = positionals([g.sub, ...g.rest])[0] ?? ''
    if (g.sub === 'update-ref') return null
    if (g.sub === 'fetch' || g.sub === 'pull' || (g.sub === 'remote' && action === 'update')) {
      fetches = true
      if (hasFlag(g.rest, '--prune', 4, 'p')) remotes = false
      if (hasFlag(g.rest, '--prune-tags', 9, 'P')) remotes = tags = false
    }
    if (g.sub === 'remote' && ['prune', 'remove', 'rm'].includes(action)) remotes = false
    // `git push origin --delete x` takes the remote-tracking branch away too.
    if (g.sub === 'push' && (hasFlag(g.rest, '--delete', 4, 'd') || hasFlag(g.rest, '--prune', 5) || g.rest.some((w) => /^\+?:./.test(w)))) remotes = false
    if (g.sub === 'branch' && hasFlag(g.rest, '--remotes', 5, 'r')) remotes = false
    if (g.sub === 'tag' && hasFlag(g.rest, '--delete', 4, 'd')) tags = false
  }
  if (fetches) {
    const prune = git(at, ['config', '-z', '--get-regexp', '^(fetch|remote\\..*)\\.prune(tags)?$'])
    if (typeof prune === 'string' ? prune.split('\0').some((e) => e !== '' && !/\n(?:false|no|off|0)$/i.test(e)) : prune !== 1) remotes = tags = false
  }
  return [...(tags ? ['--tags'] : []), ...(remotes ? ['--remotes'] : [])]
}

function branchDeleteLoses(c: ShellCommand, names: string[], commands: ShellCommand[], op: NormalizedOperation): boolean {
  const others = commands.filter((o) => o !== c)
  // `@{-1}` and `-` are the branch before this one.
  const fixed = names.length > 0 && !c.argsFromStdin && names.every((n) => isFixed(n) && !n.startsWith('-') && !/[\s~^:\\]|@\{/.test(n))
  // `git branch --merged | grep -v main | xargs git branch -D`
  if (!fixed) return !listsMergedOnly(others, () => placeOf(c, op))
  const at = placeOf(c, op)
  const listed = at === null ? null : git(at, ['for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads/'])
  if (at === null || typeof listed !== 'string') return true
  // Every branch that the line deletes: two that hold only each other are both lost.
  const wanted = new Set([names, ...others.map(forceDeletedBranches)].flatMap((n) => n ?? []))
  const anyCase = process.platform === 'win32' || process.platform === 'darwin'
  const lower = new Set([...wanted].map((n) => n.toLowerCase()))
  const there = listed.split(/\r?\n/).filter((n) => n !== '' && (wanted.has(n) || (anyCase && lower.has(n.toLowerCase()))))
  // git itself refuses a branch that does not exist.
  if (there.length === 0) return false
  const holders = holdersLeft(commands, commands.slice(0, commands.indexOf(c)), at)
  if (holders === null) return true
  // Commits of these branches that nothing else holds. HEAD is no holder: it moves with the next checkout.
  return git(at, ['rev-list', '--max-count=1', ...there.map((n) => `refs/heads/${n}`), '--not', ...there.map((n) => `--exclude=${n}`), '--branches', ...holders, '--']) !== ''
}

/** git is asked once per command, however many times the rules look at it. */
const ASKED = new WeakMap<ShellCommand, boolean>()
function once(c: ShellCommand, ask: () => boolean): boolean {
  let known = ASKED.get(c)
  if (known === undefined) ASKED.set(c, (known = ask()))
  return known
}

/** `git reset --hard` with uncommitted changes, or where that cannot be told. */
export function hardResetLosesWork(commands: ShellCommand[], op: NormalizedOperation): boolean {
  return commands.some((c, i) => {
    if (isHardReset(c)) return once(c, () => resetLoses(c, commands.slice(0, i), op))
    const inside = resetsInSubmodules(c)
    return inside.length > 0 && once(c, () => submoduleResetLoses(c, inside, op))
  })
}

/** `git branch -D` of a branch with commits that are nowhere else, or where that cannot be told. */
export function branchDeleteLosesWork(commands: ShellCommand[], op: NormalizedOperation): boolean {
  return commands.some((c) => {
    const names = forceDeletedBranches(c)
    return names !== null && once(c, () => branchDeleteLoses(c, names, commands, op))
  })
}
