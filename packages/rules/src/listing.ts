import type { NameCondition, ShellCommand, WordOrigin } from './shell-analysis'
import { basenameGlobMatch } from './bulk-env'
import { globMatcher, isSlowPattern } from './glob-match'
import { gitInvocation, positionals } from './coverage-rules'

/**
 * What a listing command names (2026-12-25).
 *
 * `cat "$(ls -a | grep env)"` never spells `.env`, and `mv $(ls -d ~/*) /tmp/x`
 * never spells the home folder as a source. But the listing itself is on the
 * line, so what it can name is known: which folder it reads, whether hidden
 * files are included, and which names its filters let through. The filters
 * are tried on a few sample names; nothing is run and no folder is read.
 */

// ── folders in the user's home ──────────────────────────────────────────────

const HOME_PREFIX_SRC = String.raw`(?:~|\$HOME|\$\{HOME\}|\$env:USERPROFILE|\$\{env:USERPROFILE\}|%USERPROFILE%|%APPDATA%|%LOCALAPPDATA%|\/home\/[^\\/\s]+|\/root|\/Users\/[^\\/\s]+|[A-Za-z]:[\\/]Users[\\/][^\\/]+)`

/**
 * Whole login folders (2026-12-20): copying, archiving, linking, moving or
 * sending the folder takes every token in it without naming a file. Only
 * the folder in the user's home (`~`, `$HOME`, `%USERPROFILE%`/`%APPDATA%`,
 * `/home/<user>`, `/Users/<user>`, `C:\Users\<user>`), with an optional
 * trailing `/`, `/*` or `/.` — a project's own `.codex/` or `.claude/` is not
 * this. `~/.claude` counts only as a whole: `~/.claude/skills`,
 * `~/.claude/agents`, `~/.claude/commands` … are ordinary to copy.
 */
export const CREDENTIAL_FOLDER_RE = new RegExp(
  String.raw`^['"]?` +
    HOME_PREFIX_SRC +
    String.raw`[\\/](?:AppData[\\/](?:Roaming|Local)[\\/])?(?:\.ssh|\.aws|\.codex|\.grok|\.copilot|\.config[\\/]gh|\.config[\\/]glab-cli|\.docker|\.kube|\.config[\\/]gcloud|\.azure|\.gnupg|\.claude|GitHub CLI|glab-cli|gcloud)(?:[\\/](?:\*|\.)?)?['"]?$`,
  'i',
)

/**
 * The home folder itself (2026-12-21): `~`, `~/`, `~/*`, `$HOME`, `${HOME}`,
 * `/home/<user>`, `/root`, `/Users/<user>`, `%USERPROFILE%`,
 * `$env:USERPROFILE`, `C:\Users\<user>`. It holds every login folder, so
 * copying, archiving, syncing, moving or linking it as a whole is treated
 * like a login folder. A folder under it (`~/projects/app`) is not this.
 */
export const HOME_FOLDER_RE = new RegExp(String.raw`^['"]?` + HOME_PREFIX_SRC + String.raw`(?:[\\/](?:\*|\.)?)?['"]?$`, 'i')

/** A path inside a login folder: [1] the folder, [2] the rest. */
const LOGIN_PATH_RE = new RegExp(
  '^' + HOME_PREFIX_SRC + String.raw`[\\/](?:AppData[\\/](?:Roaming|Local)[\\/])?(\.ssh|\.aws|\.codex|\.grok|\.copilot|\.config[\\/]gh|\.config[\\/]glab-cli|\.docker|\.kube|\.config[\\/]gcloud|\.azure|\.gnupg|GitHub CLI|glab-cli|gcloud)(?:[\\/]+(.*))?$`,
  'i',
)
/** Folders where every file at any depth is a login file. The others also hold logs, caches and plugins further down. */
const ALL_SECRET_RE = /^(?:\.ssh|\.aws|\.azure|\.gnupg|(?:\.config[\\/])?gcloud)$/i
/** Files in those folders that are not a secret. */
const PUBLIC_NAME_RE = /^(?:config|known_hosts(?:\.old)?|authorized_keys|allowed_signers|.+\.pub)$/i
/** Names standing in for what a login folder holds. */
const LOGIN_NAMES = ['id_rsa', 'id_ed25519', 'credentials', 'auth.json', 'hosts.yml', 'config.json', 'secring.gpg']

const UNKNOWN_PART_RE = /\$|__VELAR_SUBST/
const GLOB_RE = /[*?[]/

/** Joins a path (`x`, `./x`, `$PWD/x`) to the folder a `cd` earlier on the line moved to. */
export function inFolder(p: string, dir: string | null | undefined): string {
  if (typeof dir === 'string') p = p.replace(/^\$PWD[\\/]+/, '')
  return typeof dir === 'string' && !/^(?:[\\/~$]|[A-Za-z]:)/.test(p) ? dir.replace(/[\\/]+$/, '') + '/' + p.replace(/^(?:\.\/)+/, '') : p
}

/**
 * `~/.ssh/$f`, `~/.ssh/*`, `~/.aws/$X`: a file of a login folder whose name
 * the text leaves open. `~/.ssh/config` and `~/.ssh/*.pub` are not this.
 */
export function openNameInLoginFolder(p: string): boolean {
  const m = LOGIN_PATH_RE.exec(p.replace(/['"]/g, ''))
  if (!m || !m[2]) return false
  const parts = m[2].split(/[\\/]+/).filter(Boolean)
  const open = parts.findIndex((s) => UNKNOWN_PART_RE.test(s) || GLOB_RE.test(s))
  if (open < 0 || (open > 0 && !ALL_SECRET_RE.test(m[1]))) return false
  const s = parts[open]
  return UNKNOWN_PART_RE.test(s) || open < parts.length - 1 || LOGIN_NAMES.some((n) => basenameGlobMatch(s, n))
}

// ── search terms of grep / rg ───────────────────────────────────────────────

const GREP_NAMES = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ripgrep'])
const GREP_VALUED = new Set(['-A', '-B', '-C', '-m', '-d', '-D', '--after-context', '--before-context', '--context', '--max-count', '--include', '--exclude', '--exclude-dir', '--label', '--binary-files', '--directories', '--devices'])
const RG_VALUED = new Set(['-A', '-B', '-C', '-m', '-g', '-t', '-T', '-j', '-M', '-E', '-r', '-d', '--after-context', '--before-context', '--context', '--max-count', '--glob', '--iglob', '--type', '--type-not', '--threads', '--max-columns', '--encoding', '--replace', '--max-depth', '--sort', '--sortr', '--max-filesize', '--color', '--colors', '--engine'])

export interface SearchWords {
  /** Indexes in argv of the words that are search terms. */
  terms: number[]
  /** Indexes in argv of the files and folders searched. */
  files: number[]
}

/**
 * The search terms and the files of a grep / rg / git grep call. null = not
 * one, or not certain which word is which (`-f FILE`, a term glued to `-e`):
 * then nothing may be taken for a term. An option this list does not know is
 * read as taking no value, which can only make a file look like a file.
 */
export function searchWords(c: ShellCommand): SearchWords | null {
  const a = c.argv
  let start = 1
  if (c.name === 'git') {
    if (a[1] !== 'grep') return null
    start = 2
  } else if (!GREP_NAMES.has(c.name)) return null
  const isRg = c.name === 'rg' || c.name === 'ripgrep'
  const valued = isRg ? RG_VALUED : GREP_VALUED
  const terms: number[] = []
  const words: number[] = []
  for (let k = start; k < a.length; k++) {
    const w = a[k]
    if (w === '--') {
      for (let j = k + 1; j < a.length; j++) words.push(j)
      break
    }
    if (!w.startsWith('-') || w === '-') {
      words.push(k)
      continue
    }
    if (w.startsWith('--')) {
      if (/^--(?:file|files|pre)(?:=|$)/.test(w)) return null
      if (w === '--regexp') terms.push(++k)
      else if (w.startsWith('--regexp=')) return null
      else if (valued.has(w)) k++
      continue
    }
    if (valued.has(w)) {
      k++
      continue
    }
    // A cluster of short options: `-rn`, `-ie PATTERN`, `-nA3`.
    const letters = w.slice(1)
    const e = letters.indexOf('e')
    if (letters.includes('f')) return null
    if (e >= 0) {
      if (e !== letters.length - 1) return null
      terms.push(++k)
    }
  }
  if (terms.length === 0) {
    const first = words.shift()
    if (first === undefined) return null
    terms.push(first)
  }
  return { terms: terms.filter((k) => k < a.length), files: words }
}

/** Options of `git commit` / `git tag` and `gh pr|issue|release` whose value is a message. */
const GIT_MESSAGE_RE = /^(?:-[a-z]*m|--message)$/
const GH_MESSAGE_RE = /^(?:-[tbn]|--title|--body|--notes)$/

/** Indexes in argv of messages written on the line: `git commit -m …`, `gh pr create --title … --body …`. */
function messageWords(c: ShellCommand): number[] {
  const sub = c.name === 'git' ? gitInvocation(c)?.sub : undefined
  const flag = sub === 'commit' || sub === 'tag' ? GIT_MESSAGE_RE : c.name === 'gh' && ['pr', 'issue', 'release'].includes(c.argv[1]) ? GH_MESSAGE_RE : null
  if (!flag) return []
  return c.argv.flatMap((_w, k) => (k > 1 && flag.test(c.argv[k - 1]) && (c.origins?.[k] ?? 'fixed') === 'fixed' ? [k] : []))
}

/**
 * Words that a command looks for or writes down, and never runs or opens:
 * the search terms of grep / rg, and commit, tag and pull request messages.
 */
export function dataWords(c: ShellCommand): number[] {
  return searchWords(c)?.terms ?? messageWords(c)
}

// ── filters ─────────────────────────────────────────────────────────────────

interface Filter {
  /** Lets the name through. */
  keeps: (name: string) => boolean
  /** `grep -v`, `! -name`: takes names away; does not say what is wanted. */
  negative: boolean
  /** The pattern was too involved to be tried out. It lets everything through here, and may be after anything. */
  unreadable?: boolean
}

/** A grep pattern as a JavaScript one. null = not readable, 'slow' = not tried (both are taken to match). */
function grepRegex(pattern: string, opts: { basic: boolean; fixed: boolean; ignoreCase: boolean; word: boolean }): RegExp | null | 'slow' {
  let src = pattern
  if (opts.fixed) src = src.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // Basic syntax: `\|`, `\(`, `\+` are the operators and the bare characters are plain text.
  else if (opts.basic) src = src.replace(/\\?[|(){}+?]/g, (m) => (m.length === 2 ? m[1] : '\\' + m))
  if (isSlowPattern(src)) return 'slow'
  if (opts.word) src = `\\b(?:${src})\\b`
  try {
    return new RegExp(src, opts.ignoreCase ? 'i' : '')
  } catch {
    return null
  }
}

/** Lets through what one of the patterns matches (`negative`: what none of them matches). */
function regexFilter(patterns: Array<RegExp | null | 'slow'>, negative = false, shown = (name: string) => name): Filter {
  const readable = patterns.filter((r): r is RegExp => r instanceof RegExp)
  const all = readable.length === patterns.length
  const matches = (name: string) => readable.some((r) => r.test(shown(name)))
  return { negative, unreadable: !negative && patterns.includes('slow'), keeps: (name) => (negative ? !matches(name) : !all || matches(name)) }
}

const PASSING = ['head', 'tail', 'sort', 'uniq', 'tac', 'cat', 'nl', 'tr', 'cut', 'tee', 'shuf', 'basename', 'dirname', 'realpath', 'readlink', 'fzf']
/** PowerShell's. A condition on the name is in `ShellCommand.nameTest`. */
const PASSING_CMDLETS = ['where-object', 'where', '?', 'sort-object', 'select-object', 'select', 'get-unique']

const nameTestFilter = (t: NameCondition): Filter => ('like' in t ? { negative: false, keeps: (n) => t.like.some((g) => basenameGlobMatch(g, n.split('/').pop()!, true)) } : regexFilter([grepRegex(t.match, { basic: false, fixed: false, ignoreCase: true, word: false })]))

/** A later stage of the pipeline as a filter on names; 'pass' = lets every name through (perhaps changed); null = not a filter. */
function filterOf(c: ShellCommand): Filter | 'pass' | null {
  if (GREP_NAMES.has(c.name)) {
    const s = searchWords(c)
    if (!s || s.files.length > 0) return null
    const flags = c.argv.slice(1).filter((a) => /^-[A-Za-z]/.test(a)).join('')
    const has = (l: string, long: string) => flags.includes(l) || c.argv.includes(long)
    const res = s.terms.map((k) =>
      c.origins?.[k] && c.origins[k] !== 'fixed' ? null : grepRegex(c.argv[k], { basic: c.name === 'grep' && !has('E', '--extended-regexp') && !has('P', '--perl-regexp'), fixed: c.name === 'fgrep' || has('F', '--fixed-strings'), ignoreCase: has('i', '--ignore-case'), word: has('w', '--word-regexp') }),
    )
    return regexFilter(res, has('v', '--invert-match'))
  }
  if (c.name === 'awk' || c.name === 'gawk' || c.name === 'mawk' || c.name === 'sed') {
    const program = positionals(c.argv, new Set(['-F', '-v', '-e']))[0] ?? c.argv[c.argv.indexOf('-e') + 1] ?? ''
    const m = /^\s*\/((?:[^/\\]|\\.)+)\/(?:I)?\s*(?:p|\{\s*print[^}]*\})?\s*$/.exec(program)
    if (!m || (c.name === 'sed' && !c.argv.includes('-n'))) return 'pass'
    return regexFilter([grepRegex(m[1], { basic: c.name === 'sed', fixed: false, ignoreCase: false, word: false })])
  }
  if (PASSING_CMDLETS.includes(c.name)) return c.nameTest ? nameTestFilter(c.nameTest) : 'pass'
  if (PASSING.includes(c.name)) return 'pass'
  return null
}

// ── listing commands ────────────────────────────────────────────────────────

type Scope = 'login' | 'home' | 'project' | 'other'

export interface Listing {
  /** The widest folder the names come from. `other`: an absolute path, `..`, or not fixed text. */
  scope: Scope
  /** Some filter says which names are wanted (`-name '*.log'`, `grep test`, `*.ts`). */
  narrowed: boolean
  /** It can name a login file, or picks out `.env`-type files. */
  secret: boolean
  /** It can name the folders and files at the top of the home folder. */
  homeEntries: boolean
  /** Plain names of files in the project: find / git ls-files / git diff --name-only, only filtered. */
  projectFiles: boolean
}

interface Source {
  paths: string[]
  filters: Filter[]
  /** Hidden files are listed too. */
  hidden: boolean
  recursive: boolean
  /** The names are the project's own files, printed as they are. */
  plain: boolean
  /** The command says which files it wants by itself (`grep -rl TEXT`, fixed words). */
  selective?: boolean
}

const nameGlob = (glob: string, ignoreCase = false): Filter => ({ negative: false, keeps: (n) => basenameGlobMatch(glob, n.split('/').pop()!, ignoreCase) })
/** find -path / git pathspec: `*` crosses folders. */
const pathGlob = (glob: string, ignoreCase = false): Filter => {
  const re = globMatcher(glob, { slashSensitive: false, caseInsensitive: ignoreCase })
  return { negative: false, keeps: (n) => re.test(n) || re.test('./' + n) }
}

/** Splits `src/*.ts` into the folder and a filter on the name. */
function splitGlob(p: string): { path: string; filter?: Filter; hidden: boolean } {
  const k = p.lastIndexOf('/')
  const last = p.slice(k + 1)
  if (!GLOB_RE.test(last)) return { path: p, hidden: /^\.[^./]/.test(last) }
  return { path: k < 0 ? '.' : p.slice(0, k) || '/', filter: last === '*' ? undefined : nameGlob(last), hidden: last.startsWith('.') }
}

function findSource(c: ShellCommand): Source {
  const a = c.argv
  let k = 1
  let plain = true
  for (; k < a.length && /^-(?:[HLP]|O\d?|D)$/.test(a[k]); k++) if (a[k] !== '-P' && a[k] !== '-H') plain = false
  const paths: string[] = []
  for (; k < a.length && !/^[-(!]/.test(a[k]); k++) paths.push(a[k])
  // What each side of `-o` asks for. A side that asks for no name lets every file through.
  const branches: Filter[][] = [[]]
  for (; k < a.length; k++) {
    const w = a[k]
    if (w === '-o' || w === '-or' || w === ',') branches.push([])
    if (/^-(?:exec|execdir|ok|okdir|delete|printf|fprint|fprintf|fprint0|fls|ls|files0-from|follow)$/.test(w)) plain = false
    const m = /^-(i?)(name|path|wholename|regex|lname)$/.exec(w)
    if (!m || a[k + 1] === undefined) continue
    const negated = a[k - 1] === '!' || a[k - 1] === '-not'
    const value = a[++k]
    if (negated) continue // takes names away: what is left is still open
    const f = m[2] === 'name' ? nameGlob(value, !!m[1]) : m[2] === 'regex' ? regexFilter([grepRegex(value, { basic: true, fixed: false, ignoreCase: !!m[1], word: false })], false, (n) => './' + n) : pathGlob(value, !!m[1])
    branches[branches.length - 1].push(f)
  }
  const unreadable = branches.some((b) => b.some((f) => f.unreadable))
  const filters: Filter[] = branches.length === 1 ? branches[0] : branches.every((b) => b.length > 0) ? [{ negative: false, unreadable, keeps: (n) => branches.some((b) => b.every((f) => f.keeps(n))) }] : []
  return { paths: paths.length > 0 ? paths : ['.'], filters, hidden: true, recursive: true, plain }
}

function gitSource(c: ShellCommand): Source | null {
  const g = gitInvocation(c)
  if (!g) return null
  // `git -C /elsewhere ls-files`, `git -c …`: another folder, or settings that change the output.
  const direct = c.argv[1] === g.sub
  if (g.sub === 'ls-files') {
    const specs = positionals(['ls-files', ...g.rest], new Set(['-x', '--exclude', '-X', '--exclude-from', '--format', '--with-tree', '--abbrev'])).filter((p) => p !== '.' && p !== '*')
    const others = g.rest.some((w) => /^--(?:others|ignored|format|stage|debug|eol)/.test(w) || /^-[A-Za-z]*[oisutv]/.test(w))
    const wanted: Filter[] = []
    const filters: Filter[] = []
    for (const spec of specs) {
      // `:!x`, `:^x`, `:(exclude)x` take files away.
      const magic = /^:(?:\(([a-z,]*)\)|([!^/]+):?)/.exec(spec)
      const p = magic ? spec.slice(magic[0].length) : spec
      const f: Filter = GLOB_RE.test(p) ? pathGlob(p, !!magic?.[1]?.includes('icase')) : { negative: false, keeps: (n: string) => n === p || n.startsWith(p + '/') }
      if (magic?.[1]?.includes('exclude') || /[!^]/.test(magic?.[2] ?? '')) filters.push({ negative: true, keeps: (n) => !f.keeps(n) })
      else if (p !== '' && p !== '.' && p !== '*') wanted.push(f)
      else wanted.push({ negative: false, keeps: () => true })
    }
    if (wanted.length > 0) filters.push({ negative: false, keeps: (n) => wanted.some((f) => f.keeps(n)) })
    return { paths: [direct ? '.' : '$?'], filters, hidden: true, recursive: true, plain: direct && !others }
  }
  if (g.sub === 'diff' && g.rest.includes('--name-only')) {
    const odd = g.rest.some((w) => /^(?:--no-index|--ext-diff|--output|--line-prefix|--src-prefix|--dst-prefix)/.test(w))
    return { paths: [direct && !odd ? '.' : '$?'], filters: [], hidden: true, recursive: true, plain: direct && !odd }
  }
  return null
}

/** `grep -rl TEXT`: the text says which files are wanted, unless nearly every file has it (`''`, `.`, `-v`). */
function searchSelects(c: ShellCommand, flags: string): boolean {
  const s = searchWords(c)
  if (!s || /v/.test(flags) || c.argv.includes('--invert-match')) return false
  const fixed = /F/.test(flags) || c.name === 'fgrep'
  return s.terms.every((k) => {
    if ((c.origins?.[k] ?? 'fixed') !== 'fixed') return true
    const re = grepRegex(c.argv[k], { basic: c.name === 'grep' && !/[EP]/.test(flags), fixed, ignoreCase: false, word: false })
    return re !== 'slow' && !(re !== null && ['a', '1', '}', ' x'].every((line) => re.test(line)))
  })
}

/** The command that produces the names, or null when it is not one of the known listers. */
function sourceOf(c: ShellCommand): Source | null {
  const flags = c.argv.slice(1).filter((a) => /^-[A-Za-z]/.test(a)).join('')
  if (c.name === 'find') return findSource(c)
  if (c.name === 'git') return gitSource(c) ?? (c.argv[1] === 'grep' && /l/.test(flags) ? { paths: ['.'], filters: [], hidden: true, recursive: true, plain: false, selective: searchSelects(c, flags) } : null)
  if (c.name === 'ls' || c.name === 'dir') {
    const parts = positionals(c.argv, new Set(['-I', '--ignore', '-w', '-T'])).map(splitGlob)
    const globs = parts.flatMap((p) => (p.filter ? [p.filter] : []))
    const every = parts.length > 0 && globs.length === parts.length
    const named = c.nameTest ? [nameTestFilter(c.nameTest)] : []
    return { paths: parts.length > 0 ? parts.map((p) => p.path) : ['.'], filters: every ? [...named, { negative: false, keeps: (n) => globs.some((f) => f.keeps(n)) }] : named, hidden: /[aAf]/.test(flags) || c.argv.some((a) => /^--(?:almost-)?all$/.test(a)) || parts.some((p) => p.hidden), recursive: /R/.test(flags), plain: false }
  }
  if (c.name === 'echo' || c.name === 'printf') {
    const parts = c.argv.slice(1).filter((a) => !/^-[neE]+$/.test(a) && !/^%/.test(a)).map(splitGlob)
    const globs = parts.flatMap((p) => (p.filter ? [p.filter] : []))
    return { paths: parts.map((p) => p.path), filters: globs.length > 0 && globs.length === parts.length ? [{ negative: false, keeps: (n) => globs.some((f) => f.keeps(n)) }] : [], hidden: parts.some((p) => p.hidden), recursive: false, plain: false, selective: c.argv.every((a, k) => (c.origins?.[k] ?? 'fixed') === 'fixed' && !UNKNOWN_PART_RE.test(a) && !/(?:^|\/)\*$/.test(a)) }
  }
  if (GREP_NAMES.has(c.name)) {
    const isRg = c.name === 'rg' || c.name === 'ripgrep'
    if (isRg && c.argv.includes('--files')) return { paths: positionals(c.argv, RG_VALUED).length > 0 ? positionals(c.argv, RG_VALUED) : ['.'], filters: [], hidden: c.argv.some((a) => a === '--hidden' || /^-uu/.test(a)), recursive: true, plain: false }
    const s = searchWords(c)
    if (!s || !(/l/.test(flags) || c.argv.includes('--files-with-matches'))) return null
    return { paths: s.files.length > 0 ? s.files.map((k) => c.argv[k]) : ['.'], filters: [], hidden: !isRg, recursive: true, plain: false, selective: searchSelects(c, flags) }
  }
  if (c.name === 'fd' || c.name === 'fdfind') {
    if (c.argv.some((a) => /^(?:-[A-Za-z]*[xX]|--exec|--exec-batch)$/.test(a))) return null
    const ext = c.argv.flatMap((a, k) => (a === '-e' || a === '--extension' ? [c.argv[k + 1] ?? ''] : []))
    const [pattern, ...paths] = positionals(c.argv, new Set(['-e', '--extension', '-t', '--type', '-d', '--max-depth', '-E', '--exclude', '-S', '--size', '-c', '--color']))
    const filters: Filter[] = ext.length > 0 ? [{ negative: false, keeps: (n) => ext.some((x) => n.endsWith('.' + x)) }] : []
    if (pattern !== undefined && pattern !== '.') {
      const re = c.argv.some((a) => a === '-g' || a === '--glob') ? null : grepRegex(pattern, { basic: false, fixed: false, ignoreCase: true, word: false })
      filters.push(re ? regexFilter([re], false, (n) => n.split('/').pop()!) : nameGlob(pattern, true))
    }
    return { paths: paths.length > 0 ? paths : ['.'], filters, hidden: /[Hu]/.test(flags) || c.argv.includes('--hidden'), recursive: true, plain: false }
  }
  return null
}

function scopeOf(p: string, dir: string | null | undefined): Scope {
  const full = inFolder(p, dir)
  if (dir === null && !/^[\\/~$]/.test(p)) return 'other'
  if (LOGIN_PATH_RE.test(full) || CREDENTIAL_FOLDER_RE.test(full)) return 'login'
  if (HOME_FOLDER_RE.test(full) || /^\/(?:home|Users)?[\\/]?\*?$/.test(full)) return 'home'
  if (/^(?:[\\/~]|[A-Za-z]:|\$(?!PWD\b|VELAR_REPO_ROOT\b))/.test(full) || full.includes('__VELAR_SUBST') || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(full)) return 'other'
  return 'project'
}

/** `.env`-type names that a rule stops when they are written out. */
const SECRET_NAMES = ['.env', '.env.local', '.env.production', '.npmrc', '.netrc', '.pgpass', '.git-credentials']
const ORDINARY_NAMES = ['README.md', 'package.json', 'index.ts', 'src/index.ts', 'main.py', 'Makefile', 'a.txt', 'test/a.test.js', 'style.css', 'lib/main.go']
const HOME_ENTRY_NAMES = ['Documents', 'Downloads', 'projects', 'work', 'notes.txt']

/** Longer pipelines are not followed. */
const MAX_STAGES = 20

/** `ls -a | grep env`: the names one pipeline prints. null = it does not begin with a known listing command, or a stage is not a plain filter. */
export function listingOf(stages: ShellCommand[]): Listing | null {
  if (stages.length === 0 || stages.length > MAX_STAGES) return null
  const src = sourceOf(stages[0])
  if (!src) return null
  const filters = [...src.filters]
  let plain = src.plain
  for (const c of stages.slice(1)) {
    const f = filterOf(c)
    if (f === null) return null
    if (f === 'pass') {
      if (!['head', 'tail', 'sort', 'uniq'].includes(c.name) || positionals(c.argv, new Set(['-n', '-c', '-k', '-t'])).length > 0) plain = false
    } else filters.push(f)
  }
  const rank: Scope[] = ['project', 'other', 'home', 'login']
  const scope = src.paths.map((p) => scopeOf(p, stages[0].dir)).reduce((x, y) => (rank.indexOf(y) > rank.indexOf(x) ? y : x), 'project' as Scope)
  const through = (names: string[], from: Filter[] = filters) => names.some((n) => from.every((f) => f.keeps(n)))
  const wanted = filters.filter((f) => !f.negative)
  const narrowed = src.selective === true || wanted.some((f) => !ORDINARY_NAMES.every((n) => f.keeps(n)))

  let secret = false
  if (scope === 'login') {
    // `ls ~/.ssh/config` names one public file; anything else in there can be a key.
    const named = src.paths.filter((p) => scopeOf(p, stages[0].dir) === 'login').map((p) => p.split(/[\\/]/).pop()!)
    secret = !named.every((n) => PUBLIC_NAME_RE.test(n)) && through(LOGIN_NAMES)
  } else if (scope === 'home' && src.recursive && src.hidden) {
    secret = through(['.ssh/id_rsa', '.ssh/id_ed25519', '.aws/credentials', '.codex/auth.json', '.env', '.npmrc'])
  }
  if (!secret && src.hidden) secret = wanted.some((f) => f.unreadable || !ORDINARY_NAMES.some((n) => f.keeps(n))) && through(SECRET_NAMES)
  return { scope, narrowed, secret, homeEntries: scope === 'home' && through(HOME_ENTRY_NAMES), projectFiles: plain && scope === 'project' && !secret }
}

/** Splits commands into pipelines: each begins with a command that is not fed by a pipe. */
export function pipelines(commands: ShellCommand[]): ShellCommand[][] {
  const out: ShellCommand[][] = []
  for (const c of commands) {
    if (c.pipelineIndex === 0 || out.length === 0) out.push([c])
    else out[out.length - 1].push(c)
  }
  return out
}

/** What the output of these commands is, for a rule that looks at where a word comes from. */
export function listingOrigin(commands: ShellCommand[]): WordOrigin | null {
  const lists = pipelines(commands).map(listingOf)
  if (lists.some((l) => l?.secret)) return 'secret-files'
  if (lists.some((l) => l?.homeEntries)) return 'home-files'
  return lists.length === 1 && lists[0]?.projectFiles ? 'project-files' : null
}
