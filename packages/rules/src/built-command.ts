import { baseName, isChecker, isQuiet, languageOf } from './data-text'
import { takesHooksOff } from './on-demand'
import { partsOf } from './program-text'
import { commandBasename, type ShellAnalysis, type ShellCommand } from './shell-analysis'

/**
 * Commands that a script puts together from pieces and then runs (2026-12-26):
 *
 *   execSync(['terraform', 'destroy'].join(' '))
 *   execSync('terraform ' + verb)            in a loop over ['plan', 'destroy']
 *   subprocess.run(['terraform', 'destroy'])
 *
 * The rules look for `terraform destroy` in the text, and there it does not
 * stand. So the pieces are put together here, as far as they are fixed text in
 * the script, and the result is judged like a command that was typed.
 *
 * Only scripts that are written and run on the same line are read; Velar opens
 * no file. A shell script (`cat > x.sh <<EOF … EOF; bash x.sh`) needs no putting
 * together and is judged as the command line it is.
 *
 * This is a reader for a small part of JavaScript and Python. What it
 * does not understand is an unknown piece (UNKNOWN), and never a reason to stop.
 */

/** A text, or a list of values. */
type Value = string | Value[]
/** Every value an expression can have: more than one in a loop. */
type Values = Value[]

/** Stands for a piece that is not fixed text. The shell reads it as a variable. */
const UNKNOWN = '\u0002'
const UNKNOWN_IN_SHELL = '$VELAR_UNKNOWN'
const MAX_VALUES = 64
const MAX_DEPTH = 12
/** For the whole program. A hostile one cannot make this slow. */
const MAX_STEPS = 4000
const MAX_CALLS = 60
const MAX_LINES = 200

const NAME = String.raw`[A-Za-z_$][\w$]*`
const escaped = (name: string) => name.replace(/\$/g, '\\$')

class Reader {
  private steps = 0
  private readonly strings: Map<number, string>
  /** The loops (and functions with several calls) that the last reading went through, by their place, with the number of rounds. */
  private readonly loops = new Map<number, number>()
  /** Which round of each is being read. Empty = all of them at once. */
  private round: ReadonlyMap<number, number> = new Map()
  constructor(
    private readonly code: string,
    literals: Array<{ text: string; at?: number }>,
    private readonly python: boolean,
  ) {
    this.strings = new Map(literals.flatMap((l) => (l.at === undefined ? [] : [[l.at, l.text] as const])))
  }

  private skip(at: number): number {
    while (/\s/.test(this.code[at] ?? '') || (this.code[at] === '\\' && this.code[at + 1] === '\n')) at++
    return at
  }

  /** The place after the bracket that closes the one at `open`. */
  closing(open: number): number {
    let depth = 0
    for (let i = open; i < this.code.length; i++) {
      const c = this.code[i]
      if (c === '(' || c === '[' || c === '{') depth++
      else if ((c === ')' || c === ']' || c === '}') && --depth === 0) return i + 1
    }
    return this.code.length
  }

  /** The expression at `from`, and where it ends. */
  read(from: number, locals: ReadonlyMap<string, Values>, depth = 0): { values: Values; end: number } {
    if (depth > MAX_DEPTH || ++this.steps > MAX_STEPS) return { values: [UNKNOWN], end: from }
    let { values, end } = this.term(from, locals, depth)
    for (;;) {
      const at = this.skip(end)
      if (this.code[at] !== '+' || this.code[at + 1] === '+' || this.code[at + 1] === '=') break
      const next = this.term(this.skip(at + 1), locals, depth)
      values = combine(values, next.values, (a, b) => (Array.isArray(a) && Array.isArray(b) ? [...a, ...b] : textOf(a) + textOf(b)))
      end = next.end
    }
    // Something else follows (`a ? b : c`, `a || b`, `a % b`): what comes out is not known.
    const rest = this.code.slice(this.skip(end), this.skip(end) + 12)
    if (rest !== '' && !/^(?:[,;)\]}:]|=>|(?:for|if|of|in|as)\b)/.test(rest) && !/\n/.test(this.code.slice(end, this.skip(end)))) values = [UNKNOWN]
    return { values, end }
  }

  /**
   * The arguments of a call, once for every round of the loops around it. In
   * `for (const [tool, verb] of …)` the two belong together: `terraform plan`
   * and `docker destroy` do not make `terraform destroy`.
   */
  arguments(open: number): Values[][] {
    this.loops.clear()
    this.round = new Map()
    const all = this.list(open, new Map(), 0).items
    if (this.loops.size === 0) return [all]
    let rounds: Array<Map<number, number>> = [new Map()]
    for (const [place, count] of this.loops) {
      rounds = rounds.flatMap((r) => Array.from({ length: count }, (_, k) => new Map([...r, [place, k]]))).slice(0, MAX_VALUES)
    }
    const out: Values[][] = []
    for (const round of rounds) {
      this.round = round
      out.push(this.list(open, new Map(), 0).items)
    }
    this.round = new Map()
    return out
  }

  /** The values of one round, or of all. */
  private inRound(place: number, rounds: Values[]): Values {
    if (rounds.length === 0) return [UNKNOWN]
    this.loops.set(place, Math.min(rounds.length, MAX_VALUES))
    const k = this.round.get(place)
    return k === undefined ? rounds.flat().slice(0, MAX_VALUES) : (rounds[k] ?? [UNKNOWN])
  }

  /** The values between the brackets that open at `open`. */
  list(open: number, locals: ReadonlyMap<string, Values>, depth: number): { items: Values[]; end: number; comma: boolean } {
    const close = this.closing(open) - 1
    const items: Values[] = []
    let comma = false
    let at = this.skip(open + 1)
    while (at < close && items.length < MAX_VALUES) {
      const spread = this.code.startsWith('...', at) ? 3 : this.python && this.code[at] === '*' ? 1 : 0
      const { values, end } = this.read(at + spread, locals, depth + 1)
      if (spread > 0 && values.length === 1 && Array.isArray(values[0])) items.push(...values[0].map((v) => [v]))
      else items.push(values)
      // To the next comma of this list, over whatever was not understood.
      let k = Math.max(end, at)
      while (k < close && this.code[k] !== ',') k = '([{'.includes(this.code[k]) ? this.closing(k) : k + 1
      if (/^\s*for\b/.test(this.code.slice(end, end + 12))) return { items: [[UNKNOWN]], end: close + 1, comma: true }
      if (k < close) comma = true
      at = this.skip(k + 1)
    }
    return { items, end: close + 1, comma }
  }

  private term(from: number, locals: ReadonlyMap<string, Values>, depth: number): { values: Values; end: number } {
    const at = this.skip(from)
    const c = this.code[at]
    const shlex = this.python ? /^shlex\s*\.\s*split\s*\(/.exec(this.code.slice(at, at + 40)) : null
    if (shlex) {
      const args = this.list(at + shlex[0].length - 1, locals, depth)
      return { values: (args.items[0] ?? [UNKNOWN]).map((v) => (typeof v === 'string' && !v.includes(UNKNOWN) ? words(v) : UNKNOWN)), end: args.end }
    }
    let values: Values = [UNKNOWN]
    let end = at + 1
    const word = /^[A-Za-z_$][\w$]*(?:\s*\.\s*(?!join|split|concat|trim|strip|map|forEach|format|flat|toString|slice|filter|replace|push|append)[A-Za-z_$][\w$]*)*/.exec(this.code.slice(at, at + 200))?.[0]
    const format = this.python ? /^(?:f|rf|fr)('''|"""|'|")/i.exec(this.code.slice(at, at + 5)) : null
    if (this.strings.has(at)) {
      let text = this.strings.get(at)!
      end = at + 2
      // Python puts two texts next to each other together.
      for (let next = this.skip(end); this.python && this.strings.has(next); next = this.skip(end)) {
        text += this.strings.get(next)!
        end = next + 2
      }
      values = [text]
    } else if (c === '`') ({ values, end } = this.template(at + 1, '`', '${', locals, depth))
    else if (format) ({ values, end } = this.template(at + format[0].length, format[1], '{', locals, depth))
    else if (c === '[' || c === '(') {
      const list = this.list(at, locals, depth)
      end = list.end
      values = c === '(' && !list.comma && list.items.length === 1 ? list.items[0] : listsOf(list.items)
    } else if (word !== undefined) {
      end = at + word.length
      const name = word.replace(/\s/g, '')
      if (this.code[this.skip(end)] === '(') {
        const args = this.list(this.skip(end), locals, depth)
        end = args.end
        if (/^(?:str|String|list|tuple)$/.test(name) && args.items.length === 1) values = args.items[0]
      } else if (name === 'process.execPath' || name === 'sys.executable') values = ['node']
      else if (/^(?:await|return|new|typeof|not)$/.test(name)) return this.term(end, locals, depth + 1)
      else if (!name.includes('.')) values = locals.get(name) ?? this.variable(name, at, depth + 1)
    } else if (/\d/.test(c ?? '')) {
      const number = /^[\w.]+/.exec(this.code.slice(at, at + 40))![0]
      values = [number]
      end = at + number.length
    }
    return this.members(values, end, locals, depth)
  }

  /** What follows a value: `.join(' ')`, `.split(' ')`, `[0]`, `.map((x) => …)`. */
  private members(values: Values, from: number, locals: ReadonlyMap<string, Values>, depth: number): { values: Values; end: number } {
    let end = from
    for (let guard = 0; guard < 20; guard++) {
      const at = this.skip(end)
      if (this.code[at] === '[' && !/\n/.test(this.code.slice(end, at))) {
        const index = /^\[\s*(\d{1,4})\s*\]/.exec(this.code.slice(at, at + 12))
        values = values.map((v) => (index && Array.isArray(v) ? (v[Number(index[1])] ?? UNKNOWN) : UNKNOWN))
        end = this.closing(at)
        continue
      }
      const m = /^\.\s*(\w+)\s*(\()?/.exec(this.code.slice(at, at + 80))
      if (!m) break
      const open = at + m[0].length - 1
      if (m[2] === undefined) {
        values = [UNKNOWN]
        end = at + m[0].length
        continue
      }
      if (m[1] === 'map') {
        values = this.mapped(values, open, locals, depth)
        end = this.closing(open)
        continue
      }
      const args = this.list(open, locals, depth)
      const first = args.items[0]
      end = args.end
      if (m[1] === 'join') values = this.python ? combine(values, first ?? [UNKNOWN], (sep, list) => joined(list, sep)) : combine(values, first ?? [','], joined)
      else if (m[1] === 'split') values = values.map((v) => (typeof v === 'string' && !v.includes(UNKNOWN) ? words(v) : UNKNOWN))
      else if (m[1] === 'concat') values = args.items.reduce<Values>((all, item) => combine(all, item, (a, b) => (Array.isArray(a) ? [...a, ...(Array.isArray(b) ? b : [b])] : textOf(a) + textOf(b))), values)
      else if (/^(?:trim|strip|toString|flat)$/.test(m[1])) values = values.map((v) => (m[1] === 'flat' && Array.isArray(v) ? v.flat() : typeof v === 'string' ? v.trim() : v))
      else values = [UNKNOWN]
    }
    return { values, end }
  }

  /** `['plan', 'destroy'].map((v) => 'terraform ' + v)` */
  private mapped(values: Values, open: number, locals: ReadonlyMap<string, Values>, depth: number): Values {
    const head = new RegExp(String.raw`^\(\s*(?:\(\s*(${NAME})\s*\)|(${NAME}))\s*=>\s*(?!\{)`).exec(this.code.slice(open, open + 120))
    if (!head) return [UNKNOWN]
    const name = head[1] ?? head[2]
    return values.map((v) => (Array.isArray(v) ? v.slice(0, MAX_VALUES).map((x) => this.read(open + head[0].length, new Map([...locals, [name, [x]]]), depth + 1).values[0] ?? UNKNOWN) : UNKNOWN))
  }

  /** A template or an f-string from its first character on. */
  private template(from: number, quote: string, opens: string, locals: ReadonlyMap<string, Values>, depth: number): { values: Values; end: number } {
    let values: Values = ['']
    let i = from
    const add = (more: Values) => (values = combine(values, more, (a, b) => textOf(a) + textOf(b)))
    while (i < this.code.length) {
      if (this.code.startsWith(quote, i)) return { values, end: i + quote.length }
      if (this.code[i] === '\\') {
        add([this.code[i + 1] === 'n' ? '\n' : (this.code[i + 1] ?? '')])
        i += 2
      } else if (this.python && (this.code.startsWith('{{', i) || this.code.startsWith('}}', i))) {
        add([this.code[i]])
        i += 2
      } else if (this.code.startsWith(opens, i)) {
        const close = this.closing(i + opens.length - 1)
        add(this.read(i + opens.length, locals, depth + 1).values)
        i = close
      } else {
        const next = this.code.slice(i).search(/[\\{}`'"$]/)
        const to = next <= 0 ? i + 1 : i + next
        add([this.code.slice(i, to)])
        i = to
      }
    }
    return { values: [UNKNOWN], end: i }
  }

  /** What a variable can hold at `at`: as the nearest line before says that gives it a value. */
  private variable(name: string, at: number, depth: number): Values {
    if (depth > MAX_DEPTH || ++this.steps > MAX_STEPS) return [UNKNOWN]
    const n = escaped(name)
    const none = new Map<string, Values>()
    const found: Array<{ index: number; values: () => Values }> = []
    const all = (re: string, values: (m: RegExpMatchArray, end: number) => Values) => {
      for (const m of this.code.matchAll(new RegExp(re, 'g'))) found.push({ index: m.index, values: () => values(m, m.index + m[0].length) })
    }
    const each = (values: Values, place: number): Values => this.inRound(place, values.flatMap((v) => (Array.isArray(v) ? v : [UNKNOWN])).slice(0, MAX_VALUES).map((v) => [v]))
    const nth = (names: string, values: Values): Values => {
      const k = names.split(',').map((x) => x.trim()).indexOf(name)
      return values.map((v) => (Array.isArray(v) && k >= 0 ? (v[k] ?? UNKNOWN) : UNKNOWN))
    }
    if (this.python) {
      all(String.raw`(?<=^|[\n;])[ \t]*${n}\s*=(?!=)`, (_m, end) => this.read(end, none, depth).values)
      all(String.raw`\bfor\s+${n}\s+in\b`, (m, end) => each(this.read(end, none, depth).values, m.index ?? 0))
      // `for tool, verb in [('terraform', 'destroy')]:`
      all(String.raw`\bfor\s+\(?(?=[^\n:]*,)((?:\w+\s*,\s*)*\b${n}\b(?:\s*,\s*\w+)*)\)?\s+in\b`, (m, end) => {
        const item = each(this.read(end, none, depth).values, m.index ?? 0)
        return m[1].includes(',') ? nth(m[1], item) : item
      })
      all(String.raw`\bdef\s+(\w+)\s*\(([^()]*\b${n}\b[^()]*)\)`, (m) => this.given(m[1], nameAt(m[2], name), m.index ?? 0, depth))
    } else {
      all(String.raw`\b(?:const|let|var)\s+${n}\s*=(?!=)`, (_m, end) => this.read(end, none, depth).values)
      all(String.raw`\b(?:const|let|var)\s+${n}\s+of\b`, (m, end) => each(this.read(end, none, depth).values, m.index ?? 0))
      all(String.raw`\b(?:const|let|var)\s*\[([^\[\]]*\b${n}\b[^\[\]]*)\]\s*(=(?!=)|of\b)`, (m, end) => nth(m[1], m[2] === 'of' ? each(this.read(end, none, depth).values, m.index ?? 0) : this.read(end, none, depth).values))
      all(String.raw`\.\s*(?:forEach|map|flatMap|some|every)\s*\(\s*(?:async\s+)?(?:\(\s*)?${n}\b(?=[^()=]*\)?\s*=>)`, (m) => each(this.before(m.index ?? 0, depth), m.index ?? 0))
      all(String.raw`\bfunction\s+(${NAME})\s*\(([^()]*\b${n}\b[^()]*)\)`, (m) => this.given(m[1], nameAt(m[2], name), m.index ?? 0, depth))
      all(String.raw`\b(?:const|let|var)\s+(${NAME})\s*=\s*(?:async\s*)?(?:\(([^()]*\b${n}\b[^()]*)\)|(${n}))\s*=>`, (m) => this.given(m[1], m[3] ? 0 : nameAt(m[2], name), m.index ?? 0, depth))
    }
    found.sort((a, b) => a.index - b.index)
    const own = found.filter((f) => f.index < at).at(-1) ?? found[0]
    if (!own) return [UNKNOWN]
    let values = own.values()
    // `cmd += ' destroy'`, `cmds.push('terraform destroy')` between there and here.
    for (const m of this.code.slice(own.index, Math.max(at, own.index)).matchAll(new RegExp(String.raw`(?<![\w$.])${n}\s*(\+=|\.\s*(?:push|append)\s*\()`, 'g'))) {
      const end = own.index + m.index + m[0].length
      const added = this.read(end, none, depth).values
      values = combine(values, added, (a, b) => (m[1] === '+=' && !Array.isArray(a) ? textOf(a) + textOf(b) : Array.isArray(a) ? [...a, ...(m[1] === '+=' && Array.isArray(b) ? b : [b])] : UNKNOWN))
    }
    return values
  }

  /** The list that `.forEach` at `dot` goes through: a name, or `[…]` written there. */
  private before(dot: number, depth: number): Values {
    let end = dot
    while (/\s/.test(this.code[end - 1] ?? '')) end--
    const name = new RegExp(String.raw`(?<![\w$.])${NAME}$`).exec(this.code.slice(Math.max(0, end - 80), end))?.[0]
    if (name) return this.variable(name, end - name.length, depth)
    if (this.code[end - 1] !== ']') return [UNKNOWN]
    let open = end - 1
    for (let level = 0; open >= 0; open--) {
      if (this.code[open] === ']') level++
      else if (this.code[open] === '[' && --level === 0) break
    }
    return open < 0 || /[\w$)\]]/.test(this.code[open - 1] ?? '') ? [UNKNOWN] : listsOf(this.list(open, new Map(), depth).items)
  }

  /** What the calls of a function of the script give as its argument number `k`. */
  private given(fn: string, k: number, declared: number, depth: number): Values {
    if (k < 0) return [UNKNOWN]
    const out: Values[] = []
    for (const m of this.code.matchAll(new RegExp(String.raw`(?<![\w$.])${escaped(fn)}\s*\(`, 'g'))) {
      if (out.length >= MAX_VALUES || /\b(?:function|def)\s+$/.test(this.code.slice(Math.max(0, m.index - 20), m.index)) || m.index === declared) continue
      out.push(this.list(m.index + m[0].length - 1, new Map(), depth + 1).items[k] ?? [UNKNOWN])
    }
    return this.inRound(declared, out)
  }
}

/** Every list that can be made of these items. */
const listsOf = (items: Values[]): Values => items.reduce<Values>((all, item) => combine(all, item, (a, b) => [...(a as Value[]), b]), [[]])
const nameAt = (names: string, name: string) => names.split(',').map((x) => /^\s*([\w$]+)/.exec(x)?.[1]).indexOf(name)
const textOf = (v: Value): string => (Array.isArray(v) ? UNKNOWN : v)
const words = (v: Value): Value => (typeof v === 'string' ? v.trim().split(/\s+/) : v)
const joined = (list: Value, sep: Value): Value => (Array.isArray(list) && typeof sep === 'string' ? list.map(textOf).join(sep) : UNKNOWN)

function combine(a: Values, b: Values, put: (a: Value, b: Value) => Value): Values {
  const out: Values = []
  for (const x of a) for (const y of b) if (out.length < MAX_VALUES) out.push(put(x, y))
  return out
}

// ── the calls that start something ──────────────────────────────────────────

const STARTS = 'execFileSync|execFile|execSync|exec|spawnSync|spawn'
const LOADS = String.raw`(?:(?:await\s+)?(?:require|import)\s*\(\s*['"](?:node:)?child_process['"]\s*\))`

/** Where the script calls something that starts a program: the place of the `(`, and whether a shell takes the text apart. */
function startCalls(code: string, python: boolean): Array<{ open: number; shell: boolean }> {
  const functions = new Map<string, string>()
  const modules: string[] = []
  const calls: Array<{ open: number; shell: boolean }> = []
  const find = (re: string, fnOf: (m: RegExpMatchArray) => string) => {
    for (const m of code.matchAll(new RegExp(re, 'g'))) {
      const fn = fnOf(m)
      calls.push({ open: m.index + m[0].length - 1, shell: /^(?:exec|execSync|system|popen|getoutput|getstatusoutput)$/.test(fn) })
    }
  }
  if (python) {
    for (const m of code.matchAll(/\bfrom\s+(?:subprocess|os)\s+import\s+\(?([\w\s,]+)/g)) for (const n of m[1].split('\n')[0].split(',')) {
      const [name, alias] = n.trim().split(/\s+as\s+/)
      if (/^(?:run|call|check_call|check_output|Popen|getoutput|getstatusoutput|system|popen)$/.test(name)) functions.set(alias ?? name, name)
    }
    find(String.raw`(?<![\w.])(?:subprocess|sp)\s*\.\s*(run|call|check_call|check_output|Popen|getoutput|getstatusoutput)\s*\(`, (m) => m[1])
    find(String.raw`(?<![\w.])os\s*\.\s*(system|popen)\s*\(`, (m) => m[1])
  } else {
    for (const m of code.matchAll(new RegExp(String.raw`(?:\bimport\s*\{([^{}]*)\}\s*from\s*['"](?:node:)?child_process['"]|\b(?:const|let|var)\s*\{([^{}]*)\}\s*=\s*${LOADS})`, 'g'))) {
      for (const n of (m[1] ?? m[2]).split(',')) {
        const [name, alias] = n.trim().split(/\s+as\s+|\s*:\s*/)
        if (new RegExp(`^(?:${STARTS})$`).test(name)) functions.set(alias ?? name, name)
      }
    }
    for (const m of code.matchAll(new RegExp(String.raw`(?:\bimport\s+(?:\*\s*as\s+)?(${NAME})\s+from\s*['"](?:node:)?child_process['"]|\b(?:const|let|var)\s+(${NAME})\s*=\s*${LOADS})`, 'g'))) modules.push(escaped(m[1] ?? m[2]))
    // `const sh = promisify(exec)`, `const run = execSync`
    for (const m of code.matchAll(new RegExp(String.raw`\b(?:const|let|var)\s+(${NAME})\s*=\s*(?:(?:util\s*\.\s*)?promisify\s*\(\s*)?(?:${NAME}\s*\.\s*)?(${STARTS})\s*\)?\s*(?:;|\n|$)`, 'g'))) if (functions.has(m[2]) || modules.length > 0) functions.set(m[1], m[2])
    find(String.raw`(?<![\w$.])(?:${[LOADS, ...modules].join('|')})\s*\.\s*(${STARTS})\s*\(`, (m) => m[1])
  }
  if (functions.size > 0) find(String.raw`(?<![\w$.])(${[...functions.keys()].map(escaped).join('|')})\s*\(`, (m) => functions.get(m[1])!)
  return calls.slice(0, MAX_CALLS)
}

/** They are given a script of the project and texts for it. What the script does with them is not known here (KNOWN_LIMITS, L39). */
const SCRIPT_PROGRAMS_RE = /^(?:node|nodejs|python[\d.]*|deno|bun|tsx|ts-node|velar)(?:\.exe)?$/i
const quoted = (w: string) => (w.includes(UNKNOWN) ? `"${w.replace(/["\\`$]/g, '\\$&').split(UNKNOWN).join(UNKNOWN_IN_SHELL)}"` : /^[\w@%+=:,./-]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`)

/** `velar uninstall` is no text for a script: what Velar does with it is known (hooks-off.ts). */
const asCommand = (argv: string[]): ShellCommand => ({ name: commandBasename(argv[0]), argv: argv.map((w) => w.split(UNKNOWN).join(UNKNOWN_IN_SHELL)), origins: argv.map((w) => (w.includes(UNKNOWN) ? 'variable' : 'fixed')), pipelineIndex: 0 })

/** The commands that a program starts, each as a line for a shell. */
export function commandsStartedBy(language: 'python' | 'node', program: string): string[] {
  const python = language === 'python'
  if (!(python ? /\b(?:subprocess|os)\b/ : /child_process/).test(program)) return []
  const parts = partsOf(language, program, true)
  if (!parts) return []
  const reader = new Reader(parts.code, parts.literals, python)
  const lines = new Set<string>()
  for (const call of startCalls(parts.code, python)) {
    // More than the first two arguments are options.
    const starts = reader.arguments(call.open).flatMap(([first = [], second = [[]]]) => first.flatMap((v) => second.map((a) => [v, a] as const)))
    for (const [command, list] of starts.slice(0, MAX_VALUES)) {
      // Python takes one list; Node.js the program and a list.
      const argv = Array.isArray(command) ? command.map(textOf) : !call.shell && !python ? [command, ...(Array.isArray(list) ? list.map(textOf) : [])] : null
      if (argv && argv.length > 0) {
        if (argv[0].includes(UNKNOWN) || (SCRIPT_PROGRAMS_RE.test(argv[0].split(/[\\/]/).pop() ?? '') && !takesHooksOff(asCommand(argv)))) continue
        // `spawn('terraform destroy', { shell: true })`
        lines.add(argv.length === 1 ? argv[0].split(UNKNOWN).join(UNKNOWN_IN_SHELL) : argv.map(quoted).join(' '))
      } else if (typeof command === 'string' && !command.startsWith(UNKNOWN)) lines.add(command.split(UNKNOWN).join(UNKNOWN_IN_SHELL))
      if (lines.size >= MAX_LINES) return [...lines]
    }
  }
  return [...lines]
}

/**
 * The commands started by the scripts that this line writes and runs. A line
 * that writes no file has none.
 */
export function builtCommands(command: string, a: ShellAnalysis | null): string[] {
  if (!a || !(command.includes('<<') || command.includes('>') || command.includes('tee'))) return []
  const written: Array<{ file: string; body: string; by: unknown }> = []
  for (const h of a.heredocs ?? []) {
    const files = h.command.name === 'tee' ? [...h.targets, ...h.command.argv.slice(1).filter((w) => !w.startsWith('-'))] : h.targets
    for (const file of files) written.push({ file, body: h.body, by: h.command })
  }
  for (const s of a.steps ?? []) {
    if (s.command.name !== 'echo' && s.command.name !== 'printf') continue
    for (const file of s.targets) written.push({ file, body: s.command.argv.slice(1).join(' '), by: s.command })
  }
  return written.flatMap(({ file, body, by }) => {
    const name = baseName(file)
    const language = languageOf(file)
    const others = a.commands.filter((c) => c !== by && !c.loopHeader)
    if (language !== null) return others.some((c) => !isQuiet(c) && !isChecker(c) && c.argv.some((w) => baseName(w) === name)) ? commandsStartedBy(language, body) : []
    // A shell script is a command line itself.
    return others.some((c) => runsShellScript(c, name)) ? [body] : []
  })
}

/** `bash x.sh`, `. ./x.sh`, `./x.sh`; not `bash -n x.sh`, which only reads it. */
function runsShellScript(c: ShellCommand, name: string): boolean {
  if (baseName(c.argv[0]) === name) return true
  if (!/^(?:(?:ba|z|da|k)?sh|source|\.)$/.test(c.name) || c.argv.some((w) => /^-[a-z]*n[a-z]*$/.test(w))) return false
  const first = c.argv.slice(1).find((w) => !w.startsWith('-'))
  return first !== undefined && baseName(first) === name
}

/**
 * The rules that count for such a command: those that are about the command
 * itself. Left out are the ones that look at a folder or at the state of a
 * repository, because a script mostly works in a folder of its own (`cwd: tmp`),
 * those about a new remote, which tests give to their own repositories, and
 * those that say no more than "cannot be known".
 */
export const COUNTS_FOR_BUILT = new Set([
  'prod-db-drop', 'prod-db-truncate', 'prod-db-migrate-deploy', 'prod-db-seed-reset',
  'git-force-push-protected-branch', 'disk-format-or-overwrite', 'destructive-disk-tool',
  'cloud-resource-delete', 'helm-uninstall', 'hosted-repo-delete', 'kubectl-delete-broad', 'docker-volume-delete',
  'deploy-to-production', 'npm-publish', 'docker-push', 'kubernetes-apply-prod',
  'terraform-apply-or-destroy', 'iac-state-surgery', 'pulumi-up-destroy-refresh',
  'external-http-high-risk-domain', 'reverse-shell', 'repo-made-public',
])
