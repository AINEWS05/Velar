/**
 * Does a small Python or JavaScript program write to a path of a certain kind
 * (2026-12-26)? `filesWritten` (program-text.ts) answers when every name
 * stands where the file is written. This is for the programs it cannot
 * answer: `p = '.github/workflows/ci.yml'; open(p, 'w')`.
 *
 * It looks at the places where a program says which file it writes, and at
 * the names that got such a path before. A program that only reads the file,
 * or holds its name in a longer text, writes something else.
 */

const MAX_NAMES = 200
/** How far before a call its object is looked for: `Path('…').write_text(`. */
const LOOK_BACK = 300

const lineStart = (code: string, at: number) => Math.max(code.lastIndexOf('\n', at - 1), code.lastIndexOf(';', at - 1)) + 1

/** The arguments of a call, from behind its bracket to the one that closes it. */
function argumentsAt(code: string, at: number): string[] {
  const rest = code.slice(at, at + 400)
  const found: string[] = []
  let from = 0
  let depth = 0
  let quote = ''
  let k = 0
  for (; k < rest.length; k++) {
    const ch = rest[k]
    if (quote) {
      if (ch === quote) quote = ''
    } else if (ch === "'" || ch === '"' || ch === '`') quote = ch
    else if ('([{'.includes(ch)) depth++
    else if (')]}'.includes(ch)) {
      if (--depth < 0) break
    } else if (ch === ',' && depth === 0) {
      found.push(rest.slice(from, k))
      from = k + 1
    }
  }
  found.push(rest.slice(from, k))
  return found
}

/** `Path('.github') / 'workflows' / 'ci.yml'`, `path.join('.github', 'workflows', 'ci.yml')`, `'.github/' + 'x'`: put together. */
function withWholePaths(code: string): string {
  let s = code.replace(/\b(?:join|joinpath|resolve|Path|PurePath)\s?\(([^()\n]{0,400})\)/g, (m) => m.replace(/(['"])[ \t]{0,20},[ \t]{0,20}(['"])/g, '/'))
  for (let k = 0; k < 6; k++) {
    const next = s
      .replace(/(['"])\)[ \t]{0,20}\/[ \t]{0,20}(['"])([^'"\n]{0,200})\2/g, '/$3$1)')
      .replace(/(['"])[ \t]{0,20}\/[ \t]{0,20}(['"])([^'"\n]{0,200})\2/g, '/$3$1')
      .replace(/(['"])[ \t]{0,20}\+[ \t]{0,20}(['"])([^'"\n]{0,200})\2/g, '$3$1')
    if (next === s) break
    s = next
  }
  return s
}

/** What stands where the program names a file it writes. */
function writtenPlaces(code: string): string[] {
  const places: string[] = []
  // open(X, 'w')
  for (const m of code.matchAll(/\bopen\w*\s{0,20}\(/g)) {
    const [file, ...rest] = argumentsAt(code, m.index + m[0].length)
    if (rest.some((r) => /^\s*(?:mode\s*=\s*)?(['"])(?=[^'"]*[wax+])[rwaxbtU+]+\1\s*$/.test(r))) places.push(file)
  }
  // Path(X).write_text(…), p.open('w'), p.rename(Y)
  for (const m of code.matchAll(/\.\s*(?:write_text|write_bytes|touch|symlink_to|hardlink_to|open\s*\(\s*['"](?:[wax]|r\+))/g)) {
    places.push(code.slice(Math.max(lineStart(code, m.index), m.index - LOOK_BACK), m.index))
  }
  // writeFileSync(X, …), createWriteStream(X)
  for (const m of code.matchAll(/\b(?:(?:write|append)File(?:Sync)?|createWriteStream|openSync)\s*\(([^,)\n]*)/g)) places.push(m[1])
  // shutil.copy(a, X), os.replace(a, X), renameSync(a, X)
  for (const m of code.matchAll(/\b(?:shutil\s*\.\s*(?:copy\w*|move)|os\s*\.\s*(?:rename\w*|replace|link|symlink|open)|(?:copyFile|rename|cp|symlink|link)(?:Sync)?)\s*\(([^\n;]*)/g)) {
    const comma = m[1].indexOf(',')
    places.push(comma < 0 || /\bopen\s*\($/.test(m[0].slice(0, m[0].length - m[1].length)) ? m[1] : m[1].slice(comma + 1))
  }
  return places
}

/** `x`, `const x`, `for a, b`: names that stand before `=` or `in`. Blanks only between words, so that a long run of them is read once. */
const GIVEN = String.raw`[ \t]{0,200}(?:(?:const|let|var|async|for)\b[ \t(]{0,20}){0,3}([A-Za-z_][\w,[\]]*(?:[ \t]{1,20}[\w,[\]]+){0,20})[ \t]{0,20}`
/** The name that the value at this place is given to: `p = …`, `for p in …`, also when a list goes over many lines. */
function nameBefore(code: string, at: number): string[] {
  const before = code.slice(Math.max(0, at - 4000), at)
  let last: RegExpExecArray | null = null
  const re = new RegExp(String.raw`(?:^|[\n;({])` + GIVEN + String.raw`(?::[^=\n]{1,40})?(?:=(?![=>])|\b(?:in|of)\b)`, 'g')
  for (let m = re.exec(before); m; m = re.exec(before)) {
    last = m
    re.lastIndex = m.index + Math.max(1, m[0].length - 1)
  }
  if (!last) return []
  const between = before.slice(last.index + last[0].length)
  if (between.includes('\n')) {
    const open = (between.match(/[([{]/g)?.length ?? 0) - (between.match(/[)\]}]/g)?.length ?? 0)
    if (open <= 0) return []
  }
  return last[1].match(/[A-Za-z_]\w*/g) ?? []
}

/** One of the names is used here. Not the words of a plain text; `f'{d}/ci.yml'` does use `d`. */
const has = (text: string, names: Set<string>) => (text.replace(/(['"])[^'"\n{]*\1/g, ' ').match(/[A-Za-z_]\w*/g) ?? []).some((w) => names.has(w))

export function writesPathLike(program: string, path: RegExp): boolean {
  const code = withWholePaths(program)
  const places = writtenPlaces(code)
  if (places.length === 0) return false
  // A text with spaces is a sentence or a command, not a path.
  const literals = [...code.matchAll(/(['"`])([^'"`\s]{1,300})\1/g)].filter((m) => path.test(m[2]))
  if (literals.length === 0) return false
  if (places.some((p) => path.test(p))) return true

  const names = new Set<string>()
  for (const m of literals.slice(0, MAX_NAMES)) for (const n of nameBefore(code, m.index)) names.add(n)
  // A function of the program that is given the path.
  for (const m of code.matchAll(/\b(?:def|function)\s{1,20}(\w{1,100})\s{0,20}\(([^)\n]{0,400})\)|\b(\w{1,100})\s{0,20}=\s{0,20}(?:async\s{0,20})?\(?([\w, ]{0,200})\)?\s{0,20}=>/g)) {
    const [name, params] = [m[1] ?? m[3], m[2] ?? m[4] ?? '']
    const call = new RegExp(`\\b${name}\\s*\\([^\\n]*$`)
    if (literals.some((l) => call.test(code.slice(Math.max(lineStart(code, l.index), l.index - LOOK_BACK), l.index)))) for (const p of params.match(/[A-Za-z_]\w*/g) ?? []) names.add(p)
  }
  // `for f in files:`, `out = p + '.new'`
  const lines = code.split(/[\n;]/).slice(0, 2000)
  const given = new RegExp('^' + GIVEN + String.raw`(?:=(?![=>])|\b(?:in|of)\b)(.*)$`)
  for (let round = 0; round < 3; round++) {
    const size = names.size
    for (const l of lines) {
      const m = given.exec(l)
      if (m && names.size < MAX_NAMES && has(m[2], names)) for (const n of m[1].match(/[A-Za-z_]\w*/g) ?? []) names.add(n)
    }
    if (names.size === size) break
  }
  return places.some((p) => has(p, names))
}
