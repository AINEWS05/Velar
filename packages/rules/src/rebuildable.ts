import { pointsOutsideProject, whereLies } from './dynamic-target'
import { basenameGlobMatch } from './bulk-env'
import type { ShellCommand } from './shell-analysis'

/**
 * Folders and files that a build, an install or a test run makes again
 * (2026-12-29). Deleting them costs time and nothing else.
 *
 * Only names that say so by themselves. `bin` also holds scripts that people
 * write, so it counts next to `obj` alone (both are made by .NET); `*.log`,
 * `logs` and `vendor` may be the only copy.
 */
const FOLDERS =
  'node_modules bower_components dist build out target coverage htmlcov storybook-static playwright-report test-results __pycache__ obj DerivedData ' +
  '.next .nuxt .output .turbo .cache .parcel-cache .svelte-kit .astro .vite .angular .expo .pytest_cache .mypy_cache .ruff_cache .nyc_output .tox .nox .eggs'
const FOLDER_NAMES = new Set(FOLDERS.split(' '))
/** Files, and `x.egg-info`. The name ends in it, so `*.pyc` and `test_*.pyc` match nothing else. */
const FILE_NAME_RE = /^(?:[\w.*?-]*\.(?:pyc|pyo|py\[c?o?d?\]|class|o|gcda|gcno|tsbuildinfo|egg-info)|\.eslintcache|\.stylelintcache|\.DS_Store|Thumbs\.db|\*?__pycache__\*?)$/

/** Whether everything that has one of these names (or fits one of these patterns) is made again. */
export const areRebuildable = (names: string[]): boolean =>
  names.length > 0 && names.every((n) => FOLDER_NAMES.has(n) || FILE_NAME_RE.test(n) || (n === 'bin' && names.includes('obj')))

/** `dist`, `packages/web/.next/cache`, `./src/App/obj`: the path lies in such a folder, or is one. */
const liesInRebuildable = (p: string): boolean => {
  const parts = p.replace(/\\/g, '/').split('/')
  return !parts.includes('..') && parts.some((n) => FOLDER_NAMES.has(n) || n === 'tmp' || n === 'temp')
}

/**
 * `"$ROOT/obj"`, `"$APP/bin/Debug"`: the folder that is deleted has such a
 * name, wherever the variable points. Empty, it would be `/obj`, which is not
 * there. The names that a tool also uses for settings or logins (`.vercel`,
 * `.gradle`) are not in the list.
 */
export function isRebuildableUnder(word: string): boolean {
  const m = /^(?:(?:\$\{?[A-Za-z_][\w:]*\}?|\.)\/)?([\w.-]+(?:\/[\w.-]+)*)\/?$/.exec(word.replace(/\\/g, '/'))
  if (!m) return false
  const parts = m[1].split('/').filter((p) => p !== '' && p !== '.')
  const last = parts[parts.length - 1] ?? ''
  return !parts.includes('..') && ((FOLDER_NAMES.has(last) && last !== '.cache') || /^(?:Debug|Release)$/.test(last))
}

// ── find … -delete ──────────────────────────────────────────────────────────

const NAME_TESTS = new Set(['-name', '-iname'])
const PATH_TESTS = new Set(['-path', '-ipath', '-wholename', '-iwholename'])
const ONE_WORD = new Set(
  '-type -xtype -size -mtime -mmin -atime -amin -ctime -cmin -newer -anewer -cnewer -newermt -maxdepth -mindepth -user -group -uid -gid -perm -links -inum -regex -iregex -regextype -fstype -samefile -used -printf'.split(' '),
)
const NO_WORD = new Set('-print -print0 -prune -depth -d -xdev -mount -empty -true -false -ls -quit -daystart -noleaf -readable -writable -executable -nouser -nogroup -ignore_readdir_race -noignore_readdir_race -warn -nowarn'.split(' '))
const REMOVERS = new Set(['rm', 'rmdir', 'unlink'])

/** Whether what these names (or a part of a path) match may be deleted. */
interface Allowed {
  name(name: string, all: string[]): boolean
  path(path: string): boolean
}
const REBUILDABLE: Allowed = {
  name: (n, all) => areRebuildable([n]) || (n === 'bin' && all.includes('obj')),
  path: (p) => p.split('/').some((x) => FOLDER_NAMES.has(x)),
}

/** What git keeps in `.git`, and files with secrets. A name that matches one of them picks out more than files of the project. */
const NOT_FOR_FIND = ['.git', 'HEAD', 'config', 'index', 'description', 'exclude', 'packed-refs', 'ORIG_HEAD', 'FETCH_HEAD', 'COMMIT_EDITMSG', 'refs', 'heads', 'tags', 'objects', 'logs', 'info', 'pack', 'main', 'master', `pack-${'0a'.repeat(20)}.pack`, `pack-${'0a'.repeat(20)}.idx`, `pack-${'0a'.repeat(20)}.rev`, '.env', '.env.local', '.env.production',
  // Settings and hooks of git and of the agents.
  'pre-commit', 'pre-push', 'commit-msg', 'post-checkout', 'post-commit', 'settings.json', 'settings.local.json', 'hooks.json', 'config.toml',
]
/**
 * `*.log`, `test_*.py`: it says which files are meant. Not `*`, and not `a*`,
 * which is also the name of files that git keeps (they are named by a hash).
 */
const picksOut = (glob: string): boolean => /[^*?.[\]a-f0-9-]|\.[a-z0-9]/i.test(glob) && !NOT_FOR_FIND.some((n) => basenameGlobMatch(glob, n, true))
const PICKED: Allowed = { name: (n, all) => picksOut(n) || REBUILDABLE.name(n, all), path: REBUILDABLE.path }

/** Reads the expression of `find`. `safe`: whatever gets this far may be deleted. */
class FindExpression {
  private k = 0
  private readonly names: string[]
  constructor(
    private readonly a: string[],
    private readonly allowed: Allowed = REBUILDABLE,
  ) {
    this.names = a.flatMap((w, k) => (NAME_TESTS.has(a[k - 1] ?? '') ? [w] : []))
  }

  /** Every deletion is behind such a name. Anything that is not known is not. */
  harmless(safe: boolean): boolean {
    return this.either(safe) !== null && this.k === this.a.length
  }

  /** `x -o y`. null = something would be deleted that is not made again. */
  private either(safe: boolean): boolean | null {
    let all = true
    for (;;) {
      const one = this.both(safe)
      if (one === null) return null
      all &&= one
      if (this.a[this.k] !== '-o' && this.a[this.k] !== '-or') return all
      this.k++
    }
  }

  /** `x y`, `x -a y` */
  private both(safe: boolean): boolean | null {
    for (;;) {
      let w = this.a[this.k]
      if (w === undefined || w === '-o' || w === '-or' || w === ')') return safe
      this.k++
      if (w === '-a' || w === '-and') continue
      let not = false
      while (w === '!' || w === '-not') {
        not = !not
        w = this.a[this.k++]
      }
      if (w === undefined) return null
      if (w === '(') {
        const inner = this.either(safe)
        if (inner === null || this.a[this.k++] !== ')') return null
        if (!not && inner) safe = true
      } else if (NAME_TESTS.has(w) || PATH_TESTS.has(w)) {
        const value = this.a[this.k++] ?? ''
        const made = NAME_TESTS.has(w) ? this.allowed.name(value, this.names) : this.allowed.path(value)
        if (!not && made) safe = true
      } else if (ONE_WORD.has(w)) this.k++
      else if (w === '-delete') {
        if (!safe) return null
      } else if (/^-(?:exec|ok)(?:dir)?$/.test(w)) {
        const end = this.a.findIndex((x, i) => i >= this.k && (x === ';' || x === '\\;' || (x === '+' && this.a[i - 1] === '{}')))
        if (end < 0) return null
        const [tool, ...rest] = this.a.slice(this.k, end)
        // `-exec rm -rf {} +`, and nothing else: `{}/x`, or a program that runs a text, is not looked into.
        if (!safe || !REMOVERS.has((tool ?? '').replace(/^\/(?:usr\/)?bin\//, '')) || !rest.every((r) => r === '{}' || /^-[a-zA-Z]+$/.test(r) || r === '--')) return null
        this.k = end + 1
      } else if (!NO_WORD.has(w)) return null
    }
  }
}

/** The words of `find` without the backslashes, the folders it starts from, and where its expression begins. */
function partsOfFind(c: ShellCommand): { a: string[]; from: number; k: number; starts: string[] } {
  const a = c.argv.map((w) => (/^\\[()!;]$/.test(w) ? w[1] : w))
  let k = 1
  while (/^-[HP]$/.test(a[k] ?? '')) k++
  const from = k
  while (k < a.length && !/^[-!(]/.test(a[k])) k++
  return { a, from, k, starts: k > from ? a.slice(from, k) : ['.'] }
}

/** A folder in the project or in `/tmp`; not the project, not `/tmp`, and nothing that holds the project. */
function isPartOnly(folder: string, dir: string | undefined, cwd: string | undefined): boolean {
  const lies = whereLies(folder, dir, cwd)
  return lies === 'inside' || (lies === 'temporary' && whereLies(folder + '/..', dir, cwd) !== 'outside')
}

/** The history of the project, and what the agents and Velar work with. */
const KEPT_FOLDER_RE = /(?:^|[\\/])\.(?:git|velar|claude|codex|cursor|grok|copilot|gemini|github|husky|ssh|aws|gnupg|config)(?=[\\/]|$)/i

/**
 * `find . -name '*.log' -delete`, `find src -type f -delete` (2026-12-29): in
 * the project, `rm` and `rm -r` do the same and go through. Not the whole
 * project (`find . -type f -delete`, which is `rm -rf .`), and nothing in
 * `.git`, `.velar`, `.claude` or the folder of another agent. Since 2026-12-30
 * other folders with a dot go through (`./gallery/.generated`).
 * Changes that git does not have yet are looked at by lost-work.ts.
 */
export function deletesInsideProject(c: ShellCommand, cwd: string | undefined): boolean {
  if (cwd === undefined || c.dir === null || c.argsFromStdin || c.origins?.some((o) => o !== 'fixed')) return false
  const { a, k, starts } = partsOfFind(c)
  // With -L it goes on behind links, out of the project.
  if (a.includes('-L') || a.includes('-follow')) return false
  // `-name src -exec rm -rf {} +` takes folders with all that is in them, wherever they are.
  if (a.some((w, i) => /^-(?:exec|ok)(?:dir)?$/.test(w) && a.slice(i + 2, a.findIndex((x, n) => n > i && /^[;+]$/.test(x))).some((x) => x === '--recursive' || /^-[a-zA-Z]*[rR]/.test(x)))) return false
  const paths = starts.map((s) => s.replace(/(.)\/+$/, '$1'))
  if (paths.some((s) => KEPT_FOLDER_RE.test(s) || /[*?[]/.test(s))) return false
  // A folder of `/tmp` too, as with `rm -rf /tmp/a`; not one that holds the project.
  const lies = paths.map((s) => ({ folder: whereLies(s, c.dir ?? undefined, cwd), files: whereLies(s + '/x', c.dir ?? undefined, cwd) }))
  if (!lies.every((l) => l.files === 'inside' || (l.files === 'temporary' && l.folder === 'temporary'))) return false
  const parts = paths.every((s) => isPartOnly(s, c.dir ?? undefined, cwd))
  return new FindExpression(a.slice(k), PICKED).harmless(parts)
}

/** What a `find` deletes: the folders, and the names if it asks for them. null = it deletes nothing, or something that is not on the line. */
export function foundAndDeleted(c: ShellCommand): { starts: string[]; names: string[] } | null {
  if (c.name !== 'find' || c.origins?.some((o) => o !== 'fixed') || !c.argv.some((w, i) => w === '-delete' || (/^-(?:exec|ok)(?:dir)?$/.test(w) && REMOVERS.has((c.argv[i + 1] ?? '').replace(/^.*\//, ''))))) return null
  const { a, k, starts } = partsOfFind(c)
  // `! -name x`, and a deletion that stands in front of the name: everything may be meant.
  const rest = a.slice(k)
  const plain = !rest.some((w) => /^(?:!|-not|\()$/.test(w))
  return { starts, names: plain ? rest.flatMap((w, i) => (NAME_TESTS.has(rest[i - 1] ?? '') ? [w] : [])) : [] }
}

/** `find . -name '*.pyc' -delete`, `find . -name __pycache__ -exec rm -rf {} +`, `find dist -type f -delete`: inside the project, or a cache of a tool. */
export function deletesOnlyRebuildable(c: ShellCommand, cwd: string | undefined): boolean {
  const { a, from, k, starts } = partsOfFind(c)
  const known = (n: number) => (c.origins?.[n] ?? 'fixed') === 'fixed'
  if (c.argsFromStdin || a.some((_w, n) => n >= k && !known(n))) return false
  let everyStart = true
  for (const [i, start] of starts.entries()) {
    const own = c.origins?.[from + i] ?? 'fixed'
    if (start.split(/[\\/]/).includes('..')) return false
    if (own === 'variable') {
      // `find "$ROOT" -name '*.pyc' -delete`: the name says enough.
      if (!/^\$\{?[A-Za-z_]\w*\}?(?:\/[\w.-]+)*\/?$/.test(start)) return false
      everyStart = false
    } else if (own !== 'fixed') return false
    else if (/^(?:~|\$HOME|\$\{HOME\})\/\.cache\/[\w.-]+/.test(start)) continue
    else if (c.dir === null || pointsOutsideProject(start.replace(/\/+$/, '') + '/x', c.dir, cwd)) return false
    // The project itself can lie in a folder called `build` or `tmp`.
    else if (!liesInRebuildable(start) || !isPartOnly(start, c.dir, cwd)) everyStart = false
  }
  return new FindExpression(a.slice(k)).harmless(everyStart)
}
