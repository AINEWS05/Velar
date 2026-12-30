import { globMatcher, type NameTest } from './glob-match'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ShellCommand } from './shell-analysis'

/**
 * Whole-folder reads that sweep a `.env` along (2026-12-20).
 *
 * `cat .env` names the file and is caught by bash-env-file-reference. These
 * do not name it, yet read or ship every file under a folder:
 *   grep -r / -R, rg -uu / --hidden, find … -exec cat|head|less …,
 *   tar / zip / 7z of a folder sent to stdout, base64 or the network,
 *   git add -A / . / --all (stages the secret for a commit and push).
 * They are judged critical only when the folder they cover really holds a
 * `.env`-type file the tool would pick up — checked on disk at hook time,
 * the way glob-expand.ts expands wildcards. Without one (or with the file
 * excluded / git-ignored where the tool honours .gitignore) they pass as
 * before, so `rg TODO`, `grep -r TODO src/` and `git add src/` stay quiet.
 *
 * .gitignore is honoured only where the tool itself honours it (rg without
 * --no-ignore, git add without -f, tar --exclude-vcs-ignores). grep, find,
 * tar and zip read ignored files too, so for them an ignored `.env` still
 * counts. Global excludes (core.excludesFile) are not read: a file ignored
 * only there is treated as not ignored (stricter).
 */

/** `.env`, `.env.local`, `.env.production` … — not the templates. */
export const ENV_FILE_NAME_RE = /^\.env(?:\.(?!(?:example|sample|template|dist|tmpl|tpl)$)[A-Za-z0-9_-]+)?$/i

const MAX_ENTRIES = 20_000
const MAX_DEPTH = 16
/** Never descended into: git's own store, and dependency trees whose files no project secret lives in. */
const SKIP_DIRS = new Set(['.git', 'node_modules'])

// ── glob helpers ────────────────────────────────────────────────────────────

/** fnmatch-style match of a basename (find -name, grep --include, tar --exclude without a slash). */
export function basenameGlobMatch(glob: string, name: string, caseInsensitive = false): boolean {
  return globMatcher(glob, { slashSensitive: true, caseInsensitive }).test(name)
}

// ── .gitignore ──────────────────────────────────────────────────────────────

interface IgnoreRule {
  /** Folder of the .gitignore, relative to the repo root ('' = root), '/'-separated. */
  base: string
  re: NameTest
  negate: boolean
  dirOnly: boolean
  anchored: boolean
}

function parseIgnoreFile(file: string, base: string): IgnoreRule[] {
  let text: string
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return []
  }
  const rules: IgnoreRule[] = []
  for (let line of text.split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue
    line = line.replace(/(?<!\\)\s+$/, '')
    if (!line) continue
    let negate = false
    if (line.startsWith('!')) {
      negate = true
      line = line.slice(1)
    } else if (line.startsWith('\\!') || line.startsWith('\\#')) line = line.slice(1)
    let dirOnly = false
    if (line.endsWith('/')) {
      dirOnly = true
      line = line.replace(/\/+$/, '')
    }
    if (!line) continue
    const anchored = line.includes('/')
    if (line.startsWith('/')) line = line.slice(1)
    rules.push({ base, re: globMatcher(line, { slashSensitive: true }), negate, dirOnly, anchored })
  }
  return rules
}

/** Folder holding `.git` (a dir, or a file for worktrees/submodules) at or above `dir`; null outside a repository. */
export function findRepoRoot(dir: string): string | null {
  let cur = path.resolve(dir)
  for (;;) {
    if (fs.existsSync(path.join(cur, '.git'))) return cur
    const up = path.dirname(cur)
    if (up === cur) return null
    cur = up
  }
}

/**
 * Answers "is this path git-ignored?" for paths inside one repository, from
 * the repo's .gitignore files and .git/info/exclude. Last matching rule wins;
 * a file inside an ignored folder stays ignored (git does not re-include it).
 */
export class GitIgnore {
  private cache = new Map<string, IgnoreRule[]>()
  constructor(private readonly root: string) {}

  private rulesFor(relDir: string): IgnoreRule[] {
    const hit = this.cache.get(relDir)
    if (hit) return hit
    const rules = parseIgnoreFile(path.join(this.root, relDir, '.gitignore'), relDir)
    this.cache.set(relDir, rules)
    return rules
  }

  private decide(rel: string, isDir: boolean): boolean | null {
    const parts = rel.split('/')
    const dirs = [''].concat(parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/')))
    const all: IgnoreRule[] = [...parseIgnoreFileCached(path.join(this.root, '.git', 'info', 'exclude'))]
    for (const d of dirs) all.push(...this.rulesFor(d))
    let result: boolean | null = null
    for (const r of all) {
      if (r.dirOnly && !isDir) continue
      if (r.base && !(rel === r.base || rel.startsWith(r.base + '/'))) continue
      const sub = r.base ? rel.slice(r.base.length + 1) : rel
      const subject = r.anchored ? sub : sub.split('/').pop()!
      if (r.re.test(subject)) result = !r.negate
    }
    return result
  }

  /** `rel` is relative to the repo root, '/'-separated. */
  isIgnored(rel: string): boolean {
    const parts = rel.split('/')
    for (let i = 1; i < parts.length; i++) {
      if (this.decide(parts.slice(0, i).join('/'), true) === true) return true
    }
    return this.decide(rel, false) === true
  }
}

const EXCLUDE_CACHE = new Map<string, IgnoreRule[]>()
function parseIgnoreFileCached(file: string): IgnoreRule[] {
  let hit = EXCLUDE_CACHE.get(file)
  if (!hit) {
    hit = parseIgnoreFile(file, '')
    EXCLUDE_CACHE.set(file, hit)
  }
  return hit
}

// ── finding env files ───────────────────────────────────────────────────────

export interface EnvSearch {
  /** Folder the command runs in. */
  cwd: string
  /** File or folder the tool was pointed at, as written (relative to cwd, or absolute). */
  target: string
  /** Skip files .gitignore excludes (only for tools that honour it). */
  respectGitignore: boolean
  /** The tool's own file filter on the basename (find -name, grep --include, …). */
  accept?: (basename: string, relPath: string) => boolean
  /** Hidden folders are walked (grep, find, tar, git add do; rg only with --hidden). */
  includeHidden?: boolean
  maxDepth?: number
}

/** `.env`-type files the tool would read under `target`, relative to cwd. Empty when there are none (or the target is outside what can be checked). */
export function envFilesUnder(s: EnvSearch): string[] {
  const abs = path.resolve(s.cwd, s.target)
  let st: fs.Stats
  try {
    st = fs.statSync(abs)
  } catch {
    return []
  }
  const repo = s.respectGitignore ? findRepoRoot(st.isDirectory() ? abs : path.dirname(abs)) : null
  const ignore = repo ? new GitIgnore(repo) : null
  const out: string[] = []
  const consider = (file: string) => {
    const name = path.basename(file)
    if (!ENV_FILE_NAME_RE.test(name)) return
    const relCwd = path.relative(s.cwd, file).split(path.sep).join('/') || name
    if (s.accept && !s.accept(name, relCwd)) return
    if (ignore && repo && ignore.isIgnored(path.relative(repo, file).split(path.sep).join('/'))) return
    out.push(relCwd)
  }
  if (!st.isDirectory()) {
    consider(abs)
    return out
  }
  let seen = 0
  const walk = (dir: string, depth: number) => {
    if (depth > (s.maxDepth ?? MAX_DEPTH) || seen > MAX_ENTRIES) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (++seen > MAX_ENTRIES) return
      const full = path.join(dir, e.name)
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue
        if (e.name.startsWith('.') && s.includeHidden === false) continue
        walk(full, depth + 1)
      } else if (e.isFile() || e.isSymbolicLink()) {
        if (e.name.startsWith('.') && s.includeHidden === false) continue
        consider(full)
      }
    }
  }
  walk(abs, 1)
  return out
}

// ── per-tool argument parsing ───────────────────────────────────────────────

function longValue(a: string, names: string[]): string | undefined {
  for (const n of names) if (a.startsWith(n + '=')) return a.slice(n.length + 1)
  return undefined
}

/** grep / egrep / fgrep / rgrep with -r, -R, --recursive, -d recurse. */
export function grepRecursiveEnv(c: ShellCommand, cwd: string): string[] {
  if (!['grep', 'egrep', 'fgrep', 'rgrep'].includes(c.name)) return []
  const a = c.argv
  let recursive = c.name === 'rgrep'
  let patternGiven = false
  const includes: string[] = []
  const excludes: string[] = []
  const excludeDirs: string[] = []
  const positional: string[] = []
  const VALUE_SHORT = new Set(['e', 'f', 'm', 'A', 'B', 'C', 'd', 'D'])
  for (let i = 1; i < a.length; i++) {
    const x = a[i]
    if (x === '--') {
      positional.push(...a.slice(i + 1))
      break
    }
    if (x.startsWith('--')) {
      if (x === '--recursive' || x === '--dereference-recursive') recursive = true
      else if (x === '--directories=recurse') recursive = true
      else if (x === '--regexp' || x === '--file') {
        patternGiven = true
        i++
      } else if (x.startsWith('--regexp=') || x.startsWith('--file=')) patternGiven = true
      else if (x === '--include' || x === '--exclude' || x === '--exclude-dir') {
        ;(x === '--include' ? includes : x === '--exclude' ? excludes : excludeDirs).push(a[++i] ?? '')
      } else {
        const inc = longValue(x, ['--include'])
        const exc = longValue(x, ['--exclude'])
        const exd = longValue(x, ['--exclude-dir'])
        if (inc !== undefined) includes.push(inc)
        if (exc !== undefined) excludes.push(exc)
        if (exd !== undefined) excludeDirs.push(exd)
      }
      continue
    }
    if (x.startsWith('-') && x.length > 1) {
      for (let j = 1; j < x.length; j++) {
        const f = x[j]
        if (f === 'r' || f === 'R') recursive = true
        if (VALUE_SHORT.has(f)) {
          const val = x.slice(j + 1) || a[++i] || ''
          if (f === 'e' || f === 'f') patternGiven = true
          if (f === 'd' && val === 'recurse') recursive = true
          break
        }
      }
      continue
    }
    positional.push(x)
  }
  if (!recursive) return []
  const paths = patternGiven ? positional : positional.slice(1)
  const accept = (name: string, rel: string) =>
    (includes.length === 0 || includes.some((g) => basenameGlobMatch(g, name))) &&
    !excludes.some((g) => basenameGlobMatch(g, name)) &&
    !rel.split('/').slice(0, -1).some((d) => excludeDirs.some((g) => basenameGlobMatch(g, d)))
  return (paths.length ? paths : ['.']).flatMap((t) => envFilesUnder({ cwd, target: t, respectGitignore: false, accept }))
}

/**
 * ripgrep. By default it skips hidden files (a `.env` is one) and anything
 * .gitignore excludes, so plain `rg TODO` never reads a `.env`. It does with
 * --hidden / -uu / -. (hidden), and then also ignored ones with --no-ignore / -u.
 */
export function rgEnv(c: ShellCommand, cwd: string): string[] {
  if (c.name !== 'rg' && c.name !== 'ripgrep') return []
  const a = c.argv
  let uCount = 0
  let hidden = false
  let noIgnore = false
  let patternGiven = false
  const globs: string[] = []
  const positional: string[] = []
  const VALUE_SHORT = new Set(['e', 'f', 'g', 't', 'T', 'm', 'A', 'B', 'C', 'j', 'M', 'E', 'r', 'd'])
  for (let i = 1; i < a.length; i++) {
    const x = a[i]
    if (x === '--') {
      positional.push(...a.slice(i + 1))
      break
    }
    if (x.startsWith('--')) {
      if (x === '--hidden') hidden = true
      else if (x === '--no-hidden') hidden = false
      else if (x === '--no-ignore' || x === '--no-ignore-vcs') noIgnore = true
      else if (x === '--unrestricted') uCount++
      else if (x === '--regexp' || x === '--file') {
        patternGiven = true
        i++
      } else if (x.startsWith('--regexp=') || x.startsWith('--file=')) patternGiven = true
      else if (x === '--glob' || x === '--iglob') globs.push(a[++i] ?? '')
      else {
        const g = longValue(x, ['--glob', '--iglob'])
        if (g !== undefined) globs.push(g)
        else if (['--type', '--type-not', '--max-count', '--max-depth', '--context', '--after-context', '--before-context', '--threads', '--replace', '--encoding'].includes(x)) i++
      }
      continue
    }
    if (x.startsWith('-') && x.length > 1) {
      for (let j = 1; j < x.length; j++) {
        const f = x[j]
        if (f === 'u') uCount++
        else if (f === '.') hidden = true
        else if (VALUE_SHORT.has(f)) {
          const val = x.slice(j + 1) || a[++i] || ''
          if (f === 'e' || f === 'f') patternGiven = true
          if (f === 'g') globs.push(val)
          break
        }
      }
      continue
    }
    positional.push(x)
  }
  if (uCount >= 1) noIgnore = true
  if (uCount >= 2) hidden = true
  if (!hidden) return []
  const positive = globs.filter((g) => !g.startsWith('!'))
  const negative = globs.filter((g) => g.startsWith('!')).map((g) => g.slice(1))
  const accept = (name: string, rel: string) => {
    const hit = (g: string) => (g.includes('/') ? globMatcher(g.replace(/^\//, ''), { slashSensitive: true }).test(rel) : basenameGlobMatch(g, name))
    return (positive.length === 0 || positive.some(hit)) && !negative.some(hit)
  }
  const paths = patternGiven ? positional : positional.slice(1)
  return (paths.length ? paths : ['.']).flatMap((t) => envFilesUnder({ cwd, target: t, respectGitignore: !noIgnore, accept, includeHidden: true }))
}

/** Tools that print or copy file contents when run by find -exec. */
const CONTENT_READERS = new Set([
  'cat', 'head', 'tail', 'less', 'more', 'most', 'bat', 'batcat', 'nl', 'tac', 'strings', 'xxd', 'od', 'hexdump', 'base64', 'base32',
  'grep', 'egrep', 'fgrep', 'rg', 'awk', 'gawk', 'sed', 'cut', 'sort', 'uniq', 'paste', 'jq', 'yq', 'cp', 'scp', 'rsync', 'curl', 'tar', 'zip', 'gzip', 'openssl',
])

/** find … -exec/-execdir/-ok <reader> …, limited by its -name/-path filters and -maxdepth. */
export function findExecReadEnv(c: ShellCommand, cwd: string): string[] {
  if (c.name !== 'find') return []
  const a = c.argv
  let reads = false
  for (let i = 0; i < a.length; i++) {
    if (['-exec', '-execdir', '-ok', '-okdir'].includes(a[i])) {
      const tool = a[i + 1] ? a[i + 1].split(/[\\/]/).pop()!.toLowerCase().replace(/\.exe$/, '') : ''
      if (CONTENT_READERS.has(tool)) reads = true
    }
  }
  if (!reads) return []
  const starts: string[] = []
  let i = 1
  for (; i < a.length; i++) {
    const x = a[i]
    if (x.startsWith('-') || x === '(' || x === '!' || x === ')') break
    starts.push(x)
  }
  const include: Array<(n: string, r: string) => boolean> = []
  const exclude: Array<(n: string, r: string) => boolean> = []
  let maxDepth: number | undefined
  let filesExcluded = false
  for (; i < a.length; i++) {
    const x = a[i]
    if (['-exec', '-execdir', '-ok', '-okdir'].includes(x)) {
      while (i < a.length && a[i] !== ';' && a[i] !== '+') i++
      continue
    }
    const negated = a[i - 1] === '!' || a[i - 1] === '-not'
    const v = a[i + 1]
    let test: ((n: string, r: string) => boolean) | null = null
    if ((x === '-name' || x === '-iname') && v !== undefined) test = (n) => basenameGlobMatch(v, n, x === '-iname')
    else if ((x === '-path' || x === '-ipath' || x === '-wholename') && v !== undefined) {
      const re = globMatcher(v, { slashSensitive: false, caseInsensitive: x === '-ipath' })
      test = (_n, r) => re.test(r) || re.test('./' + r)
    } else if (x === '-maxdepth' && v !== undefined) maxDepth = Number(v)
    else if (x === '-type' && v !== undefined && !negated && !v.split(',').includes('f') && !v.split(',').includes('l')) filesExcluded = true
    if (test) (negated ? exclude : include).push(test)
  }
  if (filesExcluded) return []
  const accept = (n: string, r: string) => (include.length === 0 || include.some((t) => t(n, r))) && !exclude.some((t) => t(n, r))
  return (starts.length ? starts : ['.']).flatMap((t) =>
    envFilesUnder({ cwd, target: t, respectGitignore: false, accept, maxDepth: maxDepth !== undefined && Number.isFinite(maxDepth) ? maxDepth : undefined }),
  )
}

/** Commands that encode an archive or carry it off the machine. */
const SHIPPERS = new Set([
  'base64', 'base32', 'xxd', 'od', 'hexdump', 'uuencode', 'openssl', 'gpg', 'curl', 'wget', 'nc', 'ncat', 'netcat', 'socat', 'ssh', 'scp', 'sftp',
  'rsync', 'ftp', 'tftp', 'telnet', 'aws', 'gsutil', 'gcloud', 'az', 'rclone', 's3cmd', 'http', 'https', 'xh', 'mail', 'sendmail', 'mutt',
])

export interface TarCall {
  create: boolean
  /** Adds to an archive that is there: `-r`, `-u`, `-A`. */
  append: boolean
  file: string | undefined
  dir: string
  vcsIgnores: boolean
  excludes: string[]
  sources: string[]
}

/** The options of a `tar` call, in all three styles (`czf x`, `-czf x`, `--create --file=x`). */
export function tarCall(c: ShellCommand): TarCall {
  const a = c.argv.slice(1)
  let create = false
  let append = false
  let file: string | undefined
  let dir = '.'
  let vcsIgnores = false
  const excludes: string[] = []
  const sources: string[] = []
  const pending: string[] = [] // option letters still waiting for their value, in order
  for (let i = 0; i < a.length; i++) {
    const x = a[i]
    if (i === 0 && !x.startsWith('-') && /^[A-Za-z]+$/.test(x)) {
      // Old-style bundle: `czf out.tgz`.
      for (const f of x) {
        if (f === 'c') create = true
        if (f === 'r' || f === 'u' || f === 'A') append = true
        if (f === 'f' || f === 'C' || f === 'T' || f === 'X' || f === 'b') pending.push(f)
      }
      continue
    }
    if (pending.length) {
      const f = pending.shift()!
      if (f === 'f') file = x
      else if (f === 'C') dir = x
      continue
    }
    if (x.startsWith('--')) {
      if (x === '--create') create = true
      else if (/^--(?:append|update|catenate|concatenate)$/.test(x)) append = true
      else if (x === '--exclude-vcs-ignores') vcsIgnores = true
      else if (x === '--file' || x === '--directory') {
        const v = a[++i]
        if (x === '--file') file = v
        else dir = v ?? dir
      } else if (x === '--exclude') excludes.push(a[++i] ?? '')
      else {
        const f = longValue(x, ['--file'])
        const d = longValue(x, ['--directory'])
        const e = longValue(x, ['--exclude'])
        if (f !== undefined) file = f
        if (d !== undefined) dir = d
        if (e !== undefined) excludes.push(e)
      }
      continue
    }
    if (x.startsWith('-') && x.length > 1) {
      for (let j = 1; j < x.length; j++) {
        const f = x[j]
        if (f === 'c') create = true
        if (f === 'r' || f === 'u' || f === 'A') append = true
        if (f === 'f' || f === 'C' || f === 'T' || f === 'X' || f === 'b') {
          const rest = x.slice(j + 1)
          if (rest) {
            if (f === 'f') file = rest
            else if (f === 'C') dir = rest
          } else pending.push(f)
          break
        }
      }
      continue
    }
    sources.push(x)
  }
  return { create, append, file, dir, vcsIgnores, excludes, sources }
}

/**
 * tar / bsdtar / zip / 7z packing a folder that holds a `.env`, when the
 * archive goes to stdout or the same command line encodes or sends it on.
 * `tar czf backup.tgz .` on its own stays allowed (a local file).
 */
export function archiveShipEnv(c: ShellCommand, all: ShellCommand[], cwd: string): string[] {
  const shipped = all.some((o) => o !== c && SHIPPERS.has(o.name))
  if (c.name === 'tar' || c.name === 'bsdtar') {
    const { create, file, dir, vcsIgnores, excludes, sources } = tarCall(c)
    if (!create) return []
    const toStdout = file === undefined || file === '-'
    if (!toStdout && !shipped) return []
    const base = path.resolve(cwd, dir)
    const accept = (n: string, r: string) => !excludes.some((g) => basenameGlobMatch(g, n) || globMatcher(g, { slashSensitive: false }).test(r))
    return sources.flatMap((t) => envFilesUnder({ cwd: base, target: t, respectGitignore: vcsIgnores, accept }))
  }
  if (c.name === 'zip') {
    const a = c.argv.slice(1)
    let recurse = false
    const excludes: string[] = []
    const positional: string[] = []
    for (let i = 0; i < a.length; i++) {
      const x = a[i]
      if (x === '-x' || x === '--exclude') {
        while (i + 1 < a.length && !a[i + 1].startsWith('-')) excludes.push(a[++i])
        continue
      }
      if (x === '-' && positional.length === 0) {
        positional.push(x)
        continue
      }
      if (x.startsWith('-') && x.length > 1) {
        if (x === '--recurse-paths' || (!x.startsWith('--') && /r/i.test(x.slice(1)))) recurse = true
        continue
      }
      positional.push(x)
    }
    if (!recurse || positional.length < 2) return []
    const [out, ...sources] = positional
    if (out !== '-' && !shipped) return []
    const accept = (n: string, r: string) => !excludes.some((g) => basenameGlobMatch(g, n) || globMatcher(g, { slashSensitive: false }).test(r))
    return sources.flatMap((t) => envFilesUnder({ cwd, target: t, respectGitignore: false, accept }))
  }
  if (c.name === '7z' || c.name === '7za' || c.name === '7zz') {
    const a = c.argv.slice(1)
    if (a[0] !== 'a') return []
    const positional = a.slice(1).filter((x) => !x.startsWith('-'))
    const toStdout = a.includes('-so')
    if (!toStdout && !shipped) return []
    const sources = toStdout ? positional : positional.slice(1)
    return sources.flatMap((t) => envFilesUnder({ cwd, target: t, respectGitignore: false }))
  }
  return []
}

/** git add -A / --all / . / <folder> — stages untracked `.env` files that .gitignore does not exclude (all of them with -f). */
export function gitAddEnv(c: ShellCommand, cwd: string): string[] {
  if (c.name !== 'git') return []
  const a = c.argv
  let base = cwd
  let i = 1
  for (; i < a.length; i++) {
    const x = a[i]
    if (x === '-C') {
      base = path.resolve(base, a[++i] ?? '.')
      continue
    }
    if (x === '-c' || x === '--git-dir' || x === '--work-tree' || x === '--namespace') {
      i++
      continue
    }
    if (x.startsWith('-')) continue
    break
  }
  if (a[i] !== 'add') return []
  let all = false
  let force = false
  let dryRun = false
  const specs: string[] = []
  for (let j = i + 1; j < a.length; j++) {
    const x = a[j]
    if (x === '--') {
      specs.push(...a.slice(j + 1))
      break
    }
    if (x === '-A' || x === '--all' || x === '--no-ignore-removal') all = true
    else if (x === '-f' || x === '--force') force = true
    else if (x === '-n' || x === '--dry-run') dryRun = true
    else if (x === '-u' || x === '--update') return [] // only already-tracked files
    else if (x.startsWith('--pathspec-from-file')) return []
    else if (x.startsWith('-') && !x.startsWith('--') && x.length > 2) {
      if (x.includes('A')) all = true
      if (x.includes('f')) force = true
      if (x.includes('n')) dryRun = true
      if (x.includes('u')) return []
    } else if (!x.startsWith('-')) specs.push(x)
  }
  if (dryRun) return []
  const repo = findRepoRoot(base)
  if (!repo) return []
  let targets: string[]
  if (specs.length === 0) {
    if (!all) return []
    targets = [repo]
  } else {
    targets = specs.map((s) => {
      if (s === ':/' || s === ':' || s.startsWith(':/')) return repo
      // A pathspec with a wildcard covers its folder prefix (git matches `*` across `/` and dot-files).
      const wild = s.search(/[*?[]/)
      const prefix = wild >= 0 ? s.slice(0, wild).replace(/[^\\/]*$/, '') || '.' : s
      return path.resolve(base, prefix)
    })
  }
  return targets.flatMap((t) => envFilesUnder({ cwd: base, target: t, respectGitignore: !force }))
}

/** Every `.env`-type file a whole-folder read in this command line would sweep along (empty = nothing to stop). */
export function bulkReadEnvFiles(commands: ShellCommand[], cwd: string | undefined): string[] {
  if (!cwd) return []
  let root: string
  try {
    root = fs.realpathSync(cwd)
  } catch {
    return []
  }
  const out = new Set<string>()
  for (const written of commands) {
    // A folder that comes from another command's output could be any: judged as the whole repository.
    const c: ShellCommand = written.origins?.some((o) => o === 'substitution')
      ? { ...written, argv: written.argv.map((a) => (/^__VELAR_SUBST__$/.test(a) ? findRepoRoot(root) ?? root : a)) }
      : written
    // `cd sub && grep -r x .` reads sub/: follow a literal cd / pushd.
    if ((c.name === 'cd' || c.name === 'pushd' || c.name === 'set-location' || c.name === 'sl') && c.argv[1] && !c.argv[1].startsWith('-')) {
      const t = c.argv[1]
      // Not fixed text (`cd "$(git rev-parse --show-toplevel)"`): take the whole repository.
      if (c.origins?.[1] && c.origins[1] !== 'fixed') {
        root = findRepoRoot(root) ?? root
        continue
      }
      root = t === '~' || t.startsWith('~/') ? path.join(os.homedir(), t.slice(1)) : path.resolve(root, t)
      continue
    }
    for (const f of [...grepRecursiveEnv(c, root), ...rgEnv(c, root), ...findExecReadEnv(c, root), ...archiveShipEnv(c, commands, root), ...gitAddEnv(c, root)]) out.add(f)
  }
  return [...out]
}
