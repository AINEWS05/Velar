/**
 * Which strings of a JavaScript program can be a path (2026-12-29). A smaller
 * answer than python-reach.ts gives: only for programs in which every call that
 * takes a path is given one that is spelled out.
 *
 *   const file = process.argv[2]
 *   for (const l of fs.readFileSync(file, 'utf8').split('\n')) if (l.includes('.env')) n++
 *   console.log(judge({ path: '/home/u/.velar/config.json' }))
 *
 * The program opens the file it is given, and no other. The strings are
 * compared, or handed to a function that judges them.
 */

interface Parts {
  code: string
  literals: ReadonlyArray<{ text: string; at?: number }>
}

/** Functions of `fs`: all of them take a path, or a file that is open. */
const FILE_CALL = String.raw`(?:access|appendFile|chmod|chown|copyFile|cp|createReadStream|createWriteStream|exists|lchmod|link|lstat|lutimes|mkdir|mkdtemp|open|opendir|readdir|readFile|readlink|realpath|rename|rm|rmdir|stat|statfs|symlink|truncate|unlink|unwatchFile|utimes|watch|watchFile|writeFile)(?:Sync)?`
const FILE_CALL_RE = new RegExp(String.raw`(?<![\w$])${FILE_CALL}\s*\(`, 'g')
/** They take two. */
const TWO_PATHS_RE = /^(?:copyFile|cp|link|rename|symlink)/
/** Every other way to a file, or to a value that is not in the program: then the answer is null. */
const UNSEEN_RE = /\b(?:this|arguments|with|promises|readline|createInterface|Stream|fs\s*\.\s*(?:constants|glob\w*|readv?|readSync|write|writeSync))\b/
const FS_MODULE_RE = /\b(?:const|let|var)\s+fs\s*=\s*require\s*\(\s*(['"])(?:node:)?fs\1\s*\)|\bimport\s+(?:\*\s*as\s+)?fs\s+from\s*(['"])(?:node:)?fs\2|\brequire\s*\(\s*(['"])(?:node:)?fs\3\s*\)/g
const FS_NAMED_RE = /\b(?:const|let|var)\s*\{([^{}]*)\}\s*=\s*require\s*\(\s*(['"])(?:node:)?fs\2\s*\)|\bimport\s*\{([^{}]*)\}\s*from\s*(['"])(?:node:)?fs\4/g

const MAX_CALLS = 60
const MAX_CODE = 60_000

/** The arguments of the call that opens at `open`: [from, to] of each. null = it does not end. */
function argumentsAt(code: string, open: number): Array<[number, number]> | null {
  const args: Array<[number, number]> = []
  /** How deep in brackets each open template began; its text is skipped. */
  const templates: number[] = []
  let depth = 0
  let from = open + 1
  for (let i = open; i < code.length; i++) {
    const c = code[i]
    if (c === '`' || (c === '}' && templates.at(-1) === depth)) {
      if (c === '}') templates.pop()
      for (i++; i < code.length && code[i] !== '`' && !(code[i] === '$' && code[i + 1] === '{'); i++) if (code[i] === '\\') i++
      if (code[i] === '$') {
        templates.push(depth)
        i++
      }
      continue
    }
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') {
      if (--depth === 0) {
        args.push([from, i])
        return args
      }
    } else if (c === ',' && depth === 1) {
      args.push([from, i])
      from = i + 1
    }
  }
  return null
}

const PRINTS_RE = /\b(?:console\s*\.\s*\w+|process\s*\.\s*std(?:out|err)\s*\.\s*write)\s*\(/g

/**
 * The strings that a file is opened with, and those that are printed as they
 * stand. null = not known: a path comes from a list, a loop or a function.
 */
export function nodePaths({ code, literals }: Parts): string[] | null {
  if (code.length > MAX_CODE || UNSEEN_RE.test(code)) return null
  const at = new Map(literals.map((l) => [l.at, l.text]))
  // `fs` is used for nothing but its members, and none of them gets another name.
  let named = true
  const rest = code.replace(FS_NAMED_RE, (_m, a: string | undefined, _q, b: string | undefined) => {
    for (const n of (a ?? b ?? '').split(',')) if (n.trim() !== '' && !new RegExp(`^${FILE_CALL}$`).test(n.trim())) named = false
    return ' '
  })
  if (!named || /(?<![\w$.'"])fs(?![\w$'"])(?!\s*\.\s*\w+\s*\()/.test(rest.replace(FS_MODULE_RE, ' fs.x() '))) return null
  if (new RegExp(String.raw`(?<![\w$])${FILE_CALL}(?![\w$])(?!\s*\()`).test(rest)) return null

  const used = new Set<string>()
  /** Adds the strings between `from` and `to`; false = something there is not known. */
  const take = (from: number, to: number, depth = 0): boolean => {
    if (depth > 4) return false
    let text = code.slice(from, to)
    for (const l of literals) if (l.at !== undefined && l.at >= from && l.at < to) used.add(at.get(l.at)!)
    text = text
      .replace(/''/g, ' ')
      .replace(/\b(?:process\s*\.\s*(?:argv\s*\[\s*\d+\s*\]|cwd\s*\(\s*\))|os\s*\.\s*(?:tmpdir|homedir)\s*\(\s*\)|path\s*\.\s*(?:join|resolve|dirname|basename)|__dirname|__filename)/g, ' ')
      .replace(/(?<![\w$.])\d+(?![\w$])|[\s(),+?:|]/g, ' ')
    const names = text.split(/\s+/).filter(Boolean)
    return names.every((n) => {
      if (!/^[A-Za-z_$][\w$]*$/.test(n)) return false
      return valueOf(n, depth)
    })
  }
  /** A name with one value that is spelled out: `const file = process.argv[2]`, `const [dir, file] = process.argv.slice(2)`. */
  const valueOf = (name: string, depth: number): boolean => {
    const n = name.replace(/\$/g, '\\$&')
    const uses = [...code.matchAll(new RegExp(String.raw`(?<![\w$.])${n}(?![\w$])`, 'g'))]
    const set = uses.filter((m) => {
      const after = code.slice(m.index + name.length, m.index + name.length + 60)
      const before = code.slice(Math.max(0, m.index - 80), m.index)
      return /^\s*(?:=(?!=)|(?:,[\w\s,$]*)?\)?\s*=>|[-+*/|&?]{1,2}=(?!=))/.test(after) || /\b(?:const|let|var|function|catch|of|in)\b[^=;\n]*$/.test(before)
    })
    if (set.length !== 1) return false
    const m = set[0]
    if (/\bconst\s+$/.test(code.slice(Math.max(0, m.index - 20), m.index))) {
      const eq = /^\s*=(?!=)\s*/.exec(code.slice(m.index + name.length, m.index + name.length + 40))
      if (!eq) return false
      const from = m.index + name.length + eq[0].length
      const end = /[;\n]|,\s*[\w$]+\s*=(?!=)/.exec(code.slice(from, from + 400))
      return take(from, end ? from + end.index : Math.min(code.length, from + 400), depth + 1)
    }
    return /\bconst\s*\[[\w\s,$]*$/.test(code.slice(Math.max(0, m.index - 80), m.index)) && /^[\w\s,$]*(?:,\s*\.\.\.\s*\w+\s*)?\]\s*=\s*process\s*\.\s*argv\b/.test(code.slice(m.index + name.length, m.index + name.length + 200))
  }

  const calls = [...rest.matchAll(FILE_CALL_RE)].length
  if (calls > MAX_CALLS) return null
  for (const m of code.matchAll(FILE_CALL_RE)) {
    const args = argumentsAt(code, m.index + m[0].length - 1)
    if (!args) return null
    for (const [from, to] of args.slice(0, TWO_PATHS_RE.test(m[0]) ? 2 : 1)) if (!take(from, to)) return null
  }
  // What is printed as it stands. Inside another call it is something else that is printed.
  for (const m of code.matchAll(PRINTS_RE)) {
    const args = argumentsAt(code, m.index + m[0].length - 1)
    if (!args) return null
    for (const [from, to] of args) {
      let depth = 0
      for (let i = from; i < to; i++) {
        if (code[i] === '(') depth++
        else if (code[i] === ')') depth--
        // `'a'.includes('b')` prints yes or no.
        else if (depth === 0 && at.has(i) && !/^''\s*\.\s*(?:includes|startsWith|endsWith|indexOf|lastIndexOf|length|localeCompare)\b/.test(code.slice(i, i + 40))) used.add(at.get(i)!)
      }
    }
  }
  return [...used]
}
