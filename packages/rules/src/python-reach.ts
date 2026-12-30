import { noteFailure } from './unread'
import { pythonTree, type Arg, type Expr, type PythonTree, type Source } from './python-tree'

/**
 * Which strings of a Python program can be a path (2026-12-29).
 *
 * A program that edits a test file carries the names `.env` and
 * `.claude/settings.json` in the text it puts there. It opens the test file and
 * nothing else. So the program is followed backwards: from every place that
 * takes a path, or that is not known here, to the strings that can arrive
 * there. All others are only text.
 *
 * Where the way of a value cannot be followed, the answer is null, and every
 * string that looks like a path counts, as before. Followed too far is fine: a
 * list that is changed anywhere holds everything that is put into it.
 */
export interface PythonReach {
  /** They can be a path, a pattern for paths, or an argument of something not known here. */
  used: string[]
  /** They are printed. */
  printed: string[]
}

class Lost extends Error {}
const lost = (): never => {
  throw new Lost()
}

const set = (words: string) => new Set(words.trim().split(/\s+/))

/** They take a text and give back a value. None of them opens, starts or loads anything. */
const PLAIN_FUNCTIONS = set(`
  len str int float bool repr ascii sorted reversed enumerate zip range list dict set tuple frozenset min max sum any all abs round
  isinstance issubclass type ord chr hex oct bin next iter bytes bytearray hash id divmod format hasattr callable slice pow print exit quit input
`)
const EXCEPTION_RE = /^(?:[A-Z]\w*(?:Error|Exception|Exit|Interrupt|Iteration)|Exception)$/
/** What comes out holds none of the text that goes in. */
const NUMBERS = set('len int float bool range any all abs round isinstance issubclass ord hash id hasattr callable')

/** Modules in which no function takes a path or runs anything. */
const PLAIN_MODULES = set('re json time datetime math random textwrap html difflib string itertools collections copy statistics unicodedata fnmatch hashlib csv argparse')
const PLAIN_MEMBERS = set('sys.exit sys.stdin.read sys.stdin.readline sys.stdin.readlines sys.stdin.buffer.read sys.stdout.write sys.stderr.write sys.stdout.flush sys.stdout.reconfigure yaml.safe_load toml.loads tomllib.loads functools.lru_cache functools.reduce')
/** Values of a module, not functions of it. */
const PLAIN_VALUES_RE = /^(?:sys\.(?:argv|stdin|stdout|stderr|stdin\.buffer|stdout\.buffer|version|version_info|platform|maxsize|executable)|os\.(?:sep|linesep|pathsep|curdir|name|path)|re\.[A-Z]+|string\.\w+|math\.\w+|subprocess\.(?:PIPE|DEVNULL|STDOUT)|json\.JSONDecodeError|datetime\.\w+|datetime\.datetime\.\w+)$/

/** Methods of a text, a list, a dictionary, a pattern, a match, an open file, a date. */
const PLAIN_METHODS = set(`
  count index find rfind rindex startswith endswith split rsplit splitlines partition rpartition join strip lstrip rstrip lower upper title
  capitalize casefold swapcase center ljust rjust zfill format encode decode isdigit isalpha isalnum isspace isupper islower isidentifier
  isdecimal isnumeric translate expandtabs removeprefix removesuffix hex
  append extend insert add update setdefault get pop remove sort reverse copy clear keys values items discard union intersection difference
  issubset issuperset popitem most_common elements appendleft popleft
  search match fullmatch findall finditer sub subn group groups groupdict start end span expand
  read readline readlines write writelines close seek tell flush write_text write_bytes read_text read_bytes
  exists is_file is_dir stat iterdir resolve absolute expanduser as_posix mkdir
  hexdigest digest isoformat strftime timestamp total_seconds date writerow writerows writeheader getvalue
  add_argument parse_args
`)
const NUMBER_METHODS = set('count index find rfind rindex startswith endswith isdigit isalpha isalnum isspace isupper islower isidentifier isdecimal isnumeric start end span write write_text write_bytes tell seek exists is_file is_dir')
/** They put what they are given into the thing they belong to. */
const PUTS_ONE = set('append add appendleft')
const PUTS = set('extend insert update setdefault add_argument')
/** They change the order. */
const MOVES = set('reverse pop remove sort popleft popitem discard')
/** What a file holds: also what the program itself has written there. */
const READS = set('read readline readlines read_text read_bytes')
const READING_MEMBERS_RE = /^(?:json\.load|csv\.(?:reader|DictReader)|yaml\.safe_load|toml\.load|tomllib\.load)$/
const WRITES = set('write writelines write_text write_bytes writerow writerows')
const WRITING_MEMBERS_RE = /^(?:json|yaml|toml)\.dump$/
/** The same items in a list of another kind. */
const PASSES_ITEMS = set('sorted reversed list tuple set frozenset iter')

/** One step into a list or a dictionary: number i, the value of a key, or any of them. */
type Step = number | string | null

const MAX_STEPS = 20_000

/** `a.b.c` → `a.b.c`; null when it does not begin with a name. */
function dotted(e: Expr): string | null {
  if (e.t === 'name') return e.id
  if (e.t !== 'attr') return null
  const o = dotted(e.o)
  return o === null ? null : `${o}.${e.n}`
}

function childrenOf(e: Expr): Expr[] {
  switch (e.t) {
    case 'fstr':
      return e.parts.filter((p): p is Expr => typeof p !== 'string')
    case 'attr':
      return [e.o]
    case 'call':
      return [e.f, ...e.a.map((a) => a.e)]
    case 'index':
      return [e.o, ...e.i]
    case 'bin':
      return [e.l, e.r]
    case 'either':
      return [...e.es, ...e.test]
    case 'list':
    case 'other':
      return e.es
    case 'dict':
      return [...e.ks, ...e.vs, ...e.rest]
    case 'star':
      return [e.e]
    case 'lambda':
      return [e.body]
    case 'comp':
      return [...e.es, ...e.from]
    default:
      return []
  }
}

class Reach {
  readonly used = new Set<string>()
  readonly printed = new Set<string>()
  /** Calls of the functions of the program itself. */
  private readonly calls = new Map<string, Arg[][]>()
  private readonly puts: Array<{ into: Expr; e: Expr; one: boolean }> = []
  /** What is put into the thing a name stands for: `one` = as one item of it. */
  private readonly put = new Map<string, Array<{ e: Expr; one: boolean }>>()
  private readonly group = new Map<string, string>()
  /** What the program writes into files. */
  private readonly written: Expr[] = []
  /** Its functions that are given to something as a value: anything can call them. */
  private readonly given = new Set<string>()
  private steps = 0

  constructor(private readonly tree: PythonTree) {}

  run(): PythonReach {
    const { tree } = this
    for (const name of [...tree.bindings.keys(), ...tree.functions.keys(), ...tree.imported.keys()]) {
      if (name === 'print' || name === 'open' || tree.modules.has(name)) lost()
    }
    for (const name of tree.functions.keys()) if (tree.bindings.has(name)) lost()
    const sinks: Array<{ e: Expr; printed: boolean }> = []
    for (const e of tree.roots) this.look(e, sinks)
    this.findGroups()
    for (const p of this.puts) this.putInto(p.into, p.e, p.one)
    for (const s of tree.stored) this.putInto(s.into, s.e, false)
    for (const s of sinks) this.collect(s.e, [], s.printed ? this.printed : this.used, new Set())
    return { used: [...this.used], printed: [...this.printed] }
  }

  // ── what the calls do ─────────────────────────────────────────────────────

  private look(e: Expr, sinks: Array<{ e: Expr; printed: boolean }>): void {
    if (++this.steps > MAX_STEPS) lost()
    const down = (x: Expr) => this.look(x, sinks)
    const sink = (...es: Expr[]) => sinks.push(...es.map((x) => ({ e: x, printed: false })))
    if (e.t === 'name') return this.asValue(e.id)
    if (e.t === 'attr') {
      const name = this.memberOf(e)
      return name === null ? down(e.o) : PLAIN_VALUES_RE.test(name) || /^os\.path\.\w+$/.test(name) ? undefined : lost()
    }
    // `Path(a) / b`
    if (e.t === 'bin' && e.op === '/') sink(e.l, e.r)
    if (e.t !== 'call') return childrenOf(e).forEach(down)
    const args = e.a.map((a) => a.e)
    args.forEach(down)
    const f = e.f
    if (f.t === 'name') {
      if (this.tree.functions.has(f.id)) {
        const all = this.calls.get(f.id)
        if (all) all.push(e.a)
        else this.calls.set(f.id, [e.a])
      } else if (f.id === 'print') {
        for (const a of e.a) if (a.name !== 'file') sinks.push({ e: a.e, printed: true })
        if (e.a.some((a) => a.name === 'file' || a.star === 2)) this.written.push(...args)
      } else if (this.tree.imported.has(f.id)) {
        if (!this.isPlainMember(this.tree.imported.get(f.id)!)) sink(...args)
      } else if (!this.tree.bindings.has(f.id) && (PLAIN_FUNCTIONS.has(f.id) || EXCEPTION_RE.test(f.id))) return
      else sink(...args)
      return
    }
    if (f.t !== 'attr') {
      down(f)
      return void sink(...args)
    }
    const member = this.memberOf(f)
    if (member !== null) {
      // `io.StringIO()`: a text that is put together in pieces.
      if (/^io\.(?:String|Bytes)IO$/.test(member)) lost()
      if (WRITING_MEMBERS_RE.test(member)) this.written.push(...args)
      if (/^sys\.std(?:out|err)\.write$/.test(member)) sinks.push(...args.map((x) => ({ e: x, printed: true })))
      else if (!this.isPlainMember(member)) sink(...args)
      return
    }
    down(f.o)
    if (WRITES.has(f.n)) this.written.push(...args)
    // `path.replace(b)` gives a file another name, `text.replace(a, b)` does not.
    if (!PLAIN_METHODS.has(f.n) && !(f.n === 'replace' && args.length > 1 && e.a.every((a) => !a.star))) sink(...args)
    if (MOVES.has(f.n)) this.puts.push({ into: f.o, e: { t: 'other', es: args }, one: false })
    if (PUTS_ONE.has(f.n) || PUTS.has(f.n)) for (const a of e.a) this.puts.push({ into: f.o, e: a.e, one: PUTS_ONE.has(f.n) && !a.star })
  }

  /** `os.path.join` when `os` is a module, `now` of `from datetime import datetime`; else null. */
  private memberOf(e: Expr & { t: 'attr' }): string | null {
    const name = dotted(e)
    if (name === null) return null
    const first = name.slice(0, name.indexOf('.'))
    if (this.tree.modules.has(first)) return name
    const from = this.tree.imported.get(first)
    return from === undefined ? null : from + name.slice(first.length)
  }

  private isPlainMember(name: string): boolean {
    return PLAIN_MEMBERS.has(name) || (PLAIN_MODULES.has(name.slice(0, name.indexOf('.'))) && !/FileType|file_digest/.test(name))
  }

  /** A name that is not called: a function given away as a value could be given anything. */
  private asValue(name: string): void {
    const { bindings, functions, imported, modules } = this.tree
    if (bindings.has(name)) return
    if (functions.has(name)) return void this.given.add(name)
    if (modules.has(name)) lost()
    if (imported.has(name)) return this.isPlainMember(imported.get(name)!) ? undefined : lost()
    if (!(PLAIN_FUNCTIONS.has(name) && name !== 'print') && !EXCEPTION_RE.test(name) && !/^__(?:file|name|doc)__$/.test(name)) lost()
  }

  // ── what is put into lists ────────────────────────────────────────────────

  private groupOf(name: string): string {
    let at = name
    for (let next = this.group.get(at); next !== undefined && next !== at; next = this.group.get(at)) at = next
    return at
  }

  /** `b = a`, `for b in a`, `f(a)`: what is put into one of them is in the other too. */
  private findGroups(): void {
    const join = (name: string, e: Expr): void => {
      if (++this.steps > MAX_STEPS) lost()
      if (e.t === 'name') {
        const [a, b] = [this.groupOf(name), this.groupOf(e.id)]
        if (a !== b) this.group.set(a, b)
      }
      childrenOf(e).forEach((x) => join(name, x))
    }

    for (const [name, sources] of this.tree.bindings) {
      for (let s of sources) {
        while (s.k === 'item') s = s.of
        if (s.k === 'val') join(name, s.e)
        else if (s.k === 'param') {
          const { fn, i, name: param } = s
          for (const args of this.calls.get(fn) ?? []) {
            const loose = args.some((a) => a.star)
            args.forEach((a, k) => (loose || a.name === param || (a.name === undefined && k === i)) && join(name, a.e))
          }
        }
      }
    }
    // A function gives back a list it holds: the name it is kept under is bound to the call.
    for (const fn of this.tree.functions.keys()) for (const r of this.tree.returns) join(fn, r)
  }

  private putInto(into: Expr, e: Expr, one: boolean): void {
    let root = into
    while (root.t === 'attr' || root.t === 'index' || (root.t === 'call' && root.f.t === 'attr')) root = root.t === 'call' ? (root.f as Expr & { t: 'attr' }).o : root.o
    // `[].append(x)`: nothing holds it afterwards.
    if (root.t !== 'name') return root.t === 'list' || root.t === 'dict' || root.t === 'str' ? undefined : lost()
    const key = this.groupOf(root.id)
    const entry = { e, one: one && into === root }
    const all = this.put.get(key)
    if (all) all.push(entry)
    else this.put.set(key, [entry])
  }

  // ── where a value comes from ──────────────────────────────────────────────

  /** Adds every string that can be in `e`, or in the part of it that `path` leads to. */
  private collect(e: Expr, path: Step[], out: Set<string>, seen: Set<string>): void {
    if (++this.steps > MAX_STEPS) lost()
    const all = (es: Expr[]) => es.forEach((x) => this.collect(x, [], out, seen))
    switch (e.t) {
      case 'str':
        out.add(e.s)
        return
      case 'num':
        return
      case 'name':
        return this.collectName(e.id, path, out, seen)
      case 'either':
        return e.es.forEach((x) => this.collect(x, path, out, seen))
      case 'star':
        return this.collect(e.e, [null, ...path], out, seen)
      case 'fstr':
        for (const p of e.parts) if (typeof p === 'string') out.add(p)
        return all(childrenOf(e))
      case 'index': {
        const [i] = e.i
        const step: Step = e.i.length !== 1 ? null : i.t === 'num' ? Number(i.s) : i.t === 'str' ? i.s : null
        // `x[1:]` moves the places, and gives a list again.
        if (e.slice) return this.collect(e.o, typeof path[0] === 'number' ? [null, ...path.slice(1)] : path, out, seen)
        return this.collect(e.o, [step, ...path], out, seen)
      }
      case 'list': {
        const [step, ...rest] = path
        if (path.length === 0) return all(e.es)
        if (typeof step === 'number' && step >= 0 && !e.es.some((x) => x.t === 'star')) return e.es[step] && this.collect(e.es[step], rest, out, seen)
        return e.es.forEach((x) => this.collect(x, x.t === 'star' ? path : rest, out, seen))
      }
      case 'dict': {
        const [step, ...rest] = path
        const at = typeof step === 'string' && e.rest.length === 0 && e.ks.every((k) => k.t === 'str') ? e.ks.map((k) => (k.t === 'str' ? k.s : '')).lastIndexOf(step) : -1
        if (at >= 0) return this.collect(e.vs[at], rest, out, seen)
        return all(childrenOf(e))
      }
      case 'comp':
        if (e.es.length === 1 && path.length > 0) return this.collect(e.es[0], path.slice(1), out, seen)
        return all(e.es)
      case 'call':
        return this.collectCall(e, path, out, seen)
      case 'attr': {
        const member = this.memberOf(e)
        return member === null ? this.collect(e.o, [], out, seen) : undefined
      }
      case 'lambda':
        return all([e.body])
      default:
        return all(childrenOf(e))
    }
  }

  private collectCall(e: Expr & { t: 'call' }, path: Step[], out: Set<string>, seen: Set<string>): void {
    const args = e.a.map((a) => a.e)
    const all = (es: Expr[]) => es.forEach((x) => this.collect(x, [], out, seen))
    if (e.f.t === 'name') {
      const { id } = e.f
      if (this.tree.functions.has(id)) return this.collectReturns(path, out, seen)
      const plain = !this.tree.bindings.has(id) && !this.tree.imported.has(id)
      if (id === 'open') this.collectWritten(out, seen)
      if (plain && NUMBERS.has(id)) return
      if (plain && args.length > 0 && !e.a.some((a) => a.star)) {
        const [step, ...rest] = path
        if (PASSES_ITEMS.has(id)) return this.collect(args[0], typeof step === 'number' ? [null, ...rest] : path, out, seen)
        if (id === 'enumerate' && path.length > 1) return rest[0] === 0 ? undefined : this.collect(args[0], [null, ...rest.slice(1)], out, seen)
        if (id === 'zip' && typeof rest[0] === 'number' && args[rest[0]]) return this.collect(args[rest[0]], [null, ...rest.slice(1)], out, seen)
      }
      return all(args)
    }
    if (e.f.t !== 'attr') return all([e.f, ...args])
    const member = this.memberOf(e.f)
    if (member !== null) {
      if (READING_MEMBERS_RE.test(member)) this.collectWritten(out, seen)
      return all(args)
    }
    if (NUMBER_METHODS.has(e.f.n)) return
    if (READS.has(e.f.n)) this.collectWritten(out, seen)
    const { o } = e.f
    if (e.f.n === 'items' && path.length > 1 && o.t === 'dict' && o.rest.length === 0) {
      return (path[1] === 0 ? o.ks : path[1] === 1 ? o.vs : childrenOf(o)).forEach((x) => this.collect(x, path.slice(2), out, seen))
    }
    all([o, ...args])
  }

  /**
   * What the functions of the program give back. One that calls itself
   * (`return [walk(v) for v in x]`) comes here again for the same part: that is
   * already being collected.
   */
  private collectReturns(path: Step[], out: Set<string>, seen: Set<string>): void {
    if (path.length > 12) lost()
    const key = `() ${JSON.stringify(path)}`
    if (seen.has(key)) return
    seen.add(key)
    for (const r of this.tree.returns) this.collect(r, path, out, seen)
  }

  /** A path that comes out of a file can be one that the program has put there. */
  private collectWritten(out: Set<string>, seen: Set<string>): void {
    if (seen.has('')) return
    seen.add('')
    for (const e of this.written) this.collect(e, [], out, seen)
  }

  private collectName(name: string, path: Step[], out: Set<string>, seen: Set<string>): void {
    const key = `${name} ${JSON.stringify(path)}`
    if (seen.has(key)) return
    seen.add(key)
    // A place in a list is only known while nothing else is put into it.
    const put = this.put.get(this.groupOf(name)) ?? []
    for (const p of put) this.collect(p.e, p.one && path.length > 0 ? path.slice(1) : [], out, seen)
    const { bindings, functions, imported, modules } = this.tree
    const sources = bindings.get(name)
    if (!sources) {
      if (functions.has(name)) return this.collectReturns([], out, seen)
      if (modules.has(name) || (imported.has(name) && !this.isPlainMember(imported.get(name)!))) lost()
      return
    }
    for (const s of sources) this.collectSource(s, path.length > 0 && put.length > 0 && typeof path[0] === 'number' ? [null, ...path.slice(1)] : path, out, seen)
  }

  private collectSource(s: Source, path: Step[], out: Set<string>, seen: Set<string>): void {
    if (path.length > 12) lost()
    if (s.k === 'unknown') return lost()
    if (s.k === 'val') return this.collect(s.e, path, out, seen)
    if (s.k === 'item') return this.collectSource(s.of, [s.i, ...path], out, seen)
    if (this.given.has(s.fn)) lost()
    for (const args of this.calls.get(s.fn) ?? []) {
      const loose = args.some((a) => a.star)
      args.forEach((a, i) => {
        if (loose || a.name === s.name) this.collect(a.e, loose ? [] : path, out, seen)
        else if (a.name === undefined && i === s.i) this.collect(a.e, path, out, seen)
      })
    }
  }
}

const READ = new Map<string, PythonReach | null>()

/** `code` and `literals` as program-text.ts gives them. null = not followed. */
export function pythonReach(code: string, literals: ReadonlyArray<{ text: string; at?: number }>): PythonReach | null {
  const key = JSON.stringify([code, literals.map((l) => l.text)])
  let reach = READ.get(key)
  if (reach !== undefined) return reach
  try {
    const tree = pythonTree(code, literals)
    reach = tree && new Reach(tree).run()
  } catch (e) {
    if (!(e instanceof Lost)) noteFailure('python-reach')
    reach = null
  }
  if (READ.size > 20) READ.clear()
  READ.set(key, reach)
  return reach
}
