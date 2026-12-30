import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { NormalizedOperation } from '@usevelar/shared'
import { findRepoRoot } from './bulk-env'
import { gitInvocation, positionals } from './coverage-rules'
import { textGiven, toolArgv } from './data-loss'
import { folderOf, forceDeletedBranches, git, hasFlag, holdersLeft, isFixed, isInside, placeAt, placeOf, realPath, resolveFolder, withoutFilters, type Place } from './git-state'
import { foundAndDeleted } from './rebuildable'
import { dirOfWord, REPO_ROOT_DIR, type LineStep, type ShellCommand } from './shell-analysis'

/**
 * Deletions that take away work which git has nowhere else (2026-12-29):
 *
 *   rm -rf .git               commits that were never pushed, uncommitted changes
 *   rm -rf src                changes to files that git tracks
 *   git stash drop / clear    what the stash holds
 *   git update-ref -d, git reflog expire + git gc --prune=now
 *                             commits that nothing holds afterwards
 *
 * As in git-state.ts, Velar looks whether there is anything to lose. What it
 * cannot tell counts as lost where the command names the repository itself
 * (`.git`, a stash, a ref), and not where it names an ordinary folder:
 * `rm -rf src` in a folder that Velar cannot see runs, as it always has.
 *
 * Not looked at: new files that git was never told about (nobody but the
 * author knows whether they matter), folders that a build or an install makes
 * again, folders outside any repository, and `git checkout -- .` /
 * `git restore .`, which are used every day to undo one's own edits.
 */

// ── what a line deletes ─────────────────────────────────────────────────────

interface Removal {
  word: string
  command: ShellCommand
  recursive: boolean
  /** `mv`: the files are still there, under another name. */
  moved: boolean
  /** `find src -name '*.map' -delete`: only these. Absent = all that is in it. */
  names?: string[]
}

const REMOVERS = new Set(['rimraf', 'del-cli', 'del'])
const MV_VALUED = new Set(['-t', '--target-directory', '-S', '--suffix'])

/** The fixed words that a command deletes or moves away. Words that are not fixed text are judged by dynamic-target.ts. */
function removalsOf(c: ShellCommand): Removal[] {
  const isFixedWord = (k: number) => (c.origins?.[k] ?? 'fixed') === 'fixed'
  if (c.name === 'mv') {
    const words = positionals(c.argv, MV_VALUED)
    const intoFolder = c.argv.some((w) => /^(?:-t.*|--target-directory(?:=.*)?)$/.test(w))
    return (intoFolder ? words : words.slice(0, -1)).filter((w) => isFixedWord(c.argv.indexOf(w))).map((word) => ({ word, command: c, recursive: true, moved: true }))
  }
  if (c.name === 'find') {
    const found = foundAndDeleted(c)
    return found?.starts.map((word) => ({ word, command: c, recursive: true, moved: false, names: found.names })) ?? []
  }
  // `npx rimraf .git`
  if (c.name !== 'rm' && !c.argv.some((w) => w.includes('rimraf') || w.includes('del'))) return []
  const argv = c.name === 'rm' ? c.argv : toolArgv(c)
  if (c.name !== 'rm' && !REMOVERS.has(argv[0])) return []
  const recursive = c.name !== 'rm' || c.argv.slice(1).some((w) => w === '--recursive' || /^-[A-Za-z]*[rR]/.test(w))
  const start = c.argv.length - argv.length
  const out: Removal[] = []
  let options = true
  for (let k = 1; k < argv.length; k++) {
    if (options && argv[k] === '--') options = false
    else if (!(options && argv[k].startsWith('-')) && isFixedWord(start + k)) out.push({ word: argv[k], command: c, recursive, moved: false })
  }
  return out
}

/** The folder a word is seen from. */
function baseOf(r: Removal, op: NormalizedOperation): string | null {
  const dir = dirOfWord(r.command, r.word)
  if (!dir?.startsWith(REPO_ROOT_DIR)) return folderOf({ dir }, op.cwd)
  // `cd "$(git rev-parse --show-toplevel)/packages"`
  const root = op.cwd && path.isAbsolute(op.cwd) ? findRepoRoot(op.cwd) : null
  return root === null ? null : resolveFolder('./' + dir.slice(REPO_ROOT_DIR.length), root)
}

function kindOf(p: string): 'folder' | 'other' | 'none' | 'unknown' {
  try {
    return fs.lstatSync(p).isDirectory() ? 'folder' : 'other'
  } catch (e) {
    return ['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '') ? 'none' : 'unknown'
  }
}

const canSee = (cwd: string | undefined): boolean => !!cwd && path.isAbsolute(cwd) && kindOf(cwd) !== 'none'

// ── commits that were never pushed ──────────────────────────────────────────

/**
 * A commit or a stash that no remote holds. Tags are left out: a fresh clone
 * can have some that lie on no branch, and git does not know where a tag came
 * from.
 */
const hasUnpushed = (at: Place): boolean => git(at, ['rev-list', '--max-count=1', '--exclude=refs/tags/*', '--all', '--not', '--remotes']) !== ''

/**
 * Neither the settings of this repository nor those of this person name a
 * filter, or another file that could: git need not be asked for them, which
 * saves one of two processes. What is left are the settings of the whole
 * computer (Git LFS on Windows), which every `git status` uses.
 */
function namesNoFilter(root: string): boolean {
  if (Object.keys(process.env).some((k) => /^GIT_CONFIG(?!_NOSYSTEM$)/.test(k)) || kindOf(path.join(root, '.git')) !== 'folder') return false
  const homes = [process.env.HOME, os.homedir()].filter((h) => h !== undefined)
  const own = homes.flatMap((h) => [path.join(h, '.gitconfig'), path.join(h, '.config', 'git', 'config')])
  const files = [path.join(root, '.git', 'config'), path.join(root, '.git', 'config.worktree'), ...own, ...(process.env.XDG_CONFIG_HOME ? [path.join(process.env.XDG_CONFIG_HOME, 'git', 'config')] : [])]
  return files.every((file) => {
    try {
      return !/filter|include/i.test(fs.readFileSync(file, 'utf8'))
    } catch (e) {
      return ['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '')
    }
  })
}

/** Tracked files that differ from the last commit. `only`: the lines of `git status` that count. */
function hasChanges(at: Place, only: RegExp, paths: string[] = []): boolean {
  const off = namesNoFilter(at.dir) ? [] : withoutFilters(at)
  const listed = off === null ? null : git(at, [...off, 'status', '--porcelain', '-z', '--no-renames', '--untracked-files=no', '--ignore-submodules=all', '--', ...paths])
  return typeof listed !== 'string' || listed.split('\0').some((line) => line !== '' && only.test(line))
}

const ANY = /^/
/** Changes in a folder with an index of its own: all but a file that is simply gone. */
const NOT_ONLY_GONE = /^(?! D|D |DD)/
/** The file differs from what `git add` last saw, or is in a merge conflict. What was added can be fetched back from the index. */
const NOT_IN_INDEX = /^(?:.[MTAU]|U.)/

/** `.git`, `.git/`, `.git/*`, and the parts of it that hold commits. Not `.git/index.lock`, `.git/hooks`, `.git/refs/remotes`. */
const GIT_FOLDER_RE = /^((?:.*[\\/])?\.git)(?:[\\/]+(\.?\*|objects|refs|packed-refs)((?:[\\/].*)?))?[\\/]*$/i

/** `git clone <url> app && rm -rf app/.git`: the folder comes into being on this line. */
function clonedOnLine(folder: string, before: ShellCommand[], op: NormalizedOperation): boolean {
  return before.some((c) => {
    const g = gitInvocation(c)
    if (g?.sub !== 'clone') return false
    const [from, to] = positionals(['clone', ...g.rest], new Set(['-b', '--branch', '-o', '--origin', '-c', '--config', '--depth', '--reference', '-j', '--jobs', '--filter', '--template', '-u', '--upload-pack', '--shallow-since', '--shallow-exclude']))
    const base = folderOf(c, op.cwd)
    const made = base === null || from === undefined ? null : resolveFolder(to ?? from.replace(/[\\/]+$/, '').replace(/^.*[\\/:]/, '').replace(/\.git$/, ''), base)
    return made !== null && isInside(made, folder)
  })
}

function gitFolderLoses(r: Removal, before: ShellCommand[], op: NormalizedOperation): boolean {
  const m = GIT_FOLDER_RE.exec(r.word)
  if (!m || (!r.recursive && m[2] !== 'packed-refs' && m[2] !== 'refs') || /^[\\/]+remotes(?:[\\/]|$)/.test(m[3] ?? '')) return false
  const base = baseOf(r, op)
  const folder = base === null ? null : resolveFolder(m[1], base)
  // Where it is cannot be told. A move leaves the files there, so only a deletion counts.
  if (folder === null) return !r.moved
  const parent = path.dirname(folder)
  const kind = kindOf(folder)
  // Nothing there, now or when the line runs.
  if (kind === 'none') return !canSee(op.cwd) && !clonedOnLine(parent, before, op)
  // A file or a link (a worktree, a submodule): the repository itself lies elsewhere. Without HEAD it is no repository.
  if (kind === 'other' || (kind === 'folder' && !fs.existsSync(path.join(folder, 'HEAD')))) return false
  const at = placeAt(parent, op)
  if (at === null) return true
  const whole = m[2] === undefined || m[2].endsWith('*')
  return (whole && hasChanges(at, ANY)) || hasUnpushed(at)
}

// ── changes to files that git tracks ────────────────────────────────────────

/** Folders that a build, an install or a test run makes again. They run as before, whatever is in them. */
const MADE_AGAIN_RE =
  /(?:^|\/)(?:node_modules|bower_components|dist|build|out|target|obj|coverage|htmlcov|tmp|temp|storybook-static|playwright-report|test-results|__pycache__|venv|DerivedData|\.(?:next|nuxt|output|turbo|cache|parcel-cache|svelte-kit|astro|vercel|netlify|wrangler|vite|angular|expo|gradle|venv|tox|nox|pytest_cache|mypy_cache|ruff_cache|nyc_output|terraform|eggs|tmp))(?:\/|$)/

/** `git stash`, `git add -A`, `git commit -a` earlier on the line: git holds the changes by then. */
function savedBefore(before: ShellCommand[]): boolean {
  return before.some((c) => {
    const g = gitInvocation(c)
    if (!g) return false
    const words = positionals([g.sub, ...g.rest], new Set(['-m', '--message']))
    if (g.sub === 'stash') return words.length === 0 || ((words[0] === 'push' || words[0] === 'save') && !g.rest.includes('--') && (words[0] === 'save' || words.length === 1))
    if (g.sub === 'add' || g.sub === 'stage') return hasFlag(g.rest, '--all', 4, 'A') || hasFlag(g.rest, '--update', 4, 'u') || words.includes('.')
    return g.sub === 'commit' && hasFlag(g.rest, '--all', 4, 'a')
  })
}

/** `src` → that folder; `src/*` → what is in it. */
const pathspecs = (rel: string): string[] => (/[*?[]/.test(rel) ? [`:(glob)${rel}`, `:(glob)${rel}/**`] : [`:(literal)${rel}`])

/** `rm -rf src`: the folders of this line inside the project, with the repository that each belongs to. */
function foldersLose(removals: Removal[], op: NormalizedOperation, what: 'changes' | 'commits', saved: (c: ShellCommand) => boolean): boolean {
  if (!canSee(op.cwd)) return false
  const project = realPath(findRepoRoot(op.cwd!) ?? op.cwd!)
  const asked = new Map<string, string[]>()
  for (const r of removals) {
    if (!r.recursive || r.moved || GIT_FOLDER_RE.test(r.word)) continue
    const base = baseOf(r, op)
    const [, head, glob = ''] = /^((?:[^*?[]*[\\/])?(?:[^*?[\\/]*$)?)(.*)$/s.exec(r.word)!
    const at = base === null ? null : resolveFolder(head === '' ? '.' : head, base)
    if (at === null) continue
    const folder = glob === '' ? path.join(realPath(path.dirname(at)), path.basename(at)) : realPath(at)
    if (kindOf(folder) === 'none' || !isInside(project, folder)) continue
    if (glob === '' && !r.names?.length && kindOf(folder) === 'folder' && fs.existsSync(path.join(folder, '.git'))) {
      // A repository or a worktree of its own.
      if (folder === project || MADE_AGAIN_RE.test(path.relative(project, folder).replaceAll('\\', '/'))) continue
      const own = placeAt(folder, op)
      if (own === null) continue
      if (what === 'changes' ? hasChanges(own, NOT_ONLY_GONE) : kindOf(path.join(folder, '.git')) === 'folder' && fs.existsSync(path.join(folder, '.git', 'HEAD')) && hasUnpushed(own)) return true
      continue
    }
    if (what === 'commits' || saved(r.command)) continue
    const root = findRepoRoot(folder)
    if (root === null) continue
    const rel = path.relative(root, folder).replaceAll('\\', '/') + (glob === '' ? '' : `/${glob.replaceAll('\\', '/')}`)
    if (r.names?.length) {
      const under = rel === '' ? '' : rel.replace(/^\/|\/$/g, '') + '/'
      if (!MADE_AGAIN_RE.test(rel)) asked.set(root, [...(asked.get(root) ?? []), ...r.names.flatMap((n) => [`:(glob)${under}**/${n}`, `:(glob)${under}**/${n}/**`])])
      continue
    }
    if (rel !== '' && !MADE_AGAIN_RE.test(rel)) asked.set(root, [...(asked.get(root) ?? []), ...pathspecs(rel.replace(/^\//, ''))])
  }
  return [...asked].some(([root, paths]) => {
    const at = placeAt(root, op)
    return at !== null && hasChanges(at, NOT_IN_INDEX, paths)
  })
}

// ── stashes ─────────────────────────────────────────────────────────────────

const MAX_STASHES = 10
const MAX_FILES = 500

/** Every file of a stash is, as the stash has it, in the working tree or in the last commit. */
function stashIsKept(at: Place, [stash, base, , untracked]: string[]): boolean {
  const changed = git(at, ['diff-tree', '-r', '-z', '--no-renames', base, stash])
  const added = untracked === undefined ? '' : git(at, ['ls-tree', '-r', '-z', untracked])
  const root = findRepoRoot(at.dir)
  if (typeof changed !== 'string' || typeof added !== 'string' || root === null) return false
  const files = new Map<string, string>()
  const parts = changed.split('\0')
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [, mode, , hash, state] = parts[i].split(' ')
    if (state === 'D') continue
    if (!mode.startsWith('100')) return false
    files.set(parts[i + 1], hash)
  }
  for (const line of added.split('\0').filter(Boolean)) {
    const [about, name] = line.split('\t')
    if (!about.startsWith('100')) return false
    files.set(name, about.split(' ')[2])
  }
  if (files.size === 0) return true
  if (files.size > MAX_FILES) return false
  const names = [...files.keys()]
  const top = { ...at, dir: root }
  const now = names.every((n) => kindOf(path.join(root, n)) === 'other') ? git(top, ['hash-object', '--no-filters', '--', ...names]) : null
  if (typeof now === 'string') {
    const hashes = now.trim().split(/\r?\n/)
    if (names.every((n, i) => hashes[i] === files.get(n))) return true
  }
  const last = git(top, ['--literal-pathspecs', 'ls-tree', '-r', '-z', 'HEAD', '--', ...names])
  if (typeof last !== 'string') return false
  const committed = new Map(last.split('\0').filter(Boolean).map((line) => [line.slice(line.indexOf('\t') + 1), line.split(/[ \t]/)[2]]))
  return names.every((n) => committed.get(n) === files.get(n))
}

/** `which`: the number of the stash, or all of them. */
function stashesLost(at: Place, which: number | 'all'): boolean {
  const listed = git(at, ['rev-list', '-g', '--parents', 'refs/stash', '--'])
  // No stash (or no repository): git itself refuses.
  if (typeof listed === 'number') return false
  if (listed === null) return true
  const all = listed.split(/\r?\n/).filter(Boolean).map((line) => line.split(' '))
  const gone = which === 'all' ? all : all.slice(which, which + 1)
  return gone.length > MAX_STASHES || !gone.every((s) => stashIsKept(at, s))
}

/** With the same options in front of both. */
const APPLIED_FIRST_RE = /\bgit((?:\s+(?:-C|--git-dir|--work-tree)(?:=|\s+)[^\s;&|]+)*)\s+stash\s+apply\b[^;&|\n]*&&\s*git\1\s+stash\s+drop\b/

/** `git --git-dir=sub/.git stash drop`: the stashes of the repository in `sub`. The path counts from where every `-C` leads. */
function byFolder(c: ShellCommand): ShellCommand {
  const at = c.argv.indexOf('stash')
  const before: string[] = []
  let folder: string | undefined
  for (let k = 1; k < at; k++) {
    const m = /^--(git-dir|work-tree)(?:=(.*))?$/.exec(c.argv[k])
    if (m) {
      const value = m[2] ?? c.argv[++k]
      if (m[1] === 'git-dir') folder = value
    } else before.push(...(/^-[Cc]$/.test(c.argv[k]) ? [c.argv[k], c.argv[++k]] : [c.argv[k]]))
  }
  const inside = /^(?:(.*)[\\/])?\.git[\\/]*$/.exec(folder ?? '')
  return inside ? { ...c, argv: ['git', ...before, '-C', inside[1] === undefined ? '.' : inside[1] || '/', ...c.argv.slice(at)] } : c
}

function stashDropLoses(c: ShellCommand, before: ShellCommand[], op: NormalizedOperation): boolean {
  const g = gitInvocation(c)
  if (g?.sub !== 'stash') return false
  const [action, name] = positionals(['stash', ...g.rest])
  if (action !== 'drop' && action !== 'clear') return false
  // `git stash apply && git stash drop` is `git stash pop`.
  if (action === 'drop' && APPLIED_FIRST_RE.test(op.command ?? '')) return false
  // `git stash && git stash drop`: what the line itself has just put there.
  if (before.some((o) => { const s = gitInvocation(o); return s?.sub === 'stash' && [undefined, 'push', 'save'].includes(positionals(['stash', ...s.rest])[0]) })) return true
  const number = action === 'clear' ? 'all' : name === undefined ? 0 : /^(?:(?:refs\/)?stash@\{)?(\d{1,6})\}?$/.exec(name)?.[1]
  const at = placeOf(byFolder(c), op)
  return at === null || number === undefined || c.argsFromStdin === true || stashesLost(at, number === 'all' ? 'all' : Number(number))
}

// ── git worktree remove --force ─────────────────────────────────────────────

const forcedRemoval = (c: ShellCommand): string[] | null => {
  const g = gitInvocation(c)
  return g?.sub === 'worktree' && g.rest[0] === 'remove' && hasFlag(g.rest, '--force', 3, 'f') ? positionals(['worktree', ...g.rest.slice(1)]) : null
}

/** Without `--force`, git itself refuses to remove a worktree with changes or new files. With it, both are gone, and so are commits that only its HEAD held. */
function worktreeLoses(c: ShellCommand, before: ShellCommand[], op: NormalizedOperation): boolean {
  const words = forcedRemoval(c)
  if (words === null) return false
  const word = words[0]
  // Without a name git refuses. With xargs, the names come from somewhere else.
  if (word === undefined) return c.argsFromStdin === true
  // `git worktree add "$T" … && … && git worktree remove --force "$T"`: made for this line.
  if (before.some((o) => { const g = gitInvocation(o); return g?.sub === 'worktree' && g.rest[0] === 'add' && g.rest.includes(word) })) return false
  const at = placeOf(c, op)
  if (at === null || c.argsFromStdin === true || !isFixed(word)) return true
  const base = resolveFolder(word, at.dir)
  const holdsGit = (dir: string | null): dir is string => dir !== null && kindOf(path.join(dir, '.git')) === 'other'
  let folder = base
  if (!holdsGit(folder)) {
    // git also takes the end of the path of a worktree.
    const listed = git(at, ['worktree', 'list', '--porcelain'])
    if (typeof listed !== 'string') return listed === null
    const end = '/' + word.replaceAll('\\', '/').replace(/^(?:\.\/)+|\/+$/g, '')
    folder = [...listed.matchAll(/^worktree (.+)$/gm)].map((m) => m[1]).filter((p) => p.replaceAll('\\', '/').endsWith(end))[0] ?? null
    // No worktree of that name, or its folder is gone: nothing left to lose.
    if (!holdsGit(folder)) return false
  }
  const own = placeAt(folder, op)
  const off = own === null ? null : withoutFilters(own)
  if (own === null || off === null) return true
  const saved = savedBefore(before.filter((o) => { const p = placeOf(o, op); return p !== null && isInside(realPath(folder as string), realPath(p.dir)) }))
  if (!saved && git(own, [...off, 'status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=none']) !== '') return true
  return git(own, ['symbolic-ref', '--quiet', 'HEAD']) === 1 && git(own, ['rev-list', '--max-count=1', 'HEAD', '--not', '--branches', '--tags', '--remotes']) !== ''
}

// ── refs and the objects behind them ────────────────────────────────────────

/** What `git update-ref -d` (or `--stdin`) deletes. null = cannot be told. */
function deletedRefs(step: LineStep): string[] | null {
  const c = step.command
  const g = gitInvocation(c)
  if (g?.sub !== 'update-ref') return []
  if (g.rest.includes('--stdin')) {
    const text = textGiven(step)
    if (text === '') return step.stages.some((s) => s !== c && s.argv.some((w) => /\bdelete\b/.test(w))) ? null : []
    const refs = [...text.matchAll(/(?:^|\n|\0)\s*(?:option no-deref\s+)?delete[ \t]+([^\s\0]+)/g)].map((m) => m[1])
    return refs.every((r) => isFixed(r) && !/[%\\]/.test(r)) ? refs : null
  }
  const [ref, value] = positionals(['update-ref', ...g.rest], new Set(['-m']))
  if (g.rest.some((w) => /^-[a-z]*d/.test(w))) return c.argsFromStdin || ref === undefined || !isFixed(ref) ? null : [ref]
  // `git update-ref refs/heads/x 0000…`
  return ref !== undefined && /^(?:0{40}|0{64})$/.test(value ?? '') ? [ref] : []
}

function refDeleteLoses(refs: string[] | null, step: LineStep, steps: LineStep[], op: NormalizedOperation): boolean {
  const commands = steps.map((s) => s.command)
  const at = placeOf(step.command, op)
  if (refs === null || at === null) return true
  const head = refs.includes('HEAD') ? git(at, ['symbolic-ref', '--quiet', 'HEAD']) : ''
  if (head === null) return true
  // Remote-tracking branches come back with a fetch.
  const named = refs.map((r) => (r === 'HEAD' && typeof head === 'string' ? head.trim() : r)).filter((r) => r.startsWith('refs/') && !r.startsWith('refs/remotes/'))
  if (named.includes('refs/stash') && stashesLost(at, 'all')) return true
  const wanted = named.filter((r) => r !== 'refs/stash')
  const listed = wanted.length === 0 ? '' : git(at, ['for-each-ref', '--format=%(refname)', '--', ...wanted])
  if (typeof listed !== 'string') return true
  const there = listed.split(/\r?\n/).filter((r) => wanted.includes(r))
  if (there.length === 0) return false
  const others = steps.filter((s) => gitInvocation(s.command)?.sub !== 'update-ref').map((s) => s.command)
  const holders = holdersLeft(others, others.filter((c) => commands.indexOf(c) < commands.indexOf(step.command)), at)
  if (holders === null) return true
  // Everything that this line deletes is no holder: two branches that hold only each other are both lost.
  const gone = [...steps.flatMap((s) => deletedRefs(s) ?? []), ...others.flatMap((c) => forceDeletedBranches(c) ?? []).map((b) => `refs/heads/${b}`), ...there]
  const without = (kind: string) => gone.filter((r) => r.startsWith(kind)).map((r) => `--exclude=${r.slice(kind.length)}`)
  return git(at, ['rev-list', '--max-count=1', ...there, '--not', ...without('refs/heads/'), '--branches', ...holders.flatMap((h) => (h === '--tags' ? [...without('refs/tags/'), h] : [h])), '--']) !== ''
}

/** A time that leaves nothing: `now`, `all`, `1.minute.ago`. */
const AT_ONCE_RE = /^(?:now|all|0|\d+[. ](?:second|minute|hour)s?(?:[. ]ago)?)$/i
const setTo = (g: { configs: string[] }, key: RegExp) => g.configs.some((kv) => key.test(kv.split('=')[0]) && AT_ONCE_RE.test(kv.slice(kv.indexOf('=') + 1)))

/** `git reflog expire --expire=now --all`, `git -c gc.reflogExpire=now gc`. */
function forgetsReflog(c: ShellCommand): boolean {
  const g = gitInvocation(c)
  if (g?.sub === 'gc') return setTo(g, /^gc\.(?:.*\.)?reflogexpire(?:unreachable)?$/i)
  return g?.sub === 'reflog' && g.rest[0] === 'expire' && !g.rest.some((w) => w === '-n' || w === '--dry-run') && g.rest.some((w) => AT_ONCE_RE.test(/^--expire(?:-unreachable)?=(.*)$/.exec(w)?.[1] ?? ''))
}

/** `git gc --prune=now`, `git prune`. */
function prunesNow(c: ShellCommand): boolean {
  const g = gitInvocation(c)
  if (g?.sub === 'gc') return g.rest.some((w) => w.startsWith('--prune=') && AT_ONCE_RE.test(w.slice('--prune='.length))) || (setTo(g, /^gc\.pruneexpire$/i) && !g.rest.some((w) => /^--(?:no-)?prune/.test(w)))
  if (g?.sub !== 'prune' || g.rest.some((w) => w === '-n' || w === '--dry-run')) return false
  const expire = g.rest.flatMap((w, i) => (w === '--expire' ? [g.rest[i + 1] ?? ''] : w.startsWith('--expire=') ? [w.slice('--expire='.length)] : []))[0]
  return expire === undefined || AT_ONCE_RE.test(expire)
}

/**
 * `git reflog expire --expire=now --all && git gc --prune=now`: commits that
 * only the reflog still knew (an earlier version of a branch, older stashes).
 * In two calls, the second one is judged by what the first has left: a reflog
 * that is empty, and commits that nothing holds.
 */
function pruneLoses(c: ShellCommand, before: ShellCommand[], op: NormalizedOperation): boolean {
  const at = placeOf(c, op)
  if (forgetsReflog(c) || before.some(forgetsReflog)) return at === null || git(at, ['rev-list', '--max-count=1', '--reflog', '--not', '--all']) !== ''
  if (at === null) return false
  const log = git(at, ['rev-parse', '--git-path', 'logs/HEAD'])
  if (typeof log !== 'string') return false
  try {
    if (fs.statSync(path.resolve(at.dir, log.replace(/\r?\n$/, ''))).size > 0) return false
  } catch {
    return false
  }
  const lost = git(at, ['fsck', '--unreachable', '--no-reflogs', '--connectivity-only', '--no-progress', '--no-dangling'])
  return typeof lost !== 'string' || /^unreachable commit /m.test(lost)
}

// ── for rules.ts ────────────────────────────────────────────────────────────

/** git is asked once per line, however many times the rules look at it. */
const ASKED = new WeakMap<object, Map<string, boolean>>()
function once(line: object, about: string, ask: () => boolean): boolean {
  const known = ASKED.get(line) ?? new Map<string, boolean>()
  ASKED.set(line, known)
  let answer = known.get(about)
  if (answer === undefined) known.set(about, (answer = ask()))
  return answer
}

/** `rm -rf src` with changes that git does not have; `git stash drop` of a stash that is nowhere else. `commands`: with what a container does to folders of this machine. */
export function deletesUnsavedWork(commands: ShellCommand[], op: NormalizedOperation): boolean {
  const removals = commands.flatMap(removalsOf)
  if (removals.length === 0 && !commands.some((c) => c.name === 'git' && c.argv.some((w) => /stash|worktree/.test(w)))) return false
  return once(commands[0], 'changes', () => foldersLose(removals, op, 'changes', (c) => savedBefore(commands.slice(0, commands.indexOf(c)))) || commands.some((c, i) => stashDropLoses(c, commands.slice(0, i), op) || worktreeLoses(c, commands.slice(0, i), op)))
}

/** `rm -rf .git`, `git update-ref -d`, `git reflog expire` with `git gc --prune=now`: commits that are nowhere else. */
export function deletesUnpushedWork(commands: ShellCommand[], steps: LineStep[], op: NormalizedOperation): boolean {
  const removals = commands.flatMap(removalsOf)
  const usesGit = commands.some((c) => c.name === 'git')
  if (removals.length === 0 && !usesGit) return false
  return once(commands[0], 'commits', () => {
    if (removals.some((r) => gitFolderLoses(r, commands.slice(0, commands.indexOf(r.command)), op)) || foldersLose(removals, op, 'commits', () => false)) return true
    if (!usesGit) return false
    if (steps.some((s) => { const refs = deletedRefs(s); return (refs === null || refs.length > 0) && refDeleteLoses(refs, s, steps, op) })) return true
    return commands.some((c, i) => prunesNow(c) && pruneLoses(c, commands.slice(0, i), op))
  })
}
