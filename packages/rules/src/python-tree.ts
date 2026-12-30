/**
 * A parser for the Python that agents write on a command line (2026-12-29):
 * short programs that edit files, look at a log, start a command. It gives the
 * calls, the names and what is assigned to them. Anything it does not know
 * (classes, decorators, `yield`, `match`, …) ends it with null, and then the
 * program is judged by its text, as before.
 */

export type Expr =
  | { t: 'name'; id: string }
  | { t: 'str'; s: string }
  | { t: 'fstr'; parts: Array<string | Expr> }
  | { t: 'num'; s: string }
  | { t: 'attr'; o: Expr; n: string }
  | { t: 'call'; f: Expr; a: Arg[] }
  /** `slice`: `x[1:]`. */
  | { t: 'index'; o: Expr; i: Expr[]; slice?: true }
  | { t: 'bin'; op: string; l: Expr; r: Expr }
  /** One of these: `a if c else b`, `a or b`. */
  | { t: 'either'; es: Expr[]; test: Expr[] }
  | { t: 'list'; es: Expr[] }
  | { t: 'dict'; ks: Expr[]; vs: Expr[]; rest: Expr[] }
  | { t: 'star'; e: Expr }
  | { t: 'lambda'; body: Expr }
  /** `[e for x in y if z]`; `x` is among the bindings. */
  | { t: 'comp'; es: Expr[]; from: Expr[] }
  /** A number or yes/no made of these. */
  | { t: 'other'; es: Expr[] }

export interface Arg {
  e: Expr
  name?: string
  /** `*x` = 1, `**x` = 2. */
  star?: 1 | 2
}

/** Where a name gets its value from. `item`: number `i` of it, null = any of them. */
export type Source = { k: 'val'; e: Expr } | { k: 'item'; of: Source; i: number | null } | { k: 'param'; fn: string; i: number; name: string } | { k: 'unknown' }

export interface PythonTree {
  /** Every expression that stands by itself, and every value. */
  roots: Expr[]
  bindings: Map<string, Source[]>
  /** Function → names of its parameters. */
  functions: Map<string, string[]>
  /** What any function gives back. */
  returns: Expr[]
  /** `x[k] = v`: the thing that is changed, and what is put into it. */
  stored: Array<{ into: Expr; e: Expr }>
  /** `import a.b` → `a`. */
  modules: Set<string>
  /** `from a import b as c`: c → `a.b`. */
  imported: Map<string, string>
}

type Token = { k: 'name' | 'num' | 'op' | 'nl' | 'end'; v: string } | { k: 'str'; v: string; e: Expr }

class NotRead extends Error {}
const no = (): never => {
  throw new NotRead()
}

/** More than anyone writes on a command line. */
const MAX_TOKENS = 30_000
const MAX_DEPTH = 60

const OPERATOR_RE = /^(?:\*\*=|\/\/=|>>=|<<=|\.\.\.|:=|->|==|!=|<=|>=|[-+*/%&|^@]=|\*\*|\/\/|<<|>>|[-+*/%&|^~@()[\]{},:.;=<>])/
const NAME_RE = /^[\p{L}_][\p{L}\p{N}_]*/u

/** `strings`: the plain strings of the program, by the place of their `''` in the code (program-text.ts). */
function tokensOf(code: string, strings: ReadonlyMap<number, string>, depth: number): Token[] {
  const out: Token[] = []
  let open = 0
  for (let i = 0; i < code.length; ) {
    if (out.length > MAX_TOKENS) no()
    const c = code[i]
    if (c === '\n') {
      if (open === 0) out.push({ k: 'nl', v: '\n' })
      i++
    } else if (/\s/.test(c)) i++
    else if (c === '\\' && code[i + 1] === '\n') i += 2
    else if (c === '"' || c === "'") {
      const s = stringAt(code, i, strings)
      out.push({ k: 'str', v: '', e: { t: 'str', s: s.text } })
      i = s.end
    } else if (/\d/.test(c) || (c === '.' && /\d/.test(code[i + 1] ?? ''))) {
      const n = /^[\d.][\w.]*/.exec(code.slice(i, i + 60))![0]
      out.push({ k: 'num', v: n })
      i += n.length
    } else {
      const name = NAME_RE.exec(code.slice(i, i + 200))?.[0]
      if (name) {
        const at = i + name.length
        const next = code[at]
        if ((next === '"' || next === "'") && /^(?:r|b|u|f|br|rb|fr|rf)$/i.test(name)) {
          if (/f/i.test(name)) {
            const f = formatted(code, at, /r/i.test(name), depth)
            out.push({ k: 'str', v: 'f', e: f.e })
            i = f.end
          } else {
            const s = stringAt(code, at, strings)
            out.push({ k: 'str', v: '', e: { t: 'str', s: s.text } })
            i = s.end
          }
          continue
        }
        out.push({ k: 'name', v: name })
        i = at
        continue
      }
      const op = OPERATOR_RE.exec(code.slice(i, i + 3))?.[0] ?? no()
      if ('([{'.includes(op)) open++
      else if (')]}'.includes(op)) open--
      out.push({ k: 'op', v: op })
      i += op.length
    }
  }
  out.push({ k: 'nl', v: '\n' }, { k: 'end', v: '' })
  return out
}

/** A plain string: one that program-text.ts has read, or one inside `{…}` of an f-string. */
function stringAt(code: string, at: number, strings: ReadonlyMap<number, string>): { text: string; end: number } {
  const known = strings.get(at)
  if (known !== undefined) return { text: known, end: at + 2 }
  const end = endOfString(code, at)
  const size = code.startsWith(code[at].repeat(3), at) ? 3 : 1
  const text = code.slice(at + size, end - size)
  return text.includes('\\') ? no() : { text, end }
}

function endOfString(code: string, at: number): number {
  const quote = code.startsWith(code[at].repeat(3), at) ? code[at].repeat(3) : code[at]
  for (let k = at + quote.length; k < code.length; k++) {
    if (code[k] === '\\') k++
    else if (code.startsWith(quote, k)) return k + quote.length
  }
  return no()
}

const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', '\\': '\\', "'": "'", '"': '"', '\n': '' }

/** An f-string whose quote stands at `at`. */
function formatted(code: string, at: number, raw: boolean, depth: number): { e: Expr; end: number } {
  if (depth > 4) no()
  const end = endOfString(code, at)
  const size = code.startsWith(code[at].repeat(3), at) ? 3 : 1
  const to = end - size
  const parts: Array<string | Expr> = []
  let text = ''
  for (let k = at + size; k < to; k++) {
    const c = code[k]
    if (c === '\\' && !raw) {
      const by = ESCAPES[code[++k]]
      text += by ?? no()
    } else if ((c === '{' || c === '}') && code[k + 1] === c) {
      text += c
      k++
    } else if (c === '}') no()
    else if (c === '{') {
      if (text) parts.push(text)
      text = ''
      let level = 0
      let cut = -1
      let j = k + 1
      for (; j < to; j++) {
        const x = code[j]
        if (x === '"' || x === "'") j = endOfString(code, j) - 1
        else if ('([{'.includes(x)) level++
        else if (x === '}' && level === 0) break
        else if (')]}'.includes(x)) level--
        else if (level === 0 && cut < 0 && (x === ':' || (x === '!' && code[j + 1] !== '='))) cut = j
      }
      if (j >= to) no()
      const inner = code.slice(k + 1, cut < 0 ? j : cut).replace(/(?<![=!<>])=\s*$/, '')
      const e = new Parser(tokensOf(inner, new Map(), depth + 1)).only()
      // `{x:>8}`, `{x!r}`: what comes out is not the text of x itself. A width can hold values of its own: `{x:{w}}`.
      const shown = cut < 0 ? '' : code.slice(cut, j)
      if (shown.includes('{')) no()
      parts.push(cut < 0 ? e : { t: 'other', es: [e] })
      k = j
    } else text += c
  }
  if (text) parts.push(text)
  return { e: { t: 'fstr', parts }, end }
}

const KEYWORDS = new Set(['and', 'or', 'not', 'in', 'is', 'if', 'else', 'for', 'lambda', 'as', 'from', 'import', 'def', 'class', 'return', 'while', 'with', 'try', 'except', 'finally', 'raise', 'assert', 'del', 'pass', 'break', 'continue', 'elif', 'global', 'nonlocal', 'yield', 'await', 'async'])
const CONSTANTS = new Set(['None', 'True', 'False'])

class Parser {
  private i = 0
  private depth = 0
  readonly tree: PythonTree = { roots: [], bindings: new Map(), functions: new Map(), returns: [], stored: [], modules: new Set(), imported: new Map() }
  constructor(private readonly tokens: Token[]) {}

  /** One expression and nothing else. Used for `{…}`, where nothing can be bound. */
  only(): Expr {
    const e = this.expressions()
    while (this.peek().k === 'nl') this.i++
    if (this.peek().k !== 'end' || this.tree.bindings.size > 0) no()
    return e
  }

  private peek(ahead = 0): Token {
    return this.tokens[Math.min(this.i + ahead, this.tokens.length - 1)]
  }
  private at(...values: string[]): boolean {
    const t = this.peek()
    return (t.k === 'op' || t.k === 'name') && values.includes(t.v)
  }
  private take(value: string): boolean {
    if (!this.at(value)) return false
    this.i++
    return true
  }
  private need(value: string): void {
    if (!this.take(value)) no()
  }
  private name(): string {
    const t = this.peek()
    if (t.k !== 'name' || KEYWORDS.has(t.v) || CONSTANTS.has(t.v)) no()
    this.i++
    return t.v
  }

  // ── statements ────────────────────────────────────────────────────────────

  program(): PythonTree {
    while (this.peek().k !== 'end') {
      if (this.peek().k === 'nl' || this.take(';')) {
        if (this.peek().k === 'nl') this.i++
        continue
      }
      this.statement()
      // After `if x:` a statement may follow on the same line.
      if (this.peek().k !== 'nl' && !this.at(';') && !this.after(':')) no()
    }
    return this.tree
  }

  private after(value: string): boolean {
    const t = this.tokens[this.i - 1]
    return t?.k === 'op' && t.v === value
  }
  private root(e: Expr): Expr {
    this.tree.roots.push(e)
    return e
  }
  private bindName(name: string, source: Source): void {
    const all = this.tree.bindings.get(name)
    if (all) all.push(source)
    else this.tree.bindings.set(name, [source])
  }

  private bind(target: Expr, source: Source): void {
    if (target.t === 'name') this.bindName(target.id, source)
    else if (target.t === 'list') {
      const starred = target.es.some((e) => e.t === 'star')
      target.es.forEach((e, i) => this.bind(e.t === 'star' ? e.e : e, e.t === 'star' ? source : { k: 'item', of: source, i: starred ? null : i }))
    } else if (target.t === 'index' && source.k === 'val') {
      this.root(target)
      for (const i of target.i) this.tree.stored.push({ into: target.o, e: i })
      this.tree.stored.push({ into: target.o, e: source.e })
    } else no()
  }

  private statement(): void {
    const t = this.peek()
    if (t.k !== 'name') return this.simple()
    switch (t.v) {
      case 'import':
        this.i++
        do {
          const first = this.name()
          while (this.take('.')) this.name()
          if (this.at('as')) no()
          this.tree.modules.add(first)
        } while (this.take(','))
        return
      case 'from': {
        this.i++
        let module = this.name()
        while (this.take('.')) module += '.' + this.name()
        this.need('import')
        const bracket = this.take('(')
        do {
          if (bracket && this.at(')')) break
          const what = this.name()
          this.tree.imported.set(this.take('as') ? this.name() : what, `${module}.${what}`)
        } while (this.take(','))
        if (bracket) this.need(')')
        return
      }
      case 'def':
        this.i++
        return this.definition()
      case 'for': {
        this.i++
        const target = this.targets()
        this.need('in')
        this.bind(target, { k: 'item', of: { k: 'val', e: this.root(this.expressions()) }, i: null })
        return this.need(':')
      }
      case 'if':
      case 'elif':
      case 'while':
        this.i++
        this.root(this.expression())
        return this.need(':')
      case 'else':
      case 'try':
      case 'finally':
        this.i++
        return this.need(':')
      case 'except':
        this.i++
        if (!this.at(':')) {
          this.root(this.expressions())
          if (this.take('as')) this.bindName(this.name(), { k: 'val', e: { t: 'other', es: [] } })
        }
        return this.need(':')
      case 'with':
        this.i++
        do {
          const e = this.root(this.expression())
          if (this.take('as')) this.bind(this.target(), { k: 'val', e })
        } while (this.take(','))
        return this.need(':')
      case 'return':
        this.i++
        if (this.peek().k !== 'nl' && !this.at(';')) this.tree.returns.push(this.root(this.expressions()))
        return
      case 'assert':
        this.i++
        this.root(this.expressions())
        return
      case 'raise':
        this.i++
        if (this.peek().k === 'nl' || this.at(';')) return
        this.root(this.expression())
        if (this.take('from')) this.root(this.expression())
        return
      case 'del': {
        this.i++
        const gone = this.root(this.expressions())
        // What stood behind it moves up.
        for (const e of gone.t === 'list' ? gone.es : [gone]) if (e.t === 'index') this.tree.stored.push({ into: e.o, e: { t: 'other', es: [] } })
        return
      }
      case 'global':
      case 'nonlocal':
        this.i++
        do this.name()
        while (this.take(','))
        return
      case 'pass':
      case 'break':
      case 'continue':
        this.i++
        return
      default:
        return this.simple()
    }
  }

  private definition(): void {
    const fn = this.name()
    if (this.tree.functions.has(fn)) no()
    this.need('(')
    const params: string[] = []
    while (!this.take(')')) {
      if (this.take('/')) {
        this.take(',')
        continue
      }
      const all = this.take('*') || this.take('**')
      if (all && this.take(',')) continue
      const name = this.name()
      if (this.take(':')) this.root(this.expression())
      this.bindName(name, all ? { k: 'unknown' } : { k: 'param', fn, i: params.length, name })
      // What follows `*args` is given by its name.
      params.push(name)
      if (this.take('=')) this.bindName(name, { k: 'val', e: this.root(this.expression()) })
      if (!this.at(')')) this.need(',')
    }
    if (this.take('->')) this.root(this.expression())
    this.need(':')
    this.tree.functions.set(fn, params)
  }

  /** `a = b = c`, `a += b`, `a: str = b`, or an expression. */
  private simple(): void {
    const first = this.expressions()
    if (this.take(':')) {
      this.root(this.expression())
      if (this.take('=')) this.bind(first, { k: 'val', e: this.root(this.expressions()) })
      return
    }
    const op = this.peek()
    if (op.k === 'op' && /^(?:[-+*/%&|^@]|\*\*|\/\/|<<|>>)=$/.test(op.v)) {
      this.i++
      const value = this.root(this.expressions())
      // `list += [x]` changes the list itself.
      this.tree.stored.push({ into: first, e: value })
      return this.bind(first, { k: 'val', e: { t: 'bin', op: op.v.slice(0, -1), l: first, r: value } })
    }
    const targets = [first]
    while (this.take('=')) targets.push(this.expressions())
    const value = this.root(targets.pop()!)
    for (const target of targets) this.bind(target, { k: 'val', e: value })
  }

  private target(): Expr {
    return this.take('*') ? { t: 'star', e: this.postfix() } : this.postfix()
  }
  /** `a, (b, c)` before `in`. */
  private targets(): Expr {
    const es = [this.target()]
    let comma = false
    while (this.take(',')) {
      comma = true
      if (this.at('in')) break
      es.push(this.target())
    }
    return comma ? { t: 'list', es } : es[0]
  }

  // ── expressions ───────────────────────────────────────────────────────────

  private expressions(): Expr {
    const one = (): Expr => (this.take('*') ? { t: 'star', e: this.expression() } : this.expression())
    const es = [one()]
    let comma = false
    while (this.take(',')) {
      comma = true
      const t = this.peek()
      if (t.k === 'nl' || t.k === 'end' || this.at('=', ';', ':', ')', ']', '}')) break
      es.push(one())
    }
    return comma || es[0].t === 'star' ? { t: 'list', es } : es[0]
  }

  private expression(): Expr {
    if (++this.depth > MAX_DEPTH) no()
    let e: Expr
    if (this.take('lambda')) {
      while (!this.at(':')) {
        if (!this.take('*')) this.take('**')
        this.bindName(this.name(), { k: 'unknown' })
        if (this.take('=')) this.root(this.expression())
        this.take(',')
      }
      this.need(':')
      e = { t: 'lambda', body: this.expression() }
    } else {
      e = this.or()
      if (this.at(':=')) {
        this.i++
        const value = this.expression()
        this.bind(e, { k: 'val', e: value })
        e = value
      } else if (this.take('if')) {
        const test = this.or()
        this.need('else')
        e = { t: 'either', es: [e, this.expression()], test: [test] }
      }
    }
    this.depth--
    return e
  }

  private or(): Expr {
    const es = [this.not()]
    while (this.take('or') || this.take('and')) es.push(this.not())
    return es.length > 1 ? { t: 'either', es, test: [] } : es[0]
  }

  private not(): Expr {
    if (this.take('not')) {
      if (++this.depth > MAX_DEPTH) no()
      const e: Expr = { t: 'other', es: [this.not()] }
      this.depth--
      return e
    }
    const es = [this.binary(0)]
    for (;;) {
      if (this.at('not')) {
        this.i++
        this.need('in')
      } else if (this.take('is')) this.take('not')
      else if (!['<', '>', '==', '>=', '<=', '!=', 'in'].some((op) => this.take(op))) break
      es.push(this.binary(0))
    }
    return es.length > 1 ? { t: 'other', es } : es[0]
  }

  private static readonly LEVELS = [['|', '^', '&', '<<', '>>'], ['+', '-'], ['*', '/', '//', '%', '@']]
  private binary(level: number): Expr {
    const ops = Parser.LEVELS[level]
    if (!ops) return this.unary()
    let l = this.binary(level + 1)
    for (let t = this.peek(); t.k === 'op' && ops.includes(t.v); t = this.peek()) {
      this.i++
      l = { t: 'bin', op: t.v, l, r: this.binary(level + 1) }
    }
    return l
  }

  private unary(): Expr {
    if (this.take('-') || this.take('+') || this.take('~')) {
      if (++this.depth > MAX_DEPTH) no()
      const e: Expr = { t: 'other', es: [this.unary()] }
      this.depth--
      return e
    }
    const e = this.postfix()
    return this.take('**') ? { t: 'other', es: [e, this.unary()] } : e
  }

  private postfix(): Expr {
    let e = this.atom()
    for (;;) {
      if (this.take('.')) e = { t: 'attr', o: e, n: this.name() }
      else if (this.take('(')) e = { t: 'call', f: e, a: this.args() }
      else if (this.take('[')) {
        const i: Expr[] = []
        let slice = false
        while (!this.take(']')) {
          if (this.take(':')) slice = true
          else if (!this.take(',')) i.push(this.expression())
        }
        e = slice ? { t: 'index', o: e, i, slice } : { t: 'index', o: e, i }
      } else return e
    }
  }

  private args(): Arg[] {
    const out: Arg[] = []
    while (!this.take(')')) {
      const t = this.peek()
      const next = this.peek(1)
      if (this.take('*')) out.push({ e: this.expression(), star: 1 })
      else if (this.take('**')) out.push({ e: this.expression(), star: 2 })
      else if (t.k === 'name' && next.k === 'op' && next.v === '=') {
        this.i += 2
        out.push({ e: this.expression(), name: t.v })
      } else {
        const e = this.expression()
        out.push({ e: this.at('for') ? this.comprehension([e]) : e })
      }
      if (!this.at(')')) this.need(',')
    }
    return out
  }

  private comprehension(es: Expr[]): Expr {
    const from: Expr[] = []
    while (this.take('for')) {
      const target = this.targets()
      this.need('in')
      const over = this.or()
      from.push(over)
      this.bind(target, { k: 'item', of: { k: 'val', e: over }, i: null })
      while (this.take('if')) from.push(this.or())
    }
    return { t: 'comp', es, from }
  }

  private atom(): Expr {
    const t = this.peek()
    if (t.k === 'num') {
      this.i++
      return { t: 'num', s: t.v }
    }
    if (t.k === 'str') {
      const parts: Array<string | Expr> = []
      let plain = true
      for (let s = this.peek(); s.k === 'str'; s = this.peek()) {
        if (s.e.t === 'fstr') {
          parts.push(...s.e.parts)
          plain = false
        } else if (s.e.t === 'str') parts.push(s.e.s)
        this.i++
      }
      return plain ? { t: 'str', s: parts.join('') } : { t: 'fstr', parts }
    }
    if (this.take('...')) return { t: 'other', es: [] }
    if (this.take('(')) {
      if (this.take(')')) return { t: 'list', es: [] }
      const e = this.expressions()
      const out = this.at('for') ? this.comprehension([e]) : e
      this.need(')')
      return out
    }
    if (this.take('[')) {
      if (this.take(']')) return { t: 'list', es: [] }
      const e = this.expressions()
      const out: Expr = this.at('for') ? this.comprehension([e]) : e.t === 'list' && this.tokens[this.i - 1].v !== ']' && this.tokens[this.i - 1].v !== ')' ? e : this.inBrackets(e)
      this.need(']')
      return out
    }
    if (this.take('{')) return this.braces()
    if (t.k === 'name') {
      if (CONSTANTS.has(t.v)) {
        this.i++
        return { t: 'other', es: [] }
      }
      return { t: 'name', id: this.name() }
    }
    return no()
  }

  /** `[(a, b)]` is a list with one pair in it, `[a, b]` a list of two. */
  private inBrackets(e: Expr): Expr {
    return e.t === 'list' && this.commas(e) ? e : { t: 'list', es: [e] }
  }
  /** The list in hand was made of commas that stand directly in these brackets. */
  private commas(e: Expr & { t: 'list' }): boolean {
    let level = 0
    for (let k = this.i - 1; k >= 0; k--) {
      const t = this.tokens[k]
      if (t.k !== 'op') continue
      if (')]}'.includes(t.v)) level++
      else if ('([{'.includes(t.v) && level-- === 0) return false
      else if (t.v === ',' && level === 0) return true
    }
    return e.es.length > 1
  }

  private braces(): Expr {
    const ks: Expr[] = []
    const vs: Expr[] = []
    const rest: Expr[] = []
    let isSet = false
    while (!this.take('}')) {
      if (this.take('**')) rest.push(this.expression())
      else {
        const k = this.take('*') ? ({ t: 'star', e: this.expression() } as Expr) : this.expression()
        ks.push(k)
        if (this.take(':')) vs.push(this.expression())
        else isSet = true
        if (this.at('for')) {
          const e = this.comprehension([...ks, ...vs])
          this.need('}')
          return e
        }
      }
      if (!this.at('}')) this.need(',')
    }
    if (isSet) return vs.length > 0 || rest.length > 0 ? no() : { t: 'list', es: ks }
    return { t: 'dict', ks, vs, rest }
  }
}

/** null = the program holds something that is not read here. */
export function pythonTree(code: string, literals: ReadonlyArray<{ text: string; at?: number }>): PythonTree | null {
  const strings = new Map(literals.flatMap((l) => (l.at === undefined ? [] : [[l.at, l.text] as const])))
  try {
    return new Parser(tokensOf(code, strings, 0)).program()
  } catch (e) {
    if (e instanceof NotRead) return null
    throw e
  }
}
