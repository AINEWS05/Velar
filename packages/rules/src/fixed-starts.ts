import { farPlaces } from './data-loss'
import { withPlace } from './far-place'
import { mayWriteFiles, OTHER_BUILT_IN_RE, partsOf, requiresOnly, SCRIPT_REFLECTION_RE } from './program-text'
import { analyzeShellCommand, ENVIRONMENT_VARIABLE_RE, PLACE_MARK, readsProgram, SHELLS, STDIN_INTERPRETERS, TOOL_VARIABLE_RE, type InlineCode, type ShellCommand } from './shell-analysis'
import { argumentsAt, isFunction, partsWithin, spellsItsMembers, startsIn, type Argument } from './spawn-text'

/**
 * What a small program starts, when every word of it stands in the program as
 * it is (2026-12-29):
 *
 *   python3 -c "import subprocess; subprocess.run(['./pack', 'x'])"
 *   node -e "require('child_process').execSync('pnpm test')"
 *
 * Such a command is judged as if it were typed (index.ts), and the program is
 * then only recorded. Everything else stays stopped, as before: a variable, a
 * text that is put together (also from two fixed pieces), a value that is
 * read, an option that is not known here, a program that writes a file (which
 * the command could then run) or changes the variables or the folder that the
 * command gets, Perl and Ruby.
 */

type Language = 'python' | 'node'

/** `inShell`: the program gives the text to the shell of the system. `line`: for a shell. `asTyped`: the same words with fewer quotes, as a person would type them; judged too. `cwd`: the folder the program gives. */
interface Start {
  line: string
  asTyped: string
  inShell: boolean
  cwd?: string
}

const MAX_STARTS = 10
const PLAIN_MODULE_RE = /^(?:node:)?(?:child_process|fs|path|os|util|url|assert|assert\/strict|crypto|perf_hooks)$/

const PYTHON_FUNCTIONS = 'run|call|check_call|check_output|Popen|getoutput|getstatusoutput'
const PYTHON_VALUES = 'PIPE|DEVNULL|STDOUT|CalledProcessError|TimeoutExpired|SubprocessError|CompletedProcess'
/** `import a, b.c`; not `import a as b`, which gives it another name. */
const PYTHON_IMPORT_RE = /(?:^|[\n;])[ \t]*import[ \t]+(?![^\n;]*\bas\b)[\w., \t]+/g
const PYTHON_FROM_RE = new RegExp(String.raw`(?:^|[\n;])[ \t]*from[ \t]+subprocess[ \t]+import[ \t]+((?:${PYTHON_FUNCTIONS}|${PYTHON_VALUES})(?:[ \t]*,[ \t]*(?:${PYTHON_FUNCTIONS}|${PYTHON_VALUES}))*)[ \t]*(?=[\n;]|$)`, 'g')
/** What could start something in another way, or change what a start does. */
const PYTHON_OTHER_RE =
  /\b(?:subprocess|pty|system|popen|Popen|\w*exec\w*|\w*spawn\w*|\w*fork\w*|startfile|getattr|setattr|delattr|eval|compile|globals|locals|vars|builtins|importlib|modules|ctypes|environb?|putenv|unsetenv|f?chdir|chroot|umask|__(?!name__|file__|doc__|main__|init__|version__)\w+__)\b|\bos\b(?!\s*\.)/
const NODE_OTHER_RE = /\b(?:env|chdir|umask|execArgv|execPath|argv0|prototype|__proto__|defineProperty|defineProperties|setPrototypeOf|assign|loadEnvFile|stdin)\b/

const NUMBER_RE = /^[\d_.]+(?:\s*\*\s*[\d_.]+)*$/
const PYTHON_OPTIONS: Array<[RegExp, RegExp]> = [
  [/^(?:capture_output|text|universal_newlines|check|close_fds|shell)$/, /^(?:True|False)$/],
  [/^(?:timeout|bufsize)$/, NUMBER_RE],
  [/^(?:stdout|stderr)$/, /^(?:None|(?:subprocess\s*\.\s*)?(?:PIPE|DEVNULL|STDOUT)|sys\s*\.\s*std(?:out|err))$/],
  [/^stdin$/, /^(?:subprocess\s*\.\s*)?DEVNULL$/],
  [/^(?:encoding|errors|cwd)$/, /^''$/],
]
const NODE_OPTIONS: Array<[RegExp, RegExp]> = [
  [/^(?:shell|windowsHide)$/, /^(?:true|false)$/],
  [/^(?:timeout|maxBuffer)$/, NUMBER_RE],
  [/^(?:encoding|cwd|stdio|killSignal)$/, /^''$/],
]

const quoted = (w: string) => (/^[\w@%+=:,./-]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`)
const asTyped = (w: string) => (/^[\w@%+=:,./~*?-]+$/.test(w) ? w : quoted(w))
/** A variable of the shell around the program, or one for the shell that the program starts. */
const HOLDS_VARIABLE_RE = /[$`\u0000-\u0008]|__VELAR|%\w+%/
/** Words that only the shell of Windows knows. There, `os.system` starts that one, also from Git Bash. */
const WINDOWS_WORD_RE = /(?:^|[\s&|(@])(?:del|erase|rd|rmdir|format|type|copy|xcopy|robocopy|move|ren|rename|reg|cipher|takeown|icacls|attrib|diskpart|vssadmin|start|call|for)(?:\.exe)?(?=[\s/&|)]|$)|\^/i

class Fixed {
  private readonly strings: Map<number, string>
  constructor(
    private readonly code: string,
    literals: ReadonlyArray<{ text: string; at?: number }>,
    private readonly python: boolean,
  ) {
    this.strings = new Map(literals.flatMap((l) => (l.at === undefined ? [] : [[l.at, l.text] as const])))
  }

  /** One string, and nothing next to it. */
  word(a: Argument | undefined): string | null {
    const text = a?.text === "''" ? this.strings.get(a.at) : undefined
    return text === undefined || HOLDS_VARIABLE_RE.test(text) ? null : text
  }

  /** `['a', 'b']` with nothing but strings in it. Python also takes `('a', 'b')`. */
  list(a: Argument): string[] | null {
    const items = partsWithin(this.code, a, '[') ?? (this.python && /,/.test(a.text) ? partsWithin(this.code, a, '(') : null)
    const words = items?.map((i) => this.word(i))
    return words && words.length > 0 && words.every((w) => w !== null) ? words : null
  }

  /** The options, by name. null = one of them is not known, or its value is not fixed. */
  options(args: Argument[]): Map<string, string> | null {
    const out = new Map<string, string>()
    const add = (a: Argument, separator: RegExp, known: Array<[RegExp, RegExp]>): boolean => {
      const head = separator.exec(a.text)
      if (!head) return false
      const value = { text: a.text.slice(head[0].length), at: a.at + head[0].length }
      if (out.has(head[1]) || !known.some(([name, values]) => name.test(head[1]) && values.test(value.text))) return false
      const text = value.text === "''" ? this.word(value) : value.text
      if (text === null) return false
      out.set(head[1], text)
      return true
    }
    if (this.python) return args.every((a) => add(a, /^(\w+)\s*=\s*(?!=)/, PYTHON_OPTIONS)) ? out : null
    // The options, and a function that is called at the end.
    const [first, ...more] = args
    if (first === undefined) return out
    if (isFunction(this.code, first)) return more.length === 0 ? out : null
    if (!partsWithin(this.code, first, '{')?.every((a) => add(a, /^(\w+)\s*:\s*/, NODE_OPTIONS))) return null
    if (out.has('stdio') && !/^(?:pipe|ignore|inherit)$/.test(out.get('stdio')!)) return null
    return more.length === 0 || (more.length === 1 && isFunction(this.code, more[0])) ? out : null
  }

  /** One call. `shell`: its text goes to a shell whatever the options say. */
  start(open: number, shell: boolean): Start | null {
    const args = argumentsAt(this.code, open)
    if (!args || args.length === 0) return null
    const text = this.word(args[0])
    // Node.js: the program, and then perhaps the list of its words.
    const second = !this.python && !shell && args[1]?.text.startsWith('[') ? args[1] : undefined
    const list = this.python ? (text === null ? this.list(args[0]) : null) : second && !/^\[\s*\]$/.test(second.text) ? this.list(second) : []
    const options = this.options(args.slice(second ? 2 : 1))
    if (options === null || (text === null && list === null) || (!this.python && (text === null || list === null))) return null
    const cwd = options.get('cwd')
    const inShell = /^true$/i.test(options.get('shell') ?? '')
    const line = (l: string, typed = l): Start => ({ line: l, asTyped: typed, inShell: shell || inShell, ...(cwd === undefined ? {} : { cwd }) })
    if (shell) return text === null ? null : line(text)
    if (this.python) {
      // With a shell, a list is a line and the words that this line is given.
      if (text !== null) return line(text)
      return inShell ? null : line(list!.map(quoted).join(' '), list!.map(asTyped).join(' '))
    }
    const words = [text!, ...list!]
    // Node.js puts the words side by side for the shell. A single word can be a whole line (Windows).
    return inShell || words.length === 1 ? line(words.join(' ')) : line(words.map(quoted).join(' '), words.map(asTyped).join(' '))
  }
}

/** Every file is opened to read it: `open(p)`, `open(p, 'rb')`, `open(p, encoding='utf8')`. */
function opensToRead(code: string, rest: string, fixed: Fixed): boolean {
  return [...rest.matchAll(/\bopen\b\s*(\(?)/g)].every((m) => {
    const args = m[1] === '' ? null : argumentsAt(code, m.index + m[0].length - 1)
    return args?.slice(1).every((a) => /^(?:encoding|errors|newline)\s*=\s*''$/.test(a.text) || /^(?:r|rb|rt|br)$/.test(fixed.word(a) ?? '')) ?? false
  })
}

function pythonCalls(code: string, fixed: Fixed): Array<{ open: number; shell: boolean }> | null {
  const names = [...code.matchAll(PYTHON_FROM_RE)].flatMap((m) => m[1].split(',').map((n) => n.trim())).filter((n) => new RegExp(`^(?:${PYTHON_FUNCTIONS})$`).test(n))
  const calls: Array<{ open: number; shell: boolean }> = []
  const found = (m: string, fn: string, at: number) => {
    calls.push({ open: at + m.length - 1, shell: /^(?:getoutput|getstatusoutput|system|popen)$/.test(fn) })
    return ' '.repeat(m.length - 1) + '('
  }
  const blank = (m: string) => ' '.repeat(m.length)
  let rest = code
    .replace(PYTHON_FROM_RE, blank)
    .replace(PYTHON_IMPORT_RE, blank)
    .replace(new RegExp(String.raw`(?<![\w.])subprocess\s*\.\s*(${PYTHON_FUNCTIONS})\s*\(`, 'g'), found)
    .replace(/(?<![\w.])os\s*\.\s*(system|popen)\s*\(/g, found)
    .replace(new RegExp(String.raw`(?<![\w.])subprocess\s*\.\s*(?:${PYTHON_VALUES})\b`, 'g'), blank)
  if (names.length > 0) {
    rest = rest.replace(new RegExp(String.raw`(?<![\w.])(?<!\b(?:def|class)[ \t]{1,20})(${names.join('|')})\s*\(`, 'g'), found)
    // `go = run`, `def run(…)`, `for run in …`: the name is something else then.
    if (new RegExp(String.raw`(?<![\w.])(?:${names.join('|')})\b`).test(rest)) return null
  }
  // A text that goes into a file could be run from there.
  return PYTHON_OTHER_RE.test(rest) || mayWriteFiles(rest, 'python') || !opensToRead(code, rest, fixed) ? null : calls
}

function nodeCalls(code: string): Array<{ open: number; shell: boolean }> | null {
  const calls = startsIn(code)
  if (!calls || calls.starts.some((s) => s.fork) || SCRIPT_REFLECTION_RE.test(code) || !requiresOnly(code, PLAIN_MODULE_RE) || !spellsItsMembers(code)) return null
  if (OTHER_BUILT_IN_RE.test(calls.rest) || NODE_OTHER_RE.test(calls.rest) || mayWriteFiles(calls.rest)) return null
  return calls.starts.map((s) => ({ open: s.open, shell: s.usesShell }))
}

/** A shell or an interpreter that is given no program takes it from its input, and that is not on the line. */
const takesInput = (c: ShellCommand): boolean => {
  const args = c.argv.slice(1)
  if ((STDIN_INTERPRETERS.has(c.name) || /^python[0-9.]+$/.test(c.name)) && readsProgram(c.name, args)) return true
  return SHELLS.has(c.name) && !args.some((w) => /^-[A-Za-z]*c[A-Za-z]*$/.test(w)) && args.every((w) => w.startsWith('-') || w === '/dev/stdin')
}

/** Every word of every command of the line, also inside `sh -c`, is fixed text. */
function isFixedLine(line: string): boolean {
  const a = analyzeShellCommand(line)
  return a.commands.length > 0 && a.dynamic.length === 0 && a.commands.every((c) => (c.origins ?? []).every((o) => o === 'fixed') && !c.loopHeader && !takesInput(c))
}

/** What the program starts, in the order of the program. null = it starts something that cannot be told, or nothing. */
export function fixedStarts({ interpreter, code: program }: Pick<InlineCode, 'interpreter' | 'code'>): Start[] | null {
  if (interpreter !== 'python' && interpreter !== 'node') return null
  const language: Language = interpreter
  if (!(language === 'python' ? /\b(?:subprocess|os)\b/ : /child_process/).test(program)) return null
  // `'\N{LATIN SMALL LETTER R}m'` is `rm`: letters by their names are not read here.
  if (language === 'python' && /\\N\{/.test(program)) return null
  const parts = partsOf(language, program, true)
  if (!parts) return null
  const fixed = new Fixed(parts.code, parts.literals, language === 'python')
  const calls = language === 'python' ? pythonCalls(parts.code, fixed) : nodeCalls(parts.code)
  if (!calls || calls.length === 0 || calls.length > MAX_STARTS) return null
  const starts = calls.sort((a, b) => a.open - b.open).map((c) => fixed.start(c.open, c.shell))
  return starts.every((s) => s !== null && isFixedLine(s.line)) ? (starts as Start[]) : null
}

/** The program without its starts: what the rules about small programs still have to look at. Asked for only when `fixedStarts` could read them all. */
export function withoutStarts(program: string): string {
  const code = partsOf('node', program, true)?.code
  return (code === undefined ? null : startsIn(code)?.rest) ?? program
}

/** The program stands on the line as it is: no variable of the shell and no loop has put a word into it. */
const isWrittenOut = (line: string, program: string): boolean => {
  const plain = (t: string) => t.replace(/[\\'"]/g, '')
  return plain(line).includes(plain(program))
}

/** The commands that a small program starts, as lines: each by itself, in the folder where the program runs, and all of them for the end of the line. null = not known. */
export function linesStartedBy(p: InlineCode, line: string): { alone: string[]; onWindows: string[]; together: string[] } | null {
  if (!isWrittenOut(line, p.code)) return null
  // What it reads would reach the command too, and so would another folder, database or PATH.
  if (!p.by || p.by.pipelineIndex > 0 || p.by.stdinFile !== undefined || p.by.stdinFromOutput || p.by.shellDir || Object.entries(p.by.places ?? {}).some(([k, v]) => k !== PLACE_MARK && !TOOL_VARIABLE_RE.test(k) && (!ENVIRONMENT_VARIABLE_RE.test(k) || !/^[\w-]*$/.test(v) || /pro?d|live/i.test(v))) || (p.by.paths?.length ?? 0) > 0) return null
  const starts = fixedStarts(p)
  if (!starts) return null
  const dir = p.by.dir
  if (dir === null || /__VELAR|[$`\u0000-\u001f]/.test(dir ?? '')) return null
  const here = dir === undefined ? '' : `cd ${quoted(dir)}\n`
  /** `ssh web1 "python3 -c …"`: what the program starts runs there too. */
  const far = farPlaces(p.by)
  const there = (line: string): string => withPlace(line, far) ?? line
  return {
    alone: starts.flatMap((s) => [...new Set([s.line, s.asTyped])].map((l) => here + (s.cwd === undefined ? '' : `cd ${quoted(s.cwd)}\n`) + there(l))),
    onWindows: starts.flatMap((s) => (s.inShell && WINDOWS_WORD_RE.test(s.line) ? [s.line] : [])),
    together: starts.map((s) => (s.cwd === undefined ? there(s.line) : `(cd ${quoted(s.cwd)}\n${there(s.line)}\n)`)),
  }
}
