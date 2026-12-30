import { AFTER_VALUE_RE, mayWriteFiles, OTHER_BUILT_IN_RE, partsOf, pathsIn, requiresOnly, SCRIPT_REFLECTION_RE, withoutRegexExec } from './program-text'
import { SECRET_READ_RE, SENSITIVE_PATH_RE } from './shell-rules'

/**
 * A JavaScript program that starts other programs, and carries texts that
 * look like commands (2026-12-26).
 *
 * A test script holds `terraform destroy` as an example in a list and gives
 * it to `node cli.js explain`: nothing destroys anything. A pattern on the
 * whole script cannot tell that from `execSync('terraform destroy')`.
 *
 * So the script is read, and its strings are left out of the judged text only
 * if every start in it is one of these:
 *   - a script file of its own (`node cli.js …`, `python3 judge.py …`), which
 *     is given the strings,
 *   - `velar explain …`, which runs nothing,
 *   - any other program or line with fixed plain words. These words stay.
 * A shell, `node -e`, a word that is put together, a member that is reached by
 * such a word (`fs[k]`), an option that is not on the short list, a variable
 * that is set, a file that is written, …: null. Then the whole script is
 * judged, as before.
 *
 * Not seen: `node run.js "<text>"` where run.js was written in an earlier call
 * and runs what it is given (KNOWN_LIMITS, L39).
 */

const STARTS = 'execFileSync|execFile|execSync|exec|spawnSync|spawn|fork'
const FROM_RE_SRC = String.raw`['"](?:node:)?child_process['"]`
const REQUIRE_SRC = String.raw`require\s*\(\s*${FROM_RE_SRC}\s*\)`
const MODULE_RE = /^(?:node:)?(?:child_process|fs|path|os|util|url|assert|assert\/strict|perf_hooks)$/

const SCRIPT_PROGRAMS = /^(?:node|nodejs|python[\d.]*)(?:\.exe)?$/i
/** A program of the project. Not `/dev/stdin`, `-`, `--eval`, and no installed tool, which may be there to run what it is given. */
const SCRIPT_FILE_RE = /^(?!\/(?:usr|opt|lib|bin|snap)\/)(?![^\n]*\b(?:node_modules|site-packages|dist-packages)\b)[^-\s][^\n]*\.(?:[cm]?[jt]s|[jt]sx|py)$/
/** They run a text they are given, or another program: never read here. */
const RUNS_TEXT_RE = /^(?:(?:ba|z|k|c|tc|da|a|fi|pw)?sh|cmd|powershell|busybox|toybox|env|xargs|parallel|find|sudo|doas|su|ssh|eval|exec|source|node|nodejs|deno|bun|tsx|ts-node|python[\d.]*|pypy\d*|perl|ruby|php|lua|osascript|script|watch|timeout|nohup|setsid|nice|time|make|awk|gawk|sed|vim?|ed|tee|dd)(?:\.exe)?$/i
/** A command line, or a word of one, in which a shell finds nothing but words. */
const PLAIN_WORDS_RE = /^[\w./:@=,+ -]*$/
/** Variables that make a program start another one, or load something. */
const STEERING_RE = /\b(?:GIT_\w+|NODE_OPTIONS|NODE_PATH|PATH|BASH_ENV|ENV|LESSOPEN|LD_\w+|DYLD_\w+|PYTHON\w+|(?:npm_config|NPM_CONFIG)_\w+|Path|\w*(?:PAGER|EDITOR|SHELL|ASKPASS|COMMAND))\b/

/** Options that leave alone what is started. `env` and `input` are looked at. */
const PLAIN_OPTIONS = new Set(['encoding', 'cwd', 'stdio', 'timeout', 'maxBuffer', 'windowsHide', 'killSignal', 'detached', 'env', 'input'])
/** `'utf8'`, `10 * 60 * 1000`, `true`, `__dirname`, `os.tmpdir()`: nothing in it sets anything. */
const PLAIN_VALUE_RE = /^(?:''|[\d_.]+(?:\s*\*\s*[\d_.]+)*|[A-Za-z_]\w*(?:\s*\.\s*\w+)*(?:\s*\(\s*\))?)$/
/** Options can also come from the prototype of every object. */
const CHANGES_START_RE = /\b(?:shell|execArgv|execPath|argv0|prototype|__proto__|defineProperty|defineProperties|setPrototypeOf|assign)\b/

interface Start {
  /** `exec`, `execSync`: the first word goes to a shell. */
  usesShell: boolean
  fork: boolean
  /** Where its `(` stands in the code. */
  open: number
}

/** More than a script written by hand has: then nothing is left out, so a hostile one cannot make this slow. */
const MAX_STARTS = 100

const blank = (s: string) => ' '.repeat(s.length)

const FROM_FS = String.raw`(?:=\s*require\s*\(\s*['"](?:node:)?fs['"]\s*\)|from\s*['"](?:node:)?fs['"])`
/** `return [a]`: a list, not a member of something. */
const BEFORE_LIST_RE = /^(?:return|of|in|case|typeof|else|do|yield|await)$/

/**
 * Every member the program uses is spelled out: no `fs[k]`, no `{ [k]: f } = fs`,
 * no `this` and `arguments`, and `fs` is used for nothing but its members. The
 * checks here look for names, so a name that is put together must not exist.
 */
export function spellsItsMembers(code: string): boolean {
  if (/\b(?:this|arguments|with)\b/.test(code)) return false
  let last = ''
  let word = ''
  for (let i = 0; i < code.length; i++) {
    const c = code[i]
    if (/\s/.test(c)) continue
    const isMember = c === '[' && /[\w$)\]}'`.]/.test(last) && !BEFORE_LIST_RE.test(word)
    // `{ [k]: … }`, `{ [k]() {} }`, `fs[0](…)`
    if ((isMember && !/^\[\s*\d{1,6}\s*\]/.test(code.slice(i, i + 20))) || (last === ']' && (c === ':' || c === '('))) return false
    word = /[\w$]/.test(c) ? (/[\w$]/.test(code[i - 1] ?? '') ? word + c : c) : ''
    last = c
  }
  let name: string | undefined
  let count = 0
  const rest = code
    .replace(new RegExp(String.raw`\b(?:const|let|var|import)\s+(?:\*\s*as\s+)?([A-Za-z_]\w*)\s*${FROM_FS}(?!\s*[.([])`, 'g'), (_, n: string) => ((name = n), count++, ' '))
    .replace(new RegExp(String.raw`\b(?:const|let|var|import)\s*\{[^{}]*\}\s*${FROM_FS}`, 'g'), ' ')
  if (count > 1 || /['"](?:node:)?fs['"]/.test(rest)) return false
  return name === undefined || !new RegExp(String.raw`(?<![\w$.])${name}(?![\w$])(?!\s*\.\s*\w)`).test(rest)
}

/** The names child_process has in this program, with the lines that give them blanked. null = it gets another name. */
function bindings(code: string): { rest: string; functions: string[]; modules: string[] } | null {
  const functions: string[] = []
  const modules: string[] = []
  let plain = true
  const list = (m: string, names: string) => {
    for (const n of names.split(',').map((x) => x.trim())) {
      if (n === '') continue
      if (!new RegExp(`^(?:${STARTS})$`).test(n)) plain = false
      functions.push(n)
    }
    return blank(m)
  }
  const name = (m: string, n: string) => {
    modules.push(n)
    return blank(m)
  }
  const rest = code
    .replace(new RegExp(String.raw`\b(?:const|let|var)\s*\{([^{}]*)\}\s*=\s*${REQUIRE_SRC}(?!\s*[.(\[])`, 'g'), list)
    .replace(new RegExp(String.raw`\bimport\s*\{([^{}]*)\}\s*from\s*${FROM_RE_SRC}`, 'g'), list)
    .replace(new RegExp(String.raw`\b(?:const|let|var)\s+([A-Za-z_]\w*)\s*=\s*${REQUIRE_SRC}(?!\s*[.(\[])`, 'g'), name)
    .replace(new RegExp(String.raw`\bimport\s+(?:\*\s*as\s+)?([A-Za-z_]\w*)\s+from\s*${FROM_RE_SRC}`, 'g'), name)
  return plain ? { rest, functions, modules } : null
}

/** Every start in the program. null = one of the names is used for anything but starting something right there. */
export function startsIn(code: string): { starts: Start[]; rest: string } | null {
  const b = bindings(code)
  if (!b) return null
  const starts: Start[] = []
  const found = (m: string, fn: string, at: number) => {
    starts.push({ usesShell: fn === 'exec' || fn === 'execSync', fork: fn === 'fork', open: at + m.length - 1 })
    return blank(m.slice(0, -1)) + '('
  }
  const objects = [REQUIRE_SRC, ...b.modules].join('|')
  let rest = b.rest.replace(new RegExp(String.raw`(?<![\w$.])(?:${objects})\s*\.\s*(${STARTS})\s*\(`, 'g'), (m, fn: string, at: number) => found(m, fn, at))
  if (b.functions.length > 0) rest = rest.replace(new RegExp(String.raw`(?<![\w$.])(${b.functions.join('|')})\s*\(`, 'g'), (m, fn: string, at: number) => found(m, fn, at))
  const names = [...b.functions, ...b.modules, 'child_process']
  // `run = execSync`, `list.forEach(execSync)`, `{ ...cp }`, `cp[k]`. A member of something else (`re.exec`) is not it.
  if (new RegExp(String.raw`(?:^|\.\.\.|[^\w$.\s]|[^.\s]\s)\s*(?:${names.join('|')})(?![\w$])`).test(rest)) return null
  return { starts: starts.sort((x, y) => x.open - y.open), rest }
}

export interface Argument {
  text: string
  at: number
}

/** What stands between the brackets that open at `open`, cut at its commas. null = it holds something that is not read here. `end`: where they have to close. */
export function argumentsAt(code: string, open: number, end?: number): Argument[] | null {
  const args: Argument[] = []
  let depth = 0
  let from = open + 1
  const push = (to: number) => {
    const raw = code.slice(from, to)
    const text = raw.trim()
    if (text !== '') args.push({ text, at: from + raw.indexOf(text) })
    from = to + 1
  }
  for (let i = open; i < code.length; i++) {
    const c = code[i]
    // A template may hold brackets, and a `/` may begin a regular expression that does.
    if (c === '`' || c === '/') return null
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') {
      if (--depth === 0) {
        push(i)
        return end === undefined || i + 1 === end ? args : null
      }
    } else if (c === ',' && depth === 1) push(i)
  }
  return null
}

/** The parts of a list or an object that is written out and is the whole argument. */
export const partsWithin = (code: string, a: Argument, open: '[' | '{' | '('): Argument[] | null => (a.text.startsWith(open) ? argumentsAt(code, a.at, a.at + a.text.length) : null)

/** `(err, out) => …`, `function (err) { … }`: a function, and nothing that is done with it. */
export function isFunction(code: string, a: Argument): boolean {
  if (/^(?:async\s+)?(?:\([^()]*\)|[A-Za-z_]\w*)\s*=>/.test(a.text)) return true
  const head = /^(?:async\s+)?function\b\s*\w*\s*\([^()]*\)\s*(?=\{)/.exec(a.text)
  return head !== null && argumentsAt(code, a.at + head[0].length, a.at + a.text.length) !== null
}

/** `process.env.CI` where it can only be read. `[process.env.X] = …` and `for (process.env.X of …)` set it. */
function onlyReadsVariables(code: string): boolean {
  for (const m of code.matchAll(/\benv\b/g)) {
    const before = code.slice(Math.max(0, m.index - 40), m.index)
    const name = /^\s*\.\s*\w+/.exec(code.slice(m.index + 3, m.index + 200))
    if (!name || !/\bprocess\s*\.\s*$/.test(before)) return false
    const after = code.slice(m.index + 3 + name[0].length, m.index + 400)
    if (/\$\{\s*process\s*\.\s*$/.test(before) && /^\s*\}/.test(after)) continue
    const next = /^[\s)]*/.exec(after)![0]
    const rest = after.slice(next.length)
    if (/^(?:of|in)\b/.test(rest)) return false
    // `if (process.env.X) go()`, and a next line that begins a statement of its own.
    if (/[)\n]/.test(next) && /^[A-Za-z_$}{]/.test(rest)) continue
    if (!/^(?:$|;|[!=]==?|\|\|(?!=)|&&(?!=)|\?\?(?!=)|\?(?![?.])|\.\s*\w)/.test(rest)) return false
  }
  return true
}

/**
 * Text can also reach a command through a variable. So every variable that is
 * set must be a plain word.
 */
function isPlainEnvironment(code: string, value: Argument, stringAt: (at: number) => string | undefined): boolean {
  if (/^process\s*\.\s*env$/.test(value.text)) return true
  return (
    partsWithin(code, value, '{')?.every((e) => {
      if (/^\.\.\.\s*process\s*\.\s*env$/.test(e.text)) return true
      const m = /^\w+\s*:\s*(?:(process\s*\.\s*env\s*\.\s*\w+|\d+|undefined)|'')$/.exec(e.text)
      return m !== null && (m[1] !== undefined || /^[\w./:@=,+-]*$/.test(stringAt(e.at + e.text.length - 2) ?? ' '))
    }) ?? false
  )
}

const PATH_CALL_RE = /^(?:__filename|path\s*\.\s*(?:join|resolve)\s*\(\s*(?:__dirname|process\s*\.\s*cwd\s*\(\s*\))[^()]*\))/
const PATH_MODULE_RE = /\b(?:(?:const|let|var)\s+path\s*=\s*require\s*\(\s*(['"])(?:node:)?path\1\s*\)|import\s+(?:\*\s*as\s+)?path\s+from\s*(['"])(?:node:)?path\2)/

/** `path` is the module of Node.js everywhere, and `__dirname` is not another value. */
function hasPlainPaths(code: string): boolean {
  const rest = code.replace(PATH_MODULE_RE, blank)
  return rest !== code && !/(?<![\w$.'":])path(?![\w$])(?!\s*[.:])/.test(rest) && !/\b__(?:dirname|filename)\s*(?:=(?!=)|=>|:)|\b(?:const|let|var|function|class)\s*(?:\{[^}]*)?\b__(?:dirname|filename)\b/.test(rest)
}

/**
 * The first word given to `node` is a file with a program: a string, or
 * `const CLI = path.join(__dirname, 'dist', 'index.js')`. `heads`: where such
 * first words stand. Used anywhere else, the name could be another value there.
 */
function isScriptPath(arg: Argument, code: string, heads: Set<number>, plainPaths: boolean, stringAt: (at: number) => string | undefined): boolean {
  /** The value that begins at `at` is such a path, and nothing follows it. */
  const isPath = (at: number, ends: RegExp) => {
    const text = code.slice(at, at + 300)
    if (text.startsWith("''")) return ends.test(text.slice(2)) && SCRIPT_FILE_RE.test(stringAt(at) ?? '')
    const call = PATH_CALL_RE.exec(text)?.[0]
    if (call === undefined || !plainPaths || !ends.test(text.slice(call.length))) return false
    // The last part names the file: it is a string, and stands right before the bracket.
    return call === '__filename' || (/''\s*\)$/.test(call) && SCRIPT_FILE_RE.test(stringAt(at + call.lastIndexOf("''")) ?? ''))
  }
  if (arg.text.startsWith("'") || PATH_CALL_RE.test(arg.text)) return isPath(arg.at, /^\s*[,\]]/)
  if (!/^[A-Za-z_]\w*$/.test(arg.text)) return false
  let value: number | null = null
  for (const m of code.matchAll(new RegExp(String.raw`(?<![\w$])${arg.text}(?![\w$])`, 'g'))) {
    const before = code.slice(Math.max(0, m.index - 40), m.index)
    const after = code.slice(m.index + arg.text.length, m.index + arg.text.length + 300)
    const set = /^\s*=\s*/.exec(after)
    if (set && value === null && /\bconst\s+$/.test(before)) value = m.index + arg.text.length + set[0].length
    // `existsSync(CLI)`, but not `function f(CLI) {` or `(CLI) =>`.
    else if (!heads.has(m.index) && !(/\w\s*\(\s*$/.test(before) && /^\s*\)(?!\s*(?:=>|\{))/.test(after))) return false
  }
  return value !== null && isPath(value, AFTER_VALUE_RE)
}

/**
 * The program as the text rules should see it: its code, every string that
 * can be a path, and a line for each command it starts.
 */
export function startsText(program: string): string | null {
  if (!/child_process/.test(program)) return null
  const parts = partsOf('node', program, true)
  if (!parts) return null
  const { code, literals } = parts
  if (SCRIPT_REFLECTION_RE.test(code) || !requiresOnly(code, MODULE_RE) || !spellsItsMembers(code)) return null
  const calls = startsIn(code)
  // A text that goes into a file could be run from there.
  if (!calls || calls.starts.length === 0 || calls.starts.length > MAX_STARTS || mayWriteFiles(calls.rest)) return null
  const plain = calls.rest.replace(/\bprocess\s*\.\s*execPath\b/g, blank)
  if (OTHER_BUILT_IN_RE.test(plain) || CHANGES_START_RE.test(plain)) return null
  if (STEERING_RE.test(code.replace(/\bprocess\s*\.\s*env(?:\s*\.\s*\w+)?|\benv\s*:/g, blank)) || literals.some((l) => /^\w+$/.test(l.text) && STEERING_RE.test(l.text))) return null

  const strings = new Map(literals.map((l) => [l.at, l.text]))
  const stringAt = (at: number) => strings.get(at)
  const fixed = (a: Argument) => (a.text === "''" ? stringAt(a.at) : undefined)
  /** The program without the variables it gives to others. */
  let other = code
  /** Something is handed to what is started while it runs. */
  let fed = false
  /** What follows the command and its arguments: options from the list, and a function that is called at the end. */
  const areOptionsPlain = (args: Argument[]): boolean =>
    args.every((a) => {
      if (isFunction(code, a)) return true
      return (
        partsWithin(code, a, '{')?.every((e) => {
          const [head, name, colon] = /^([A-Za-z]\w*)\s*(:?)\s*/.exec(e.text) ?? []
          if (head === undefined || !PLAIN_OPTIONS.has(name)) return false
          const value: Argument = { text: e.text.slice(head.length), at: e.at + head.length }
          if (name === 'env') {
            other = other.slice(0, e.at) + blank(e.text) + other.slice(e.at + e.text.length)
            return colon !== '' && isPlainEnvironment(code, value, stringAt)
          }
          if (name === 'input') {
            fed = true
            return true
          }
          if (name === 'stdio') {
            // `[a.stdout, 1, 2]` hands on what another program prints.
            const streams = partsWithin(code, value, '[') ?? [value]
            other = other.slice(0, e.at) + blank(head) + other.slice(e.at + head.length)
            return colon !== '' && streams.every((s) => /^(?:pipe|ignore|inherit)$/.test(fixed(s) ?? '') || /^\d$/.test(s.text))
          }
          return colon === '' ? value.text === '' : PLAIN_VALUE_RE.test(value.text) || PATH_CALL_RE.exec(value.text)?.[0] === value.text
        }) ?? false
      )
    })

  const lines: string[] = []
  const processes: Array<{ first: string; fork: boolean; words: Argument[] }> = []
  /** A command that is not given anything else than its words. */
  let hasLine = false
  for (const s of calls.starts) {
    const args = argumentsAt(code, s.open)
    if (!args || args.length === 0) return null
    if (s.usesShell) {
      const line = fixed(args[0])
      if (line === undefined || !PLAIN_WORDS_RE.test(line) || RUNS_TEXT_RE.test(/^\s*(?:\S*\/)?([^\s/]*)/.exec(line)![1]) || !areOptionsPlain(args.slice(1))) return null
      lines.push(line)
      hasLine = true
      continue
    }
    const first = /^process\s*\.\s*execPath$/.test(args[0].text) ? 'node' : fixed(args[0])
    const list = args[1]
    // `['-e', x].concat(y)` is more than the list: it has to close where the argument ends.
    const hasList = list?.text.startsWith('[') ?? false
    const words = hasList ? partsWithin(code, list, '[') : []
    if (first === undefined || words === null || !areOptionsPlain(args.slice(hasList ? 2 : 1))) return null
    processes.push({ first, fork: s.fork, words })
  }
  if (!onlyReadsVariables(other)) return null
  fed ||= /\b(?:stdin|stdio)\b/.test(other)

  const plainPaths = hasPlainPaths(code)
  const heads = new Set(processes.flatMap(({ words }) => (words.length > 0 ? [words[0].at] : [])))
  for (const { first, fork, words } of processes) {
    const values = words.map(fixed)
    if (fork ? SCRIPT_FILE_RE.test(first) : SCRIPT_PROGRAMS.test(first) && words.length > 0 && isScriptPath(words[0], code, heads, plainPaths, stringAt)) {
      lines.push(fork ? `node ${first}` : first)
      continue
    }
    if (first === 'velar' && values[0] === 'explain') continue
    const line = [first, ...values].join(' ')
    if (values.includes(undefined) || !PLAIN_WORDS_RE.test(line) || RUNS_TEXT_RE.test(first.split(/[\\/]/).pop() ?? '')) return null
    lines.push(line)
    hasLine = true
  }
  if (fed && hasLine) return null
  // A path can also be a part of a string: `--config=/home/u/.aws/credentials`, `'cat ~/.ssh/x'.slice(4)`.
  const holdsSecret = (t: string) => SENSITIVE_PATH_RE.test(` ${t}`) || SECRET_READ_RE.test(` ${t}`) || /\.env|\.velar|\.claude/i.test(t)
  const named = literals.flatMap((l) => (l.taken || holdsSecret(l.text) ? [l.text] : pathsIn(l.text.replace(/^--?[\w-]+=/, ''))))
  return [withoutRegexExec(parts), ...named.map((t) => ` "${t}"`), ...lines].join('\n')
}
