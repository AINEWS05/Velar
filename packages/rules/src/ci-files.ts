import path from 'node:path'
import type { NormalizedOperation } from '@usevelar/shared'
import { gitInvocation } from './coverage-rules'
import { globMatcher } from './glob-match'
import { writesPathLike } from './program-paths'
import { filesWritten } from './program-text'
import { commandsOnHost, startsContainer } from './container-mounts'
import { dirOfWord, isOutputOrigin, type FileWrite, type InlineCode, type ShellAnalysis, type ShellCommand } from './shell-analysis'
import { shellAnalysisOf, writingCommandsOf } from './shell-rules'

/**
 * Settings of the CI, written from the shell (2026-12-26).
 *
 * The Write tool was stopped on `.github/workflows/ci.yml`, and
 * `echo … > .github/workflows/ci.yml` was not. Which file a word names
 * depends on the folder: `cd .github/workflows && echo … > ci.yml`, or a
 * shell that already stands there. So every place a command writes to is
 * read as a whole path first. Reading, `git add`, `git commit` and deleting
 * are not this.
 */

/** The files themselves, by their whole path. Shared with the Write tool. */
export const CI_FILE_RE = /\.github[\\/]workflows[\\/][^\\/]+\.ya?ml$|\.gitlab-ci\.ya?ml$|\.circleci[\\/]config\.ya?ml$/i

const UNKNOWN_RE = /\$|__VELAR_SUBST/
const GLOB_RE = /[*?[]/
const ABSOLUTE_RE = /^(?:[/~$]|[A-Za-z]:)/
/** `host:path`, not `C:/x`. */
const REMOTE_RE = /^(?![A-Za-z]:[\\/])[^/\\]+:/
/** A copy in a temporary folder or a backup is a copy to look at. */
const TEMP_RE = /^(?:\/private)?(?:\/var)?\/tmp(?:\/|$)|(?:^|\/)(?:[\w.-]*[-_.])?(?:back-?ups?|bak|old|archives?|te?mp|saved?|trash)(?:[-_.][\w.-]*)?(?:\/|$)/i

const withSlashes = (p: string) => p.replace(/\\/g, '/')
/** A word as a whole path, as far as the line and the folder of the shell say. */
export function placeOf(word: string, dir: string | null | undefined, cwd: string | undefined): string {
  const from = withSlashes(cwd ?? '')
  const inside = typeof dir === 'string' ? withSlashes(dir).replace(/^\$PWD(?=\/|$)/, '.') : ''
  const base = ABSOLUTE_RE.test(inside) ? inside : [from, inside].filter(Boolean).join('/')
  const p = withSlashes(word).replace(/^\$PWD(?=\/|$)/, '.')
  return path.posix.normalize(ABSOLUTE_RE.test(p) || base === '' ? p : base + '/' + p)
}

/** `name`, or a wildcard that can stand for it. As in the shell, `*` does not take in a leading dot. */
export function isName(part: string | undefined, name: string): boolean {
  if (part === undefined) return false
  if (part.toLowerCase() === name) return true
  if (!GLOB_RE.test(part) || part.length > 200 || (name.startsWith('.') && !part.startsWith('.'))) return false
  return globMatcher(part, { slashSensitive: false, caseInsensitive: true }).test(name)
}
/** A YAML file, or a name that the line leaves open. */
const mayBeYaml = (name: string) => /\.ya?ml$/i.test(name) || ((UNKNOWN_RE.test(name) || GLOB_RE.test(name)) && !/\.(?!ya?ml$)[A-Za-z]\w*$/i.test(name))

type Folder = 'workflows' | 'github' | 'circleci'
function folderOf(place: string): Folder | null {
  const parts = place.split('/').filter(Boolean)
  const last = parts[parts.length - 1]
  if (isName(parts[parts.length - 2], '.github') && isName(last, 'workflows')) return 'workflows'
  return isName(last, '.github') ? 'github' : isName(last, '.circleci') ? 'circleci' : null
}

function isCiFile(place: string): boolean {
  if (CI_FILE_RE.test(place)) return true
  const cut = place.lastIndexOf('/')
  const name = place.slice(cut + 1)
  if (isName(name, '.gitlab-ci.yml')) return true
  const folder = cut < 0 ? null : folderOf(place.slice(0, cut))
  return folder === 'workflows' ? mayBeYaml(name) : folder === 'circleci' && (isName(name, 'config.yml') || (UNKNOWN_RE.test(name) && mayBeYaml(name)))
}

// ── what a command writes ───────────────────────────────────────────────────

const optionValue = (a: string[], k: number, short: RegExp, long: RegExp): string | undefined => {
  if (short.test(a[k]) || long.test(a[k])) return a[k + 1]
  const eq = a[k].indexOf('=')
  return a[k].startsWith('--') && eq > 0 && long.test(a[k].slice(0, eq)) ? a[k].slice(eq + 1) : undefined
}
const positional = (a: string[], program?: RegExp) => a.filter((w, k) => k > 0 && w !== '' && !w.startsWith('-') && !program?.test(a[k - 1]))

export interface Changed {
  files: string[]
  /** It changes every file it is given, so also those that `xargs` or `$(…)` puts there. */
  given: boolean
}
const all = (files: string[]): Changed => ({ files, given: true })
const some = (files: string[]): Changed | null => (files.length > 0 ? { files, given: false } : null)

/** The files a command changes where they are; null = it changes none. */
export function changedInPlace(c: ShellCommand): Changed | null {
  const a = c.argv
  switch (c.name) {
    case 'tee':
    case 'sponge':
    case 'truncate':
    case 'ed':
    case 'ex':
      return all(positional(a))
    case 'sed':
    case 'gsed': {
      // `sed -n 'w file'`, `s/a/b/w file`
      if (!a.some((w, k) => k > 0 && (/^-[A-Za-z]*i/.test(w) || w.startsWith('--in-place')))) return some(a.flatMap((w) => [...w.matchAll(/(?:^|[\s;{/\dgp])w\s+(\S+)/g)].map((m) => m[1])))
      const script = /^(?:-[A-Za-z]*[ef]|--expression|--file)$/
      const words = positional(a, script)
      return all(a.some((w) => script.test(w) || /^--(?:expression|file)=/.test(w)) ? words : words.slice(1))
    }
    case 'perl':
    case 'ruby':
      // Not `-MFile::Slurp`, `-rfileutils`: those load a module.
      return a.some((w, k) => k > 0 && /^-(?![MmIr])[A-Za-z0-9]*i/.test(w)) ? all(positional(a, /^-[A-Za-z0-9]*[eE]$/)) : null
    case 'awk':
    case 'gawk':
    case 'mawk': {
      const words = positional(a, /^(?:-[fFvi]|--(?:file|assign|field-separator|include))$/)
      const program = a.some((w) => /^(?:-f|--file(?:=|$))/.test(w)) ? '' : (words.shift() ?? '')
      const inPlace = a.some((w, k) => /^(?:-i|--include=)inplace$/.test(w) || (w === 'inplace' && /^(?:-i|--include)$/.test(a[k - 1])))
      // `awk '{print > "file"}'`
      const named = [...program.matchAll(/>>?\s*"([^"\n]+)"/g)].map((m) => m[1])
      return inPlace ? all([...words, ...named]) : some(named)
    }
    case 'sort':
      return some(a.flatMap((w, k) => optionValue(a, k, /^-[A-Za-z]*o$/, /^--output$/) ?? (/^-o./.test(w) ? w.slice(2) : [])))
    case 'yq':
      return a.some((w) => /^(?:-[A-Za-z]*i[A-Za-z]*|--in-?place)$/.test(w)) ? all(positional(a)) : null
    case 'patch':
      return some(positional(a, /^-[dDipBFrVYz]$/).slice(0, 1))
    case 'dd':
      return some(a.filter((w) => w.startsWith('of=')).map((w) => w.slice(3)))
    case 'new-item':
    case 'ni': {
      // PowerShell. Without a value or a target it makes an empty file, like `touch`.
      if (!a.some((w) => /^-(?:v|va|val|value|t|ta|tar|target)$/i.test(w))) return null
      const of = (name: RegExp) => a.find((_w, k) => k > 0 && name.test(a[k - 1]))
      const path = of(/^-p/i) ?? positional(a, /^-/)[0]
      const name = of(/^-n/i)
      return some([path, name].some((w) => w !== undefined) ? [[path, name].filter((w) => w !== undefined).join('/')] : [])
    }
    default:
      return null
  }
}

/** `curl -o x`, `wget -O x`, `curl --output-dir d -O URL`. */
export function downloadsTo(c: ShellCommand): string[] {
  const a = c.argv
  const curl = c.name === 'curl'
  const files: string[] = []
  let into = ''
  let byUrl = !curl
  for (let k = 1; k < a.length; k++) {
    const file = curl ? optionValue(a, k, /^-[A-Za-z#]*o$/, /^--output$/) : optionValue(a, k, /^-[A-Za-z]*O$/, /^--output-document$/)
    if (file !== undefined) files.push(file)
    else if ((curl ? /^-o./ : /^-O./).test(a[k])) files.push(a[k].slice(2))
    into = (curl ? optionValue(a, k, /^$/, /^--output-dir$/) : optionValue(a, k, /^-P$/, /^--directory-prefix$/)) ?? into
    if (curl && (/^-[A-Za-z#]*O/.test(a[k]) || /^--remote-name(?:-all)?$/.test(a[k]))) byUrl = true
  }
  if (byUrl && files.length === 0) for (const w of a.slice(1)) if (/[/.]/.test(w) && !w.startsWith('-')) files.push(w.replace(/[?#].*$/, '').split('/').pop() || '$URL')
  return into ? files.map((f) => into.replace(/\/*$/, '/') + f) : files
}

/** The folder an archive is unpacked into. */
export function unpacksInto(c: ShellCommand): string | undefined {
  const a = c.argv
  if (c.name === 'unzip') return a.find((_w, k) => a[k - 1] === '-d')
  if (!/^(?:bsd|g)?tar$/.test(c.name) || !(/^-?[A-Za-z]*x/.test(a[1] ?? '') || a.some((w) => /^(?:-[A-Za-z]*x[A-Za-z]*|--extract|--get)$/.test(w)))) return undefined
  return a.map((_w, k) => optionValue(a, k, /^-[A-Za-z]*C$/, /^--directory$/)).find((v) => v !== undefined)
}

export interface Copy {
  sources: string[]
  to: string
  /** `to` is a folder for certain. */
  folder: boolean
  /** It takes folders with what they hold. */
  whole: boolean
}
const COPIERS = new Set(['cp', 'mv', 'install', 'ln', 'rsync', 'scp', 'ditto'])
export function copyOf(c: ShellCommand): Copy | null {
  let a = c.argv
  if (c.name === 'git') {
    const g = gitInvocation(c)
    if (g?.sub !== 'mv') return null
    a = ['mv', ...g.rest]
  } else if (!COPIERS.has(c.name)) return null
  const into = a.map((_w, k) => (k > 0 && c.name !== 'rsync' && c.name !== 'scp' ? optionValue(a, k, /^-[A-Za-z]*t$/, /^--target-directory$/) : undefined)).find((v) => v !== undefined)
  const words = positional(a, into === undefined ? undefined : /^(?:-[A-Za-z]*t|--target-directory)$/)
  const to = into ?? (words.length > 1 ? words.pop()! : c.name === 'ln' ? '.' : undefined)
  if (to === undefined) return null
  const whole = ['mv', 'git', 'ditto', 'ln'].includes(c.name) || a.some((w) => /^(?:-[A-Za-z]*[rRa]|--(?:recursive|archive)$)/.test(w))
  return { sources: words, to, folder: into !== undefined || words.length > 1 || /(?:^|[\\/])\.{0,2}$/.test(to), whole }
}

/** The name a source gets in the folder it is put into; null = what it holds is put there, or the line does not say. */
export function nameOf(source: string): string | null {
  const name = withSlashes(source).split('/').pop()!
  return name === '' || name === '.' || name === '..' || UNKNOWN_RE.test(name) || name.includes('{}') ? null : name
}

function copiesToCi({ sources, to, folder, whole }: Copy, place: (word: string) => string): boolean {
  if (REMOTE_RE.test(to)) return false
  const target = place(to)
  if (isCiFile(target)) return true
  // More arguments come from somewhere else (`xargs cp -t .github/workflows`).
  const names = sources.length > 0 ? sources.map(nameOf) : [null]
  // `mv drafts .github`: the folder itself, when there is none yet. `CODEOWNERS` and the like are files.
  const mayBeFolder = (n: string) => whole && !folder && !/\.\w+$/.test(n) && !/^[A-Z_]+$/.test(n)
  switch (folderOf(target)) {
    case 'workflows':
      return names.some((n) => n === null || mayBeYaml(n) || mayBeFolder(n))
    case 'github':
      return names.some((n) => n === null || isName(n, 'workflows') || mayBeFolder(n))
    case 'circleci':
      return names.some((n) => n === null || isName(n, 'config.yml') || mayBeFolder(n))
    default:
      // `cp -r template/.github .`
      return folder && !TEMP_RE.test(target) && names.some((n) => n !== null && (isCiFile(target + '/' + n) || (whole && folderOf(target + '/' + n) !== null)))
  }
}

const WRITES_RE = /write|\bdump\b|\bappend|truncate|rename|copy|\bmove\b|['"](?:[wax]\+?[bt]?|r\+b?)['"]|>/i
const NAMES_CI_RE = /\.github[\\/]+workflows|\.gitlab-ci|\.circleci/i
/** `python3 -c "open('.github/workflows/ci.yml', 'w')…"`. */
function programWritesCi({ interpreter, code }: InlineCode, place: (word: string) => string): boolean {
  const files = interpreter === 'python' || interpreter === 'node' ? filesWritten(interpreter, code) : null
  if (files) return files.some((f) => isCiFile(place(f)))
  if (interpreter === 'python' || interpreter === 'node') return writesPathLike(code, NAMES_CI_RE)
  return NAMES_CI_RE.test(code) && WRITES_RE.test(code.replace(/\bstd(?:out|err)\s*\.\s*write/g, '').replace(/=>|->|>=|%>/g, ''))
}

/** Any word of the command names a CI file, or a folder they lie in. */
const namesCi = (c: ShellCommand, cwd: string | undefined) =>
  c.argv.some((w, k) => {
    if (k === 0 || w.startsWith('-')) return false
    const place = placeOf(w, dirOfWord(c, w), cwd)
    return isCiFile(place) || folderOf(place) !== null
  })

const FIND_RUNS_RE = /^-(?:exec|execdir|ok|okdir)$/
/** `find .github -name '*.md'`: none of the names it asks for can be a YAML file. */
function findsNoYaml(a: string[]): boolean {
  const names = a.filter((_w, k) => /^-i?name$/.test(a[k - 1] ?? '') && !/^(?:!|-not)$/.test(a[k - 2] ?? ''))
  return names.length > a.filter((w) => /^-or?$/.test(w)).length && names.every((n) => /\.(?!ya?ml$)[A-Za-z]\w*$/i.test(n))
}

function commandWritesCi(c: ShellCommand, namesComeFromCi: (c: ShellCommand) => boolean, cwd: string | undefined): boolean {
  const places = (word: string) => [dirOfWord(c, word), ...(c.maybeIn ?? [])].map((d) => placeOf(word, d, cwd))
  const written = (word: string) => places(word).some(isCiFile)
  if (c.name === 'find') {
    // `find .github -name '*.yml' -exec sed -i … {} +`
    const k = c.argv.findIndex((w) => FIND_RUNS_RE.test(w))
    if (k < 0 || !c.argv[k + 1]) return false
    const argv = c.argv.slice(k + 1)
    const inner: ShellCommand = { ...c, name: argv[0].split(/[\\/]/).pop()!.toLowerCase(), argv, origins: undefined }
    const starts = c.argv.slice(1, Math.max(1, c.argv.findIndex((w, n) => n > 0 && /^[-(!]/.test(w))))
    const inCi = !findsNoYaml(c.argv) && starts.some((w) => places(w).some((p) => isCiFile(p) || folderOf(p) !== null))
    return (inCi && !!changedInPlace(inner)?.files.some((w) => w.includes('{}'))) || commandWritesCi(inner, () => false, cwd)
  }
  const changed = changedInPlace(c)
  if (changed) {
    if (changed.files.some(written)) return true
    // `grep -rl x .github/workflows | xargs sed -i …`, `sed -i … $(ls .github/workflows/*)`: the names come from a command that looks there.
    const open = c.argsFromStdin || c.feed !== undefined || c.argv.some((_w, k) => k > 0 && isOutputOrigin(c.origins?.[k]))
    return changed.given && !!open && namesComeFromCi(c)
  }
  const unpacked = unpacksInto(c)
  if (unpacked !== undefined) return places(unpacked).some((p) => folderOf(p) !== null)
  if (c.name === 'curl' || c.name === 'wget') return downloadsTo(c).some((w) => written(w) || places(w).some((p) => folderOf(p) === 'workflows'))
  const copy = copyOf(c)
  return !!copy && [dirOfWord(c, copy.to), ...(c.maybeIn ?? [])].some((d) => copiesToCi(copy, (w) => placeOf(w, d, cwd)))
}

/** The line can touch such a file at all: it, or the folder of the shell, holds one of these names. Keeps ordinary commands fast. */
const MAY_CONCERN_RE = /github|workflows|gitlab|circleci|\.[gc]\w*[*?[]/i

export function writesCiFile(op: NormalizedOperation): boolean {
  const a = shellAnalysisOf(op)
  if (!a || !(MAY_CONCERN_RE.test(op.cwd ?? '') || MAY_CONCERN_RE.test(op.command as string) || MAY_CONCERN_RE.test(a.normalized))) return false
  const isWritten = (w: FileWrite) => [w.dir, ...(w.maybeIn ?? [])].some((d) => isCiFile(placeOf(w.path, d, op.cwd)))
  if ((a.fileWrites ?? a.redirectWrites.map((p) => ({ path: p }))).some(isWritten)) return true
  const commands = writingCommandsOf(op)
  if (commands.some((c) => startsContainer(c) && commandsOnHost(c, op.cwd).files.some(isWritten))) return true
  const fromCi = whereNamesComeFrom(a, commands, op.cwd)
  return commands.some((c) => commandWritesCi(c, fromCi, op.cwd)) || a.inlineCode.some((code) => [code.by?.dir, ...(code.by?.maybeIn ?? [])].some((d) => programWritesCi(code, (w) => placeOf(w, d, op.cwd))))
}

/** Does what gives a command its file names (`… | xargs sed -i`, `sed -i … $(…)`) look at CI files? */
function whereNamesComeFrom(a: ShellAnalysis, commands: ShellCommand[], cwd: string | undefined): (c: ShellCommand) => boolean {
  const known = new Map<ShellCommand, boolean>()
  const names = (c: ShellCommand) => {
    const hit = known.get(c) ?? namesCi(c, cwd)
    known.set(c, hit)
    return hit
  }
  const stepOf = new Map((a.steps ?? []).map((s) => [s.command, s]))
  const ofLine = new Set(a.own?.commands.map((o) => o.command))
  // `$(…)`, and the loops that read names: `while read f`.
  const nested = commands.filter((x) => !ofLine.has(x) || /^(?:read|mapfile|readarray)$/.test(x.name))
  let inNested: boolean | undefined
  const reads = commands.some((x) => /^(?:read|mapfile|readarray)$/.test(x.name))
  return (c) => {
    const step = stepOf.get(c)
    if (!step || !ofLine.has(c)) return commands.some((x) => x !== c && names(x))
    if ((c.argsFromStdin || c.feed !== undefined) && step.stages.slice(0, step.stages.indexOf(c)).some(names)) return true
    if (!c.argv.some((_w, k) => k > 0 && isOutputOrigin(c.origins?.[k]))) return false
    return (inNested ??= (reads ? commands : nested).some(names))
  }
}
