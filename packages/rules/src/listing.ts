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

/** grep, and those that look into packed files with the options of grep. */
const GREP_NAMES = new Set(
  ['grep', 'rg', 'ripgrep', 'ag', 'ack', 'ack-grep', 'zipgrep', 'zstdgrep', 'ugrep', 'ggrep', 'gegrep', 'gfgrep'].concat(['', 'z', 'bz', 'xz', 'lz'].flatMap((p) => [`${p}grep`, `${p}egrep`, `${p}fgrep`])),
)
const GREP_VALUED = new Set(['-A', '-B', '-C', '-m', '-d', '-D', '--after-context', '--before-context', '--context', '--max-count', '--include', '--exclude', '--exclude-dir', '--label', '--binary-files', '--directories', '--devices'])
const RG_VALUED = new Set(['-A', '-B', '-C', '-m', '-g', '-t', '-T', '-j', '-M', '-E', '-r', '-d', '--after-context', '--before-context', '--context', '--max-count', '--glob', '--iglob', '--type', '--type-not', '--threads', '--max-columns', '--encoding', '--replace', '--max-depth', '--sort', '--sortr', '--max-filesize', '--color', '--colors', '--engine'])

const AG_VALUED = new Set(['-A', '-B', '-C', '-G', '-m', '-p', '-W', '--after', '--before', '--context', '--file-search-regex', '--ignore', '--ignore-dir', '--ignore-directory', '--ignore-file', '--max-count', '--path-to-ignore', '--depth', '--width', '--type', '--after-context', '--before-context'])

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
  const isAg = c.name === 'ag' || c.name.startsWith('ack')
  const valued = isRg ? RG_VALUED : isAg ? AG_VALUED : GREP_VALUED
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
      // `--pager` starts a program.
      if (/^--(?:file|files|pre|pager|output|match)(?:=|$)/.test(w)) return null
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
    const e = isAg ? -1 : letters.indexOf('e')
    if (letters.includes('f') || (isAg && letters.includes('g'))) return null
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

/** Options of `git commit`, `tag`, `merge`, `notes`, `stash` and `gh pr|issue|release` whose value is a message or something to look for. `joined`: in one word with it. */
const GIT_MESSAGE = { flag: /^(?:-[a-z]*m|--message)$/, joined: /^(?:--message=|-a?m)[^]/ }
const GH_MESSAGE = { flag: /^(?:-[tbnS]|--title|--body|--notes|--search)$/, joined: /^--(?:title|body|notes|search)=[^]/ }
const JOURNAL_SEARCH = { flag: /^(?:-g|--grep)$/, joined: /^--grep=[^]/ }

const isFixedWord = (c: ShellCommand, k: number): boolean => (c.origins?.[k] ?? 'fixed') === 'fixed'

/** Indexes in argv of messages written on the line: `git commit -m …`, `gh pr create --title … --body …`; and of what `journalctl --grep` and `gh pr list --search` look for. */
function messageWords(c: ShellCommand): number[] {
  const sub = c.name === 'git' ? gitInvocation(c)?.sub : undefined
  const option =
    sub !== undefined && ['commit', 'tag', 'merge', 'notes', 'stash'].includes(sub)
      ? GIT_MESSAGE
      : c.name === 'gh' && ['pr', 'issue', 'release'].includes(c.argv[1])
        ? GH_MESSAGE
        : c.name === 'journalctl'
          ? JOURNAL_SEARCH
          : null
  if (!option) return []
  return c.argv.flatMap((w, k) => (k > 0 && ((k > 1 && option.flag.test(c.argv[k - 1])) || option.joined.test(w)) && isFixedWord(c, k) ? [k] : []))
}

/** Options of test runners that pick the tests whose name fits a text, from the documentation of each (2026-12-29). */
const PICKS_TESTS: Record<string, string> = {
  vitest: '-t|--testNamePattern|--test-name-pattern',
  jest: '-t|--testNamePattern',
  'bun test': '-t|--test-name-pattern',
  playwright: '-g|--grep|-G|--grep-invert',
  mocha: '-g|--grep|-f|--fgrep',
  pytest: '-k',
  'go test': '-run|--run|-skip|--skip|-bench|--bench',
  'dotnet test': '--filter',
  rspec: '-e|--example',
  phpunit: '--filter',
  node: '--test-name-pattern|--test-skip-pattern',
  // `pnpm test -- -t "…"`: which of them the script starts is not on the line.
  script: '-t|--testNamePattern|--test-name-pattern|-g|--grep',
}
const RUNNER_VALUED = new Set(['-p', '--package', '-F', '--filter', '-C', '--dir', '--cwd', '--prefix', '-w', '--workspace'])

/** `vitest -t "rm -rf / is stopped"`, `pnpm exec jest --testNamePattern="…"`, `npm test -- -t "…"`: the names of tests. */
function testNames(c: ShellCommand): number[] {
  const a = c.argv
  let k = 0
  let tool = c.name
  const viaRunner = /^(?:npx|pnpx|bunx|npm|pnpm|yarn|bun)$/.test(c.name)
  if (viaRunner) {
    const next = () => {
      while (a[++k]?.startsWith('-')) if (RUNNER_VALUED.has(a[k]) && !(c.name === 'pnpm' && a[k] === '-w')) k++
    }
    next()
    if (c.name === 'yarn' && a[k] === 'workspace') {
      k++
      next()
    }
    while (/^(?:exec|dlx|x|run|run-script)$/.test(a[k] ?? '')) next()
    tool = (a[k] ?? '').replace(/(?<=.)@[^/]*$/, '')
    if (/^(?:t|test)(?:[:.-][\w:.-]+)?$/.test(tool)) tool = c.name === 'bun' && tool === 'test' ? 'bun test' : 'script'
  } else if (tool === 'go' || tool === 'dotnet') tool = `${tool} ${a[++k] ?? ''}`
  else if (/^python[0-9.]*$/.test(tool) && a[1] === '-m') tool = a[(k = 2)] ?? ''
  else if (/^(?:uv|poetry|pipenv|pdm|hatch)$/.test(tool) && a[1] === 'run') tool = a[(k = 2)] ?? ''
  else if (tool === 'bundle' && a[1] === 'exec') tool = a[(k = 2)] ?? ''
  const names = Object.prototype.hasOwnProperty.call(PICKS_TESTS, tool) ? PICKS_TESTS[tool] : undefined
  if (!names) return []
  const flag = new RegExp(`^(?:${names})$`)
  const joined = new RegExp(`^(?:${names})=[^]`)
  // A runner may hand the words to a shell once more: `$(…)` would then be run.
  const isText = (w: string) => !viaRunner || !/`|\$[({\w]/.test(w)
  return a.flatMap((w, n) => (n > k && ((n > k + 1 && flag.test(a[n - 1])) || joined.test(w)) && isFixedWord(c, n) && isText(w) ? [n] : []))
}

/** What other tools look for: `less +/WORD`, `findstr /s "WORD" *.md`, `gh search code WORD`. */
function soughtWords(c: ShellCommand): number[] {
  const some = (test: (w: string, k: number) => boolean) => c.argv.flatMap((w, k) => (k > 0 && isFixedWord(c, k) && test(w, k) ? [k] : []))
  switch (c.name) {
    case 'less':
    case 'more':
      // After a line break, less would take the rest for its own commands (`!…` starts a program).
      // eslint-disable-next-line no-control-regex
      return some((w) => /^\+\/[^\x00-\x1f]+$/.test(w))
    case 'gh':
      return c.argv[1] === 'search' ? some((w, k) => k > 2 && !w.startsWith('-')) : []
    case 'findstr': {
      if (c.argv.some((w) => /^\/[gG]:/.test(w))) return []
      const named = some((w) => /^\/[cC]:/.test(w))
      const first = c.argv.findIndex((w, k) => k > 0 && !w.startsWith('/'))
      return named.length > 0 || first < 0 || !isFixedWord(c, first) ? named : [first]
    }
    default:
      return testNames(c)
  }
}

/**
 * Words that a command looks for or writes down, and never runs or opens:
 * the search terms of grep / rg and the like, the names by which a test runner
 * picks tests, and commit, tag and pull request messages.
 */
export function dataWords(c: ShellCommand): number[] {
  const terms = searchWords(c)?.terms ?? messageWords(c)
  return terms.length > 0 ? terms : soughtWords(c)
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
  /** The folders and files it was pointed at, and the folder it ran in. */
  from: { paths: string[]; dir: string | null | undefined }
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
  return { scope, narrowed, secret, from: { paths: src.paths, dir: stages[0].dir }, homeEntries: scope === 'home' && through(HOME_ENTRY_NAMES), projectFiles: plain && scope === 'project' && !secret }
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

const WC_RE = /^-[lwcmL]$|^--(?:lines|words|bytes|chars|max-line-length)$/
const GREP_NUMBERED_RE = /^-(?=[A-Za-z]*n)[niEFGPwxvsa]+$/
const GREP_PLAIN_RE = /^(?:-[niEFGPwxvsao]+|-m\d*|--max-count=\d+|--(?:line-number|ignore-case|extended-regexp|fixed-strings|perl-regexp|word-regexp|line-regexp|invert-match|no-messages))$/

/**
 * The output is a number, or one number on each line: `wc -l < a`,
 * `grep -c x a`, `grep -n x a | head -1 | cut -d: -f1`. It can be no option,
 * no path out of a folder and no command.
 */
export function printsNumber(commands: ShellCommand[]): boolean {
  if (commands.length === 0 || commands.length > 5 || pipelines(commands).length !== 1) return false
  if (commands.some((c) => c.argsFromStdin || c.origins?.some((o) => o !== 'fixed' && o !== 'variable'))) return false
  const last = commands[commands.length - 1]
  const a = last.argv.slice(1)
  const piped = commands.length > 1
  if (last.name === 'wc') return a.length > 0 && a.every((w) => WC_RE.test(w)) && a.length === 1 && (piped || last.stdinFile !== undefined)
  if (!piped) {
    if (last.name === 'nproc') return a.length === 0
    if (last.name === 'date') return a.length === 1 && /^\+(?:%[sYmdHMSjuN])+$/.test(a[0])
    if (last.name === 'id') return a.length === 1 && /^-[ug]$/.test(a[0])
    if (last.name === 'git') return a[0] === 'rev-list' && a.includes('--count') && !a.some((w) => /^--(?:left-right|cherry)/.test(w))
  }
  const grepOnOneFile = (c: ShellCommand, option: RegExp, first: boolean) => {
    if (!/^[ef]?grep$/.test(c.name)) return false
    const own = c.argv.slice(1)
    // `grep pattern file -n`: the options may stand behind.
    const last = own.findIndex((w, k) => k > 0 && own.slice(k).every((o) => option.test(o)))
    const words = last > 0 && !own.slice(0, last).some((w) => /^-[em]?$|^--$/.test(w)) ? [...own.slice(last), ...own.slice(0, last)] : own
    const at = words.findIndex((w) => !w.startsWith('-'))
    // `-m 1`
    const valued = at > 0 && words[at - 1] === '-m' && /^\d+$/.test(words[at]) ? 1 : 0
    if (at < 0 || !words.slice(0, at).every((w) => option.test(w))) return false
    const files = words.slice(at + valued + 1)
    return files.length === (first && c.stdinFile === undefined ? 1 : 0) && files.every((f) => !/[*?[{]|^-/.test(f))
  }
  if (grepOnOneFile(last, /^(?:-[a-zA-Z]*c[a-zA-Z]*|--count|-[niEFGPwxvsa]+)$/, !piped)) return last.argv.some((w) => /^(?:-[niEFGPwxvsa]*c[niEFGPwxvsa]*|--count)$/.test(w))
  // `grep -n pattern file | cut -d: -f1`, also with head, tail and sort between them.
  if (last.name !== 'cut' || !/^-d ?:$/.test(a.slice(0, a.length > 2 ? 2 : 1).join(' ')) || !/^-f ?1$/.test(a.slice(a.length > 2 ? 2 : 1).join(' '))) return false
  const [from, ...between] = commands.slice(0, -1)
  return (
    from !== undefined &&
    from.argv.some((w) => GREP_NUMBERED_RE.test(w) || w === '--line-number') &&
    grepOnOneFile(from, GREP_PLAIN_RE, true) &&
    between.every((c) => ['head', 'tail', 'sort'].includes(c.name) && c.argv.slice(1).every((w) => /^-(?:n|n?\d+|r|rn|nr)$|^\d+$/.test(w)))
  )
}

/** What the output of these commands is, for a rule that looks at where a word comes from. */
export function listingOrigin(commands: ShellCommand[]): WordOrigin | null {
  const lists = pipelines(commands).map(listingOf)
  if (lists.some((l) => l?.secret)) return 'secret-files'
  if (lists.some((l) => l?.homeEntries)) return 'home-files'
  return lists.length === 1 && lists[0]?.projectFiles ? 'project-files' : printsNumber(commands) ? 'number' : null
}
