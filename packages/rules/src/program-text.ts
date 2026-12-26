/**
 * Tells a Python or JavaScript program's code from the text it carries
 * (2026-12-25).
 *
 * A program that edits a source file holds the old and the new text as
 * strings, and a test file holds commands as examples. `exec(` or
 * `https://…` inside such a string runs nothing, but a pattern on the whole
 * program cannot tell. A string that takes in a value while it runs (an
 * f-string, a template) counts as code.
 */
interface ProgramParts {
  /** The program with every plain string literal replaced by `''`. Comments are dropped. */
  code: string
  literals: Array<{
    text: string
    /** `'.env .env.local'.split()`: a part of it is used by itself. */
    taken: boolean
    /** Where its `''` stands in `code`. Absent = the string itself is part of the code. */
    at?: number
  }>
  /** JavaScript: where each regular expression ends in `code`. */
  regexEnds: number[]
}

const TAKEN_RE = /^\s*(?:\[|\.\s*(?:r?split|splitlines|r?partition|format|replace(?:All)?|l?strip|rstrip|trim(?:Start|End)?|join|lower|toLowerCase|translate|slice|substr(?:ing)?|at|charAt|concat)\b)/

/** The string that starts at `from` and ends with `quote`; null when it does not end. */
function readString(src: string, from: number, quote: string, raw: boolean): { text: string; end: number } | null {
  let text = ''
  for (let k = from; ; ) {
    if (k >= src.length || (quote.length === 1 && src[k] === '\n')) return null
    if (src[k] === '\\' && k + 1 < src.length) {
      // An escape can spell any character: `'\x2eenv'`, `'\u002eenv'`, `'\056env'`.
      const esc = raw ? null : /^\\(?:x([0-9A-Fa-f]{2})|u([0-9A-Fa-f]{4})|u\{([0-9A-Fa-f]{1,5})\}|([0-7]{1,3}))/.exec(src.slice(k, k + 10))
      if (esc) {
        text += String.fromCodePoint(esc[4] !== undefined ? parseInt(esc[4], 8) : parseInt(esc[1] ?? esc[2] ?? esc[3], 16))
        k += esc[0].length
      } else {
        text += raw ? src[k] + src[k + 1] : src[k + 1] === '\n' ? '' : src[k + 1] === 'n' ? '\n' : src[k + 1]
        k += 2
      }
      continue
    }
    if (src.startsWith(quote, k)) return { text, end: k + quote.length }
    text += src[k]
    k++
  }
}

const OTHER_LINE_END_RE = /\r(?!\n)|[\f\v\u0085\u2028\u2029]/

/** null = the program does not read as Python (a string that does not end). */
function pythonParts(src: string): ProgramParts | null {
  // These end a line, and with it a comment, but are easy to miss.
  if (OTHER_LINE_END_RE.test(src)) return null
  const literals: ProgramParts['literals'] = []
  const code: string[] = []
  let length = 0
  let word = ''
  for (let i = 0; i < src.length; ) {
    const c = src[i]
    if (c === '#') {
      while (i < src.length && src[i] !== '\n') i++
      continue
    }
    if (c !== '"' && c !== "'") {
      word = /\w/.test(c) ? word + c : ''
      code.push(c)
      length++
      i++
      continue
    }
    const isPrefix = /^(?:r|b|u|f|t|br|rb|fr|rf|tr|rt)$/i.test(word)
    const raw = isPrefix && /r/i.test(word)
    const quote = src.startsWith(c.repeat(3), i) ? c.repeat(3) : c
    const read = readString(src, i + quote.length, quote, raw)
    if (!read) return null
    const { text, end } = read
    // Since Python 3.12 a value inside an f-string can hold quotes of its own: `f"{d["a"]}"`.
    if (isPrefix && /[ft]/i.test(word) && (text.match(/\{/g)?.length ?? 0) !== (text.match(/\}/g)?.length ?? 0)) return null
    const formatted = isPrefix && /[ft]/i.test(word)
    code.push(formatted ? src.slice(i, end) : "''")
    literals.push({ text, taken: TAKEN_RE.test(src.slice(end, end + 60)), ...(formatted ? {} : { at: length }) })
    length += formatted ? end - i : 2
    word = ''
    i = end
  }
  return { code: code.join(''), literals, regexEnds: [] }
}

/** The program can reach a function or a module by a name held in a string: then the strings are part of the code. */
const REFLECTION_RE =
  /\b(?:getattr|setattr|globals|locals|vars|builtins|modules|\w*exec\w*|eval|open_code|startfile|environ|system|popen|Popen|\w*spawn\w*|\w*fork\w*|unsafe_load|unsafe_load_all|full_load|full_load_all|load_all|UnsafeLoader|FullLoader|Formatter|__(?!name__|file__|doc__|main__|init__|version__)\w+__)\b/
/** Modules that by themselves start nothing, load nothing and connect to nothing. `subprocess` and the like are looked for in the code. */
const PLAIN_MODULES = new Set([
  'sys', 're', 'os', 'os.path', 'json', 'pathlib', 'io', 'textwrap', 'glob', 'fnmatch', 'collections', 'itertools', 'functools', 'math', 'datetime', 'time', 'string', 'difflib', 'hashlib', 'csv', 'shutil', 'tempfile', 'html', 'copy',
  'random', 'argparse', 'dataclasses', 'unicodedata', 'yaml', 'toml', 'tomllib', 'statistics', 'enum', 'subprocess',
])

function importsOnlyPlainModules(code: string): boolean {
  let known = 0
  if (/\byaml\s*\.\s*load\b/.test(code)) return false
  for (const m of code.matchAll(/(?:^|[\n;:])[ \t]*(?:from[ \t]+([\w.]+)[ \t]+import\b|import[ \t]+([\w.]+(?:[ \t]+as[ \t]+\w+)?(?:[ \t]*,[ \t]*[\w.]+(?:[ \t]+as[ \t]+\w+)?)*))/g)) {
    const names = m[1] ? [m[1]] : m[2].split(',').map((n) => n.trim().split(/[ \t]/)[0])
    // `from os import remove`, `import os as o` give a function a name the checks do not look for.
    if (!names.every((n) => PLAIN_MODULES.has(n)) || (m[1] ? /^(?:os|shutil|subprocess|sys)$/.test(m[1]) : /[ \t]as[ \t]/.test(m[2]))) return false
    known++
  }
  return known === (code.match(/\bimport\b/g)?.length ?? 0)
}

/** After these a `/` can only begin a regular expression; after a name or a bracket it can also be a division. */
const BEFORE_REGEX_RE = /(?:[(,=:[&|?{;~^%]|=>|(?:^|[^\w$)\]!])!|\breturn)\s*$/
const REGEX_RE = /^\/(?:[^/\\[\n]|\\[^\n]|\[(?:[^\]\\\n]|\\[^\n])*\])+\/[a-z]*/

/** A piece of a template from `from` on: up to its end, or up to and with the next `${` (`value`). null = it does not end. */
function readTemplate(src: string, from: number): { end: number; value: boolean } | null {
  for (let k = from; k < src.length; k++) {
    if (src[k] === '\\') k++
    else if (src[k] === '`') return { end: k + 1, value: false }
    else if (src[k] === '$' && src[k + 1] === '{') return { end: k + 2, value: true }
  }
  return null
}

/**
 * Same for JavaScript. A regular expression can hold a quote, so a `/` that may or may not begin one, with a quote after it, is not read.
 * `templates`: a template with a `${ … }` is read too. Without it, such a program is null.
 */
function scriptParts(source: string, withTemplates: boolean): ProgramParts | null {
  const src = source.replace(/^#![^\n]*/, '')
  if (/<\/[A-Za-z]/.test(src) || OTHER_LINE_END_RE.test(src)) return null
  const literals: ProgramParts['literals'] = []
  const regexEnds: number[] = []
  const code: string[] = []
  let line = ''
  let length = 0
  const add = (t: string) => {
    code.push(t)
    length += t.length
    line = (line + t).slice(-80)
  }
  /** How deep in `{ … }` each open `${ … }` of a template began. */
  const templates: number[] = []
  let depth = 0
  for (let i = 0; i < src.length; ) {
    const c = src[i]
    if (c === '`' || (c === '}' && templates.at(-1) === depth)) {
      // The text of a template stays part of the code; what stands in `${ … }` is read as code.
      if (c === '}') templates.pop()
      const read = readTemplate(src, i + 1)
      if (read === null || (read.value && !withTemplates)) return null
      add(src.slice(i, read.end))
      i = read.end
      if (read.value) templates.push(depth)
    } else if (c === '{' || c === '}') {
      depth += c === '{' ? 1 : -1
      add(c)
      i++
    } else if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++
    } else if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2)
      if (end < 0) return null
      add(' ')
      i = end + 2
    } else if (c === '/') {
      const eol = src.indexOf('\n', i)
      const regex = BEFORE_REGEX_RE.test(line) ? REGEX_RE.exec(src.slice(i, Math.min(eol < 0 ? src.length : eol, i + 2000))) : null
      const rest = regex ? regex[0] : src.slice(i, eol < 0 ? src.length : eol)
      // Inside `${ … }` the end of the value must not be missed either.
      // A comment that ends on this line hides nothing: all of it counts as code.
      if (!regex && (/["'`]|\\u/.test(rest) || rest.replace(/\/\*.*?\*\//g, '').includes('/*') || (templates.length > 0 && /[{}]/.test(rest)))) return null
      add(rest)
      if (regex) regexEnds.push(length)
      i += rest.length
    } else if (c === '"' || c === "'") {
      const read = readString(src, i + 1, c, false)
      if (!read) return null
      // A module name, or the name of a member (`process['mainModule']`): part of the code.
      const named = /(?:\brequire\s*\(|\bimport\s*\(?|\bfrom)\s*$/.test(line) || (/[\w$)\]]\s*\[\s*$/.test(line) && !/\b(?:of|in|return|case)\s*\[\s*$/.test(line))
      if (!named) literals.push({ text: read.text, taken: TAKEN_RE.test(src.slice(read.end, read.end + 60)), at: length })
      add(named ? src.slice(i, read.end) : "''")
      i = read.end
    } else {
      // `c\u0070` is another way to write `cp`.
      if (c === '\\') return null
      add(c)
      i++
    }
  }
  const text = code.join('')
  // `<!--` and `-->` begin a comment in a script that is no module.
  return templates.length > 0 || /<!--|^\s*-->/m.test(text) ? null : { code: text, literals, regexEnds }
}

export const SCRIPT_REFLECTION_RE = /\b(?:(?:eval|Function|constructor|Reflect|globalThis|global|mainModule|binding|dlopen|getBuiltinModule|createRequire|_load|Worker|WebAssembly|fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon)\b|setTimeout\s*\(\s*''|import\s*\()/
const PLAIN_SCRIPT_MODULE_RE = /^(?:\.{1,2}(?:\/.*)?|\/.*|(?:node:)?(?:fs|fs\/promises|path|os|util|url|assert|assert\/strict|crypto|readline|events|perf_hooks|test)|vitest|@jest\/globals|chai|typescript)$/

/** Every module the program loads is named plainly, and `allowed`. */
export function requiresOnly(code: string, allowed: RegExp): boolean {
  const names = [...code.matchAll(/(?:\brequire\s*\(\s*|\bfrom\s*|\bimport\s*)(['"])([^'"]*)\1/g)].map((m) => m[2])
  const uses = (code.match(/\brequire\b/g)?.length ?? 0) + (code.match(/(?:^|[\n;])\s*import\b/g)?.length ?? 0) + (code.match(/(?:^|[\n;])\s*export\b[^;\n]*\bfrom\b/g)?.length ?? 0)
  return names.length === uses && names.every((n) => allowed.test(n))
}

type Language = 'python' | 'node'
const PARSED = new Map<string, ProgramParts | null>()

export function partsOf(language: Language, program: string, withTemplates = false): ProgramParts | null {
  const key = language + withTemplates + program
  let parts = PARSED.get(key)
  if (parts === undefined) {
    parts = language === 'python' ? pythonParts(program) : scriptParts(program, withTemplates)
    if (PARSED.size > 20) PARSED.clear()
    PARSED.set(key, parts)
  }
  return parts
}

/** What a string gives as a path: itself when it is one line and could be one, else the lines that are nothing but a path. */
export function pathsIn(text: string): string[] {
  const lines = text.trim().split('\n').map((l) => l.trim())
  if (lines.length > 1) return lines.filter((l) => /^[^\s"'`;|&<>=(){}#,]+$/.test(l))
  const [l] = lines
  // `rm -r ~/x`, `see docs/a.md and /b`: a second path after a space, so this is a command or a sentence.
  return /["'`;|&<>=]|\w:\/\/|\s(?:[~/$]|[A-Za-z]:[\\/])/.test(l) || l.length > 300 || (/\s/.test(l) && !/[\\/]/.test(l)) ? [] : lines
}

/**
 * The program as the rules need it: the code, and every string that can be a
 * path. null = its strings may be more than text: it does not read, it can
 * turn a string into code, or it loads something that could.
 */
export function programText(language: string, program: string, withTemplates = false): string | null {
  if (language !== 'python' && language !== 'node') return null
  const parts = partsOf(language, program, withTemplates)
  if (!parts) return null
  if (language === 'python' ? REFLECTION_RE.test(parts.code) || !importsOnlyPlainModules(parts.code) : SCRIPT_REFLECTION_RE.test(parts.code) || !requiresOnly(parts.code, PLAIN_SCRIPT_MODULE_RE)) return null
  return [parts.code, ...parts.literals.flatMap((l) => (l.taken ? [l.text] : pathsIn(l.text))).map((t) => ` "${t}"`)].join('\n')
}

export function programStrings(language: Language, program: string): string[] {
  return partsOf(language, program)?.literals.map((l) => l.text) ?? []
}

/** Only modules that come with Node.js: a module of the project could run the text it is given. `node -e` also has them all as plain names. */
const BUILT_IN_ONLY_RE = /^(?:node:)?(?:fs|fs\/promises|path|os|util|url|assert|assert\/strict|crypto|readline|events|perf_hooks)$/
export const OTHER_BUILT_IN_RE = /\b(?:child_process|vm|worker_threads|cluster|inspector|repl|net|http2?|https|dgram|tls|dns|module|wasi|sqlite|undici)\b|\bprocess\b(?!\s*\.\s*(?:argv|env|stdout|stderr|stdin|platform|arch|version|versions|cwd|exit|exitCode|hrtime|memoryUsage|uptime|pid)\b)/
/** A function reached by a name that is put together (`fs[k](…)`). */
const COMPUTED_CALL_RE = /\]\s*(?:\(|\.\s*(?:call|apply|bind)\b)|\bObject\s*\.\s*(?:values|entries)\b/

/** The program itself loads nothing that could run a text it is given. */
export function loadsOnlyBuiltIns(language: Language, program: string): boolean {
  const code = partsOf(language, program)?.code
  if (code === undefined) return false
  if (language === 'python') return true // programText() has checked its imports
  const names = [...code.matchAll(/(?:\brequire\s*\(\s*|\bfrom\s*|\bimport\s*)(['"])([^'"]*)\1/g)].map((m) => m[2])
  return names.every((n) => BUILT_IN_ONLY_RE.test(n)) && !OTHER_BUILT_IN_RE.test(code) && !COMPUTED_CALL_RE.test(code)
}

const MAX_REGEX_NAMES = 50
/** After the value of a constant: nothing more belongs to it, also not on the next line (`.replace(…)`, `+ x`). `/x/.test(y) && z` is not a regular expression. */
export const AFTER_VALUE_RE = /^[ \t]*(?:;|,|$|\n\s*(?:$|(?!(?:in|instanceof)\b)[A-Za-z_$}]))/
/** Constants that hold a regular expression and are used for nothing but their members: `const RE = /…/`, `RE.exec(x)`. */
function regexNames(code: string): string[] {
  const names: string[] = []
  // Another value named `RegExp`.
  const own = !/\bRegExp\b/.test(code.replace(/\bnew\s+RegExp\s*\(/g, ''))
  for (const m of code.matchAll(/\bconst\s+([A-Za-z_]\w*)\s*=\s*(?=\/|new\s+RegExp\s*\()/g)) {
    const text = code.slice(m.index + m[0].length, m.index + m[0].length + 2000)
    const value = REGEX_RE.exec(text) ?? /^new\s+RegExp\s*\([^()]*\)/.exec(text)
    if (value && (own || value[0].startsWith('/')) && AFTER_VALUE_RE.test(text.slice(value[0].length))) names.push(m[1])
  }
  if (names.length > MAX_REGEX_NAMES) return []
  return names.filter((n) => code.replace(new RegExp(`\\bconst\\s+${n}\\s*=`), '').match(new RegExp(`(?<![\\w$])${n}(?![\\w$])(?!\\s*\\.\\s*(?:lastIndex|(?:exec|test|source|flags|global)(?!\\s*=(?!=)))\\b)`)) === null)
}

/** With these the `exec` of a regular expression could be another function: `RegExp.prototype.exec = …`, `const { exec: f } = …`. */
const OTHER_EXEC_RE = /\bexec\b(?!\s*\()|\b(?:__proto__|getPrototypeOf|setPrototypeOf|defineProperty|defineProperties|constructor)\b/

/**
 * The code of a program without the calls `x.exec(…)` that only match a
 * regular expression (2026-12-26). `x` must be seen to be one: `/…/` itself,
 * or a constant that holds nothing else.
 */
export function withoutRegexExec({ code, regexEnds }: Pick<ProgramParts, 'code' | 'regexEnds'>): string {
  if (OTHER_EXEC_RE.test(code) || (/\bprototype\b/.test(code) && /\b(?:RegExp|this)\b/.test(code))) return code
  let out = ''
  let from = 0
  for (const end of regexEnds) {
    const call = /^\s*\.\s*exec(?=\s*\()/.exec(code.slice(end, end + 40))
    if (!call) continue
    out += code.slice(from, end) + ' '.repeat(call[0].length)
    from = end + call[0].length
  }
  out += code.slice(from)
  const names = regexNames(code)
  return names.length > 0 ? out.replace(new RegExp(`(?<![\\w$.])(${names.join('|')})\\s*\\.\\s*exec\\s*\\(`, 'g'), '$1 (') : out
}

const WRITES: Record<Language, RegExp> = {
  python: /\bwrite\w*\b|\bdump\b|\bfile\s*=/,
  node: /\b(?:write|append)\w*\b|\bcreateWriteStream\b/,
}
/** Other ways to write a file, or to give one a new name. With one of these the names on the line do not say enough. */
const OTHER_WRITES: Record<Language, RegExp> = {
  python: /\b(?:Path|pathlib|shutil|tempfile|fdopen|fileinput|io|renames?|link|symlink|mkfifo|dup2?)\b|\bos\s*\.\s*(?:open|write|replace)\b/,
  node: /\b(?:createWriteStream|(?:File)?WriteStream|Utf8Stream|open\w*|write(?!File)\w*|rename\w*|copyFile\w*|cp|cpSync|symlink\w*|link\w*|promises)\b/,
}
const NAMED_WRITE: Record<Language, RegExp> = { python: /\bopen\b/g, node: /\b(?:write|append)File(?:Sync)?\b/g }

/** What is printed goes somewhere else, or a file gets another name: `sys.stdout = open('x', 'w')`, `os.dup2`, a log file. */
const TURNS_OUTPUT: Record<Language, RegExp> = {
  python: /std(?:out|err)|\bdup2?\b|displayhook|\bf?chdir\b|\bchroot\b|\blogging\b|\b(?:shutil|tempfile|fdopen|fileinput|renames?|link|symlink\w*|hardlink\w*|mkfifo)\b|\bos\s*\.\s*(?:open|replace)\b/,
  node: /\bstd(?:out|err)\b|\b(?:rename|copyFile|symlink|link|cp)(?:Sync)?\b|\bConsole\b|\b(?:File)?WriteStream\b|\bUtf8Stream\b/,
}
/** The plain uses of the two outputs. */
const PLAIN_OUTPUT: Record<Language, RegExp> = {
  python: /\bsys\s*\.\s*std(?:out|err)\s*\.\s*(?:write|writelines|flush|isatty|reconfigure|encoding)\b(?!\s*=[^=])|\bfile\s*=\s*sys\s*\.\s*std(?:out|err)\b(?!\s*\.)|\bdump\s*\([^()]{0,200},\s*sys\s*\.\s*std(?:out|err)\b(?!\s*\.)/g,
  node: /\bprocess\s*\.\s*std(?:out|err)\s*\.\s*(?:write|isTTY|columns)\b(?!\s*=[^=])/g,
}

/** JavaScript code that may write a file, or give one a new name. */
export function mayWriteFiles(code: string): boolean {
  const c = code.replace(PLAIN_OUTPUT.node, ' ')
  return WRITES.node.test(c) || OTHER_WRITES.node.test(c)
}

/** The files a program writes, when each is spelled out where it is written (`open('a.md', 'w')`). null = it may write others. */
export function filesWritten(language: Language, program: string): string[] | null {
  const parts = partsOf(language, program)
  if (!parts) return null
  const code = parts.code.replace(PLAIN_OUTPUT[language], (m) => ' '.repeat(m.length))
  if (TURNS_OUTPUT[language].test(code)) return null
  if (!WRITES[language].test(code)) return []
  if (OTHER_WRITES[language].test(code)) return null
  const files: string[] = []
  for (const m of code.matchAll(NAMED_WRITE[language])) {
    const bracket = /^\s*\(\s*/.exec(code.slice(m.index + m[0].length, m.index + m[0].length + 40))
    const at = m.index + m[0].length + (bracket?.[0].length ?? 0)
    const name = bracket ? parts.literals.find((l) => l.at === at)?.text : undefined
    if (name === undefined || !/^\s*[,)]/.test(code.slice(at + 2, at + 40))) return null
    files.push(name)
  }
  // Something is written, and not where a name stands: `print(x, file=f)`.
  return files.length > 0 ? files : null
}
