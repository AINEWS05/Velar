import fs from 'node:fs'
import path from 'node:path'
import type { NormalizedOperation } from '@usevelar/shared'
import { gitInvocation, positionals } from './coverage-rules'
import { git, hasFlag, isFixed, placeOf, withoutFilters, type Place } from './git-state'
import type { ShellCommand } from './shell-analysis'
import { shellAnalysisOf } from './shell-rules'

/**
 * git takes back what a person wrote into velar.yaml (2026-12-29). A person
 * deletes an exception, or adds a rule, and has not committed it yet; then
 * `git checkout -- .`, `git stash` or `git reset --hard` puts the file back as
 * it was. The same with an older version: `git checkout HEAD~3 -- velar.yaml`.
 *
 * git is asked whether velar.yaml is among the files, so `git checkout -- src`
 * and a `git stash` that has nothing to do with it pass. Switching branches
 * passes too: git itself refuses when it would lose a change.
 *
 * This is the layer in front. That an exception does not come back with the
 * file, whatever put it back, is the work of packages/cli/src/policy-watch.ts.
 */

const NAME = 'velar.yaml'
const EVERYWHERE = `:(top,glob)**/${NAME}`

/** `named`: the command names the file. `changed`: it has changes that would be gone. `older`: another version comes in its place. `unknown`: git could not be asked, and there is a velar.yaml. */
export type TakenBack = 'named' | 'changed' | 'older' | 'unknown'

interface PutsBack {
  /** As git reads them; none = every file. */
  paths: string[]
  /** The version that is put there, when it is not the last one. */
  from?: string
  /** `git checkout x y`: only git knows whether x is a version or a file. */
  first?: string
  /** Nothing follows it: `git checkout main` */
  alone?: boolean
  force?: boolean
  /** Of what `git status` lists: which lines the command does away with. */
  takes: RegExp
  untracked?: boolean
}

/** Not what was added with `git add`: that stays. */
const UNSTAGED = /^[^?!][^ ]/
const TRACKED = /^[^?!]/
const NEW = /^\?\?/
const ANY = /^/

const VALUED: Record<string, ReadonlySet<string>> = {
  checkout: new Set(['-b', '-B', '--orphan', '--conflict', '--pathspec-from-file']),
  restore: new Set(['-s', '--source', '--conflict', '--pathspec-from-file']),
  stash: new Set(['-m', '--message', '--pathspec-from-file']),
  clean: new Set(['-e', '--exclude']),
  'checkout-index': new Set(['--stage']),
}

/** `-s x`, `-sx`, `--source x`, `--source=x` */
function sourceOf(options: string[]): string | undefined {
  for (const [k, w] of options.entries()) {
    if (w === '-s' || w === '--source') return options[k + 1]
    const joined = /^(?:--source=|-s(?=.))(.+)$/.exec(w)
    if (joined) return joined[1]
  }
  return undefined
}

/** What the command puts back in the working tree; null = nothing, or another branch, which git does with care. */
function putsBack(c: ShellCommand): PutsBack | null {
  const g = gitInvocation(c)
  if (!g) return null
  const { sub, rest } = g
  const cut = rest.indexOf('--')
  const options = cut < 0 ? rest : rest.slice(0, cut)
  const after = cut < 0 ? [] : rest.slice(cut + 1)
  const words = positionals([sub, ...options], VALUED[sub])
  const force = hasFlag(options, '--force', 4, 'f')
  // A list of files that is not on the line.
  const open = c.argsFromStdin === true || c.feed !== undefined || options.some((w) => w.startsWith('--pathspec-from-file'))
  const paths = (list: string[]) => (open || list.some((p) => /[$\u0001]|__VELAR/.test(p)) ? [] : list)
  switch (sub) {
    case 'checkout':
      if (options.some((w) => /^(?:-[bB]|--orphan|-t|--track)/.test(w))) return force ? { paths: [], takes: TRACKED } : null
      if (after.length > 0 || open) return { paths: paths(after), from: words[0], takes: UNSTAGED }
      if (words.length > 0) return { paths: paths(words), first: words[0], alone: words.length === 1, force, takes: UNSTAGED }
      return force ? { paths: [], takes: TRACKED } : hasFlag(options, '--patch', 4, 'p') ? { paths: [], takes: UNSTAGED } : null
    case 'restore': {
      const staged = hasFlag(options, '--staged', 4, 'S')
      if (staged && !hasFlag(options, '--worktree', 3, 'W')) return null
      const list = [...words, ...after]
      return list.length === 0 && !open ? null : { paths: paths(list), from: sourceOf(options), takes: staged ? TRACKED : UNSTAGED }
    }
    case 'stash': {
      if (words[0] !== undefined && words[0] !== 'push' && words[0] !== 'save') return null
      const untracked = hasFlag(options, '--include-untracked', 4, 'u') || hasFlag(options, '--all', 4, 'a')
      return { paths: words[0] === 'save' ? [] : paths([...words.slice(1), ...after]), takes: untracked ? ANY : TRACKED, untracked }
    }
    case 'reset':
      return hasFlag(options, '--hard', 4) || hasFlag(options, '--merge', 4) ? { paths: [], takes: TRACKED } : null
    case 'switch':
      return force || hasFlag(options, '--discard-changes', 4) ? { paths: [], takes: TRACKED } : null
    case 'clean':
      if (!force || hasFlag(options, '--dry-run', 5, 'n') || options.some((w) => /^-[A-Za-z]*X/.test(w))) return null
      return { paths: paths([...words, ...after]), takes: NEW, untracked: true }
    case 'checkout-index':
      return force && !options.some((w) => w.startsWith('--prefix')) ? { paths: paths([...words, ...after]), takes: UNSTAGED } : null
    default:
      return null
  }
}

/** `velar.yaml`, `sub/velar.yaml`, `:/velar.yaml`, `:(top)velar.yaml`; not `:!velar.yaml`, which leaves it out. */
function names(pathspec: string): boolean {
  const [, magic, file] = /^(:(?:\([^)]*\)|[/!^]*))?([\s\S]*)$/.exec(pathspec)!
  return !/exclude|[!^]/.test(magic ?? '') && file.replace(/\\/g, '/').split('/').pop()!.toLowerCase() === NAME
}

/** The lines of a list that git ends with NUL. */
const isListed = (listed: string, takes: RegExp | null): boolean =>
  listed.split('\0').some((line) => (takes === null || takes.test(line)) && (takes === null ? line : line.slice(3)).split('/').pop()!.toLowerCase() === NAME)

function hasPolicyFile(op: NormalizedOperation): boolean {
  if (!op.cwd || !path.isAbsolute(op.cwd)) return false
  for (let dir = op.cwd; ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, NAME))) return true
    if (path.dirname(dir) === dir) return false
  }
}

/** null = git could not be asked. */
function asked(b: PutsBack, at: Place): TakenBack | false | null {
  const off = withoutFilters(at)
  if (off === null) return null
  let { from, paths, takes } = b
  if (b.first !== undefined) {
    const version = isFixed(b.first) && !b.first.startsWith('-') ? git(at, ['rev-parse', '--verify', '--quiet', `${b.first}^{tree}`]) : 1
    if (version === null) return null
    if (typeof version === 'string') {
      paths = paths.slice(1)
      // `git checkout main`: another branch. With `-f` changes are thrown away.
      if (b.alone) {
        if (!b.force) return false
        takes = TRACKED
      } else from = b.first
    }
  }
  const only = ['--', ...(paths.length === 0 ? [EVERYWHERE] : paths)]
  if (from !== undefined) {
    if (!isFixed(from) || from.startsWith('-')) return null
    const differs = git(at, [...off, 'diff', '--name-only', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all', from, ...only])
    return differs === null ? null : typeof differs === 'string' && isListed(differs, null) ? 'older' : false
  }
  const listed = git(at, [...off, 'status', '--porcelain', '-z', '--no-renames', `--untracked-files=${b.untracked ? 'all' : 'no'}`, '--ignore-submodules=all', ...only])
  // A number: not a repository, or no such file. Then the command itself does nothing.
  return listed === null ? null : typeof listed === 'string' && isListed(listed, takes) ? 'changed' : false
}

function takenBackBy(c: ShellCommand, op: NormalizedOperation): TakenBack | false {
  const b = putsBack(c)
  if (b === null) return false
  if (b.paths.some(names)) return 'named'
  // With settings on the line (`-c x=y`) the repository is still most likely this one.
  const at = placeOf(c, op) ?? placeOf({ ...c, argv: ['git'] }, op)
  const answer = at === null ? null : asked(b, at)
  return answer === null ? hasPolicyFile(op) && 'unknown' : answer
}

/** git is asked once per command, however many times the rules look at it. */
const ASKED = new WeakMap<ShellCommand, TakenBack | false>()

/** Whether the line has git put velar.yaml back, and why that is thought. */
export function takesPolicyBack(op: NormalizedOperation): TakenBack | null {
  for (const c of shellAnalysisOf(op)?.commands ?? []) {
    if (c.name !== 'git') continue
    let known = ASKED.get(c)
    if (known === undefined) ASKED.set(c, (known = takenBackBy(c, op)))
    if (known) return known
  }
  return null
}
