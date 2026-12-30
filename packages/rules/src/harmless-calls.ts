import { isLooking } from './data-text'
import { OTHER_BUILT_IN_RE, partsOf, requiresOnly, SCRIPT_REFLECTION_RE } from './program-text'
import { analyzeShellCommand } from './shell-analysis'
import { startsIn } from './spawn-text'
import { Reader, UNKNOWN, type Value } from './value-reader'

/**
 * Calls in a program on the command line that share their names with dangerous
 * ones and do no harm (2026-12-29):
 *
 *   subprocess.run(['git', 'ls-files'], capture_output=True)   it only looks
 *   fetch('http://localhost:3000/api/health')                  its own computer
 *   d = tempfile.mkdtemp() … shutil.rmtree(d)                  a folder it made
 *   os.remove('a.txt'), fs.unlinkSync('a.txt')                 one file, by name
 *
 * Each function answers for the whole program: every start, every connection,
 * every delete in it has to be one of these. A name that is used in any other
 * way (`run = subprocess.run`) means no.
 */

type Language = 'python' | 'node'

// ── starts that only look ───────────────────────────────────────────────────

const PYTHON_START_RE = /(?<![\w.])subprocess\s*\.\s*(?:run|check_output)\s*\(/g
const PYTHON_VALUES_RE = /(?<![\w.])subprocess\s*\.\s*(?:PIPE|DEVNULL|STDOUT|CalledProcessError|TimeoutExpired|SubprocessError)\b/g
/** `import a, b.c`; not `import a as b`, which gives it another name. */
const PYTHON_IMPORT_RE = /(?:^|[\n;])[ \t]*import[ \t]+(?![^\n;]*\bas\b)[\w., \t]+/g
const PLAIN_MODULE_RE = /^(?:node:)?(?:child_process|fs|path|os|util|url|assert|assert\/strict|crypto|perf_hooks)$/
/** Options that say how the output is read, and where the command starts. */
const PYTHON_OPTION_RE = /^(?:capture_output|text|check|encoding|errors|timeout|cwd|stdout|stderr|universal_newlines)\s*=/
const NODE_OPTION_RE = /^(?:encoding|cwd|timeout|maxBuffer|windowsHide|stdio)\s*(?::|$)/

/** The variables of the program are only read. A start gets them: `os.environ['GIT_EXTERNAL_DIFF'] = './x'` makes `git diff` run that file. */
const PYTHON_READS_ENV_RE = /(?<![\w.])os\s*\.\s*environ\s*(?:\.\s*get\s*\(|\[\s*''\s*\](?!\s*(?:=(?!=)|[|+]=)))/g
const NODE_READS_ENV_RE = /(?<![\w$.])process\s*\.\s*env\s*\.\s*\w+(?!\w|\s*(?:=(?!=)|(?:\+|\?\?|\|\||&&)=))/g
function leavesEnvironment(language: Language, code: string): boolean {
  const rest = code.replace(language === 'python' ? PYTHON_READS_ENV_RE : NODE_READS_ENV_RE, ' ')
  return !(language === 'python' ? /\b(?:environb?|putenv|unsetenv)\b/ : /\b(?:env|loadEnvFile)\b/).test(rest)
}

/** The arguments from the second on, as they are written. */
function restOf(code: string, open: number, end: number): string[] {
  const out: string[] = []
  let depth = 0
  let from = open + 1
  for (let i = open; i < end; i++) {
    const c = code[i]
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') depth--
    if ((c === ',' && depth === 1) || depth === 0) {
      out.push(code.slice(from, i).trim())
      from = i + 1
    }
  }
  return out.slice(1).filter((a) => a !== '')
}

/** A word whose beginning is fixed: `"HEAD:" + p`. What is not known at the beginning could be an option. */
const isKnownWord = (w: Value): w is string => typeof w === 'string' && !w.startsWith(UNKNOWN) && !(w.startsWith('-') && w.includes(UNKNOWN))
const quoted = (w: string) => `'${w.split(UNKNOWN).join('x').replace(/'/g, `'\\''`)}'`

function lineOnlyLooks(line: string): boolean {
  const a = analyzeShellCommand(line)
  return a !== null && a.commands.length > 0 && a.dynamic.length === 0 && a.inlineCode.length === 0 && a.redirectWrites.length === 0 && a.commands.every((c) => c.name === 'git' && isLooking(c) && !c.argsFromStdin)
}

/** Every program it starts is git, and only shows something: `git show HEAD:a`, `git ls-files`. */
export function startsOnlyLooking(language: Language, program: string): boolean {
  if (!(language === 'python' ? /\bsubprocess\b/ : /child_process/).test(program)) return false
  const parts = partsOf(language, program, true)
  if (!parts) return false
  const { code, literals } = parts
  if (!leavesEnvironment(language, code)) return false
  let opens: Array<{ open: number; shell: boolean }>
  if (language === 'python') {
    const rest = code.replace(PYTHON_IMPORT_RE, ' ').replace(PYTHON_VALUES_RE, ' ').replace(PYTHON_START_RE, ' ')
    if (/\b(?:subprocess|pty|system|popen|Popen|exec\w*|spawn\w*|getattr|eval|__import__|importlib)\b/.test(rest)) return false
    opens = [...code.matchAll(PYTHON_START_RE)].map((m) => ({ open: m.index + m[0].length - 1, shell: false }))
  } else {
    const calls = startsIn(code)
    if (!calls || calls.starts.some((s) => s.fork) || SCRIPT_REFLECTION_RE.test(code) || !requiresOnly(code, PLAIN_MODULE_RE) || OTHER_BUILT_IN_RE.test(calls.rest)) return false
    opens = calls.starts.map((s) => ({ open: s.open, shell: s.usesShell }))
  }
  if (opens.length === 0 || opens.length > 20) return false
  const reader = new Reader(code, literals, language === 'python')
  return opens.every(({ open, shell }) => {
    const written = restOf(code, open, reader.closing(open))
    // Node.js: the list, the options, the function that is called at the end.
    const options = language === 'python' ? written : written.filter((a) => !a.startsWith('[')).flatMap((a) => (a.startsWith('{') && a.endsWith('}') ? a.slice(1, -1).split(',').map((x) => x.trim()) : /^(?:\([^()]*\)|\w+)\s*=>/.test(a) ? [] : [a]))
    if (!options.every((o) => o === '' || (language === 'python' ? PYTHON_OPTION_RE : NODE_OPTION_RE).test(o))) return false
    return reader.arguments(open).every(([first = [], second = [[]]]) =>
      first.length > 0 &&
      first.every((command) => {
        if (shell) return typeof command === 'string' && !command.includes(UNKNOWN) && lineOnlyLooks(command)
        const lists = language === 'python' ? [command] : second.map((list) => (Array.isArray(list) && typeof command === 'string' ? [command, ...list] : null))
        return lists.every((argv) => Array.isArray(argv) && argv.length > 0 && argv.every(isKnownWord) && !String(argv[0]).includes(UNKNOWN) && lineOnlyLooks((argv as string[]).map(quoted).join(' ')))
      }),
    )
  })
}

// ── connections to its own computer ─────────────────────────────────────────

const LOOPBACK_URL_RE = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|$)/i
const LOOPBACK_HOST_RE = /^(?:localhost|127\.0\.0\.1|::1)$/i
/** They take a URL first. */
const URL_CALLS: Record<Language, RegExp> = {
  python: /(?<![\w.])(?:urllib\s*\.\s*request\s*\.\s*(?:urlopen|Request)|(?:requests|httpx)\s*\.\s*(?:get|post|put|patch|delete|head|options))\s*\(\s*(?='')/g,
  node: /(?<![\w$.])(?:fetch|https?\s*\.\s*get|require\s*\(\s*(['"])(?:node:)?https?\1\s*\)\s*\.\s*get)\s*\(\s*(?='')/g,
}
/** They take the name of a computer first. */
const HOST_CALL_RE = /(?<![\w.])(?:http\s*\.\s*client\s*\.\s*HTTPConnection\s*\(|socket\s*\.\s*create_connection\s*\(\s*\()\s*(?='')/g
/** `net.connect(3000, 'localhost')`, `net.connect({ port, host: '127.0.0.1' })` */
const NET_CALL_RE = /(?<![\w$.])(?:net|require\s*\(\s*(['"])(?:node:)?net\1\s*\))\s*\.\s*(?:connect|createConnection)\s*\(\s*(?:[\w.]+\s*,\s*|\{\s*(?:port\s*(?::\s*[\w.]+)?\s*,\s*)?host\s*:\s*)(?='')/g
/** `s = socket.socket(); s.connect(('127.0.0.1', 3000))`: every `connect` in the program names this computer. */
const PYTHON_CONNECT_RE = /\.\s*connect(?:_ex)?\s*\(\s*\(\s*(?='')/g
/** They connect to nothing, or are about names and errors only. */
const NO_CONNECTION: Record<Language, RegExp> = {
  python: /(?:^|[\n;])[ \t]*import[ \t]+(?![^\n;]*\bas\b)[\w., \t]+|(?<![\w.])(?:socket\s*\.\s*(?:socketpair|gethostname)\s*\(|urllib\s*\.\s*(?:parse|error)\s*\.\s*\w+|http\s*\.\s*client\s*\.\s*(?:HTTPException|RemoteDisconnected)\b|(?:requests|httpx)\s*\.\s*(?:exceptions\s*\.\s*)?\w*(?:Error|Exception|Timeout)\b|socket\s*\.\s*(?:error|timeout)\b)/g,
  node: /\b(?:const|let|var)\s+(?:https?|net)\s*=\s*require\s*\(\s*(['"])(?:node:)?(?:https?|net)\1\s*\)|\bimport\s+(?:https?|net)\s+from\s*(['"])(?:node:)?(?:https?|net)\2/g,
}

/** The program without the connections to this computer; null when it does not read. A redirect is not followed here. */
export function withoutLoopback(language: Language, program: string): string | null {
  const parts = partsOf(language, program, true)
  if (!parts) return null
  const { code, literals } = parts
  const at = new Map(literals.map((l) => [l.at, l.text]))
  /** The string is the whole argument: nothing is put behind it. */
  const isWhole = (from: number) => /^''\s*[,)}]/.test(code.slice(from, from + 40))
  const spans: Array<[number, number]> = []
  const find = (re: RegExp, fits: RegExp) => {
    for (const m of code.matchAll(re)) {
      const from = m.index + m[0].length
      if (isWhole(from) && fits.test(at.get(from) ?? '')) spans.push([m.index, from + 2])
    }
  }
  find(URL_CALLS[language], LOOPBACK_URL_RE)
  if (language === 'python') find(HOST_CALL_RE, LOOPBACK_HOST_RE)
  else find(NET_CALL_RE, LOOPBACK_HOST_RE)
  let out = ''
  let from = 0
  for (const [start, end] of spans.sort((x, y) => x[0] - y[0])) {
    out += code.slice(from, start) + ' (null'
    from = end
  }
  out += code.slice(from)
  if (language === 'python' && /\bsocket\b/.test(out)) {
    const connects = [...code.matchAll(PYTHON_CONNECT_RE)]
    const all = code.match(/\b(?:connect\w*|sendto|sendmsg|bind|create_connection|create_server)\b/g)?.length ?? 0
    if (connects.length > 0 && connects.length === all && connects.every((m) => isWhole(m.index + m[0].length) && LOOPBACK_HOST_RE.test(at.get(m.index + m[0].length) ?? ''))) out = out.replace(/(?<![\w.])socket\s*\.\s*(?:socket\s*\(|(?:AF|SOCK)_\w+)/g, ' (null')
  }
  // A request that was made for this computer: `req = urllib.request.Request('http://localhost/…')`.
  if (language === 'python') {
    for (const m of out.matchAll(/(?:^|[\n;])[ \t]*(\w+)\s*=\s* \(null/g)) {
      if (out.match(new RegExp(String.raw`(?<![\w.])${m[1]}\s*=(?!=)`, 'g'))?.length === 1) out = out.replace(new RegExp(String.raw`urllib\s*\.\s*request\s*\.\s*urlopen\s*\(\s*${m[1]}(?=\s*[,)])`, 'g'), ' (null')
    }
  }
  const spanned = new Set(spans.map(([, end]) => end - 2))
  // The other strings may hold an address too.
  return [out.replace(NO_CONNECTION[language], ' '), ...literals.filter((l) => l.at === undefined || !spanned.has(l.at)).map((l) => l.text)].join('\n')
}

// ── a folder that the program made itself ───────────────────────────────────

const MADE: Record<Language, RegExp> = {
  python: /(?:^|[\n;])[ \t]*(\w{1,40})\s*=\s*tempfile\s*\.\s*mkdtemp\s*\(/g,
  node: /\bconst\s+([A-Za-z_]\w{0,40})\s*=\s*(?:\w{1,40}\s*\.\s*)?mkdtempSync\s*\(/g,
}
const DELETES: Record<Language, string> = {
  python: String.raw`(?<![\w.])shutil\s*\.\s*rmtree\s*\(\s*NAME(?=\s*[,)])`,
  node: String.raw`(?<![\w$.])(?:\w{1,40}\s*\.\s*)?(?:rmSync|rmdirSync)\s*\(\s*NAME(?=\s*[,)])`,
}
/** Every way to give the name a value. */
const GIVEN: Record<Language, string> = {
  python: String.raw`(?<![\w.])NAME\s*(?::?=(?!=)|,[^\n=()]{0,200}=(?!=))|\bfor\b[^\n:]{0,200}\bNAME\b[^\n:]{0,200}\bin\b|\b(?:def|lambda|as|global|nonlocal|import)\b[^\n:]{0,200}\bNAME\b`,
  node: String.raw`(?<![\w$.])NAME\s*(?:=(?!=)|(?:,[\w\s,]{0,200})?\)?\s*=>)|\bfunction\b[^{]{0,200}\bNAME\b|\b(?:let|var|const|catch|of|in)\b[^=;\n]{0,200}[,{[(]\s*NAME\b|\b(?:let|var|const)\s+NAME\s+(?:of|in)\b`,
}
const MAX_PROGRAM = 20_000

/** Nothing follows the call whose bracket opens at `open`: `mkdtempSync(x) + '/..'` is another folder. */
function endsThere(code: string, open: number): boolean {
  let depth = 0
  for (let i = open; i < code.length && i < open + 400; i++) {
    if (code[i] === '(') depth++
    else if (code[i] === ')' && --depth === 0) return /^[ \t]*(?:[;,\n]|$)/.test(code.slice(i + 1, i + 40))
  }
  return false
}

/** The code without the deletes of folders that `mkdtemp` made in it. */
export function withoutOwnFolders(language: Language, code: string): string {
  if (!/mkdtemp/.test(code) || code.length > MAX_PROGRAM) return code
  let out = code
  for (const m of [...code.matchAll(MADE[language])].slice(0, 10)) {
    if (!endsThere(code, m.index + m[0].length - 1)) continue
    if ((code.match(new RegExp(GIVEN[language].replaceAll('NAME', m[1]), 'g'))?.length ?? 0) !== 1) continue
    out = out.replace(new RegExp(DELETES[language].replace('NAME', m[1]), 'g'), ' (null')
  }
  return out
}

// ── single files ────────────────────────────────────────────────────────────

/** They delete one file, never a folder with what is in it. */
const REMOVES: Record<Language, RegExp> = {
  python: /(?<![\w.])os\s*\.\s*(?:remove|unlink)\s*\(/g,
  node: /(?<![\w$.])(?:(?:fs|fsp|require\s*\(\s*(['"])(?:node:)?fs\1\s*\))\s*\.\s*)?(?:unlinkSync|rmSync)\s*\(/g,
}
const PATH_CALL_RE = /(?<![\w.])(?:pathlib\s*\.\s*)?Path\s*\(/g
/** Relative names are seen from another folder, or a function is another one. */
const MOVES: Record<Language, RegExp> = {
  python: /\b(?:chdir|fchdir|setattr|globals|exec|eval)\b|\bos\s*\.\s*(?:remove|unlink)\s*=(?!=)|\bas\s+(?:os|Path)\b|\b(?:os|Path)\s*=(?!=)/,
  node: /\bchdir\b|\b(?:unlinkSync|rmSync)\s*(?:=(?!=)|:)|\beval\b|\bfs\s*=(?!\s*require\b|=)/,
}

export interface SingleFiles {
  /** The names of the files that are deleted one by one. */
  files: string[]
  /** The program without these calls, its strings as `''`. */
  code: string
  strings: string[]
}

/** The files that a program deletes one by one, when all their names stand in it. null = one of them is not known. */
export function withoutSingleFiles(language: Language, program: string): SingleFiles | null {
  const parts = partsOf(language, program, true)
  if (!parts || program.length > MAX_PROGRAM || MOVES[language].test(parts.code)) return null
  const { code, literals } = parts
  const reader = new Reader(code, literals, language === 'python')
  const files: string[] = []
  const spans: Array<[number, number]> = []
  const take = (open: number, from: number, to: number): boolean => {
    const written = code.slice(open + 1, reader.closing(open) - 1)
    // `'a' if x else y`, `x ? 'a' : y`: one of several.
    if (/\b(?:if|else)\b|\?/.test(written)) return false
    // A name that gets a value twice.
    const name = /^\s*([A-Za-z_$][\w$]*)\s*(?:,|$)/.exec(written)?.[1]
    if (name !== undefined && (code.match(new RegExp(String.raw`(?<![\w$.])${name.replace(/\$/g, '\\$&')}\s*(?:[-+*/|&?]{0,2}=(?!=|>)|\+\+|--)`, 'g')) ?? []).length > 1) return false
    for (const [first = []] of reader.arguments(open)) {
      if (first.length === 0 || !first.every((v) => typeof v === 'string' && v !== '' && !v.includes(UNKNOWN))) return false
      files.push(...(first as string[]))
    }
    spans.push([from, to])
    return true
  }
  for (const m of [...code.matchAll(REMOVES[language])].slice(0, 50)) {
    const open = m.index + m[0].length - 1
    // `fs.rmSync('a', { force: true })`: with `recursive`, or options from elsewhere, it is a folder.
    // `os.unlink('a', dir_fd=x)`: seen from another folder.
    if (language === 'python' && restOf(code, open, reader.closing(open)).length > 0) return null
    if (/rmSync/.test(m[0]) && !restOf(code, open, reader.closing(open)).every((o) => /^\{\s*(?:force\s*:\s*(?:true|false)\s*,?\s*)?\}$/.test(o))) return null
    if (!take(open, m.index, open)) return null
  }
  if (language === 'python') {
    for (const m of [...code.matchAll(PATH_CALL_RE)].slice(0, 50)) {
      const open = m.index + m[0].length - 1
      const end = reader.closing(open)
      const call = /^\s*\.\s*unlink\s*\(/.exec(code.slice(end, end + 40))
      if (!call) continue
      if (restOf(code, open, end).length > 0 || !take(open, end, end + call[0].length - 1)) return null
    }
  }
  let out = ''
  let from = 0
  for (const [start, end] of spans.sort((x, y) => x[0] - y[0])) {
    out += code.slice(from, start) + ' '
    from = end
  }
  // `const { unlinkSync } = require('fs')`
  const rest = (out + code.slice(from)).replace(/\b(?:const|let|var)\s*\{[\w\s,]*\}\s*=\s*require\s*\(\s*(['"])(?:node:)?fs\1\s*\)|\bimport\s*\{[\w\s,]*\}\s*from\s*(['"])(?:node:)?fs\2/g, ' ')
  return { files, code: rest, strings: literals.map((l) => l.text) }
}
