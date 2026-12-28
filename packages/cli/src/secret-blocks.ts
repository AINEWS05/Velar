/**
 * Secrets that only the lines around them give away (0.7.0): the values of a
 * Kubernetes Secret, a Terraform output marked as sensitive, and the column
 * "password" of a table. No name or form of the value itself is needed, so this
 * runs over the whole text, before secret-output.ts looks at single lines.
 */

/** Counts a value, keeps it to find it again, and gives back the note that takes its place. */
export type Hide = (value: string) => string
/** Whether a value in the column of a table counts. */
export type CellTest = (value: string, isPassword: boolean) => boolean

/** `{{ .Values.x }}`, `${X}`, `$(X)`, `<password>`: filled in later. */
const TEMPLATE_RE = /^(?:\{\{.*\}\}|\$\{.*\}|\$\(.*\)|<[^<>]*>)$/s

/** `cat -n` puts this before each line. */
const LINE_NUMBER = '(?: {0,6}\\d{1,7}\\t)?'

// ── JSON ────────────────────────────────────────────────────────────────────

interface JsonNode {
  start: number
  end: number
  type: 'object' | 'array' | 'string' | 'other'
  entries: Array<{ key: string; value: JsonNode }>
}
const MAX_JSON_DEPTH = 100
const SPACE_RE = new RegExp(`(?:[ \\t\\r]|\\n${LINE_NUMBER})*`, 'y')
const STRING_RE = /"(?:[^"\\\n]|\\.)*(?:"|$)/y
const OTHER_RE = /-?\d[\d.eE+-]*|true|false|null/y

const at = (re: RegExp, text: string, i: number): number => {
  re.lastIndex = i
  return re.test(text) ? re.lastIndex : -1
}

/**
 * The value that begins at `i`. Where the text ends or goes on in another way
 * (`head`, the next command), the value ends too: what was read so far counts.
 */
function readJson(text: string, i: number, depth = 0): JsonNode | null {
  const ch = text[i]
  if (ch === '"' || (ch !== '{' && ch !== '[')) {
    const end = at(ch === '"' ? STRING_RE : OTHER_RE, text, i)
    return end < 0 ? null : { start: i, end, type: ch === '"' ? 'string' : 'other', entries: [] }
  }
  const node: JsonNode = { start: i, end: i + 1, type: ch === '{' ? 'object' : 'array', entries: [] }
  if (depth > MAX_JSON_DEPTH) return node
  for (let k = at(SPACE_RE, text, i + 1); k < text.length; ) {
    node.end = k
    if (text[k] === (ch === '{' ? '}' : ']')) {
      node.end = k + 1
      break
    }
    let key = ''
    if (ch === '{') {
      const end = text[k] === '"' ? at(STRING_RE, text, k) : -1
      if (end < 0) break
      key = text.slice(k + 1, end - 1)
      k = at(SPACE_RE, text, end)
      if (text[k] !== ':') break
      k = at(SPACE_RE, text, k + 1)
    }
    const value = readJson(text, k, depth + 1)
    if (!value) break
    node.entries.push({ key, value })
    node.end = value.end
    k = at(SPACE_RE, text, value.end)
    if (text[k] === ',') k = at(SPACE_RE, text, k + 1)
    else if (text[k] !== '}' && text[k] !== ']') break
  }
  return node
}

type Change = { start: number; end: number; text: string }

const JSON_HINT_RE = /"kind\\{0,8}"\s{0,8}:\s{0,8}\\{0,8}"Secret(?:List)?\\{0,8}"|"sensitive\\{0,8}"\s{0,8}:\s{0,8}true/

function hideInJson(text: string, hide: Hide, depth = 0): string {
  if (depth > 3 || !JSON_HINT_RE.test(text)) return text
  const changes: Change[] = []
  const raw = (n: JsonNode) => text.slice(n.start, n.end)

  /** Every value in it, of any name. */
  const hideAll = (n: JsonNode): void => {
    if (n.type === 'object' || n.type === 'array') return n.entries.forEach((e) => hideAll(e.value))
    const value = n.type === 'string' ? raw(n).replace(/^"|"$/g, '') : raw(n)
    if (value === '' || value === 'null' || TEMPLATE_RE.test(value)) return
    changes.push({ start: n.start, end: n.end, text: `"${hide(value)}"` })
  }
  const look = (n: JsonNode, inSecretList: boolean): void => {
    if (n.type === 'string') {
      // `last-applied-configuration`: the whole Secret once more, as a text.
      if (!raw(n).includes('\\"') || !JSON_HINT_RE.test(raw(n))) return
      try {
        const inner = JSON.parse(raw(n)) as string
        const next = hideInJson(inner, hide, depth + 1)
        if (next !== inner) changes.push({ start: n.start, end: n.end, text: JSON.stringify(next) })
      } catch {
        // Cut off: its names are still looked at, line by line.
      }
      return
    }
    const get = (key: string) => n.entries.find((e) => e.key === key)?.value
    const kind = n.type === 'object' && get('kind') ? raw(get('kind')!) : ''
    const isSecret = kind === '"Secret"' || (inSecretList && get('data') !== undefined)
    const sensitive = n.type === 'object' && get('sensitive') !== undefined && raw(get('sensitive')!) === 'true'
    for (const { key, value } of n.entries) {
      if ((isSecret && (key === 'data' || key === 'stringData')) || (sensitive && key === 'value')) hideAll(value)
      else look(value, kind === '"SecretList"' || (inSecretList && n.type === 'array'))
    }
  }
  const begin = /[{[]/g
  for (let m = begin.exec(text); m; m = begin.exec(text)) {
    const node = readJson(text, m.index)
    if (!node || node.entries.length === 0) continue
    look(node, false)
    begin.lastIndex = Math.max(node.end, m.index + 1)
  }
  if (changes.length === 0) return text
  let out = ''
  let from = 0
  for (const c of changes.sort((a, b) => a.start - b.start)) {
    out += text.slice(from, c.start) + c.text
    from = c.end
  }
  return out + text.slice(from)
}

// ── YAML of a Kubernetes Secret ─────────────────────────────────────────────

const YAML_KIND = String.raw`(- +)?["']?kind["']?:[ \t]*["']?Secret["']?[ \t\r]*$`
const YAML_HINT_RE = new RegExp(`^${LINE_NUMBER}[ \\t]*${YAML_KIND}`, 'm')
const YAML_KIND_RE = new RegExp(`^${YAML_KIND}`)
const YAML_ENTRY_RE = /^("[^"]*"|'[^']*'|[^\s:#-][^:]{0,300}?)(\s{0,8}:)(?:[ \t]+(.*))?$/

function hideInYaml(text: string, hide: Hide): string {
  if (!YAML_HINT_RE.test(text)) return text
  const numbered = new RegExp(`^${LINE_NUMBER}`)
  const lines = text.split('\n').map((line) => {
    const before = numbered.exec(line)![0]
    const rest = line.slice(before.length)
    const body = rest.trimStart()
    return { before, body, indent: rest.length - body.length, blank: body.trim() === '' }
  })
  const out: Array<string | null> = text.split('\n')
  /** Where the names of the mapping stand: `- kind: Secret` is an entry of a list. */
  const column = (k: number): number => lines[k].indent + (/^- +/.exec(lines[k].body)?.[0].length ?? 0)
  const isBreak = (k: number): boolean => /^(?:---|\.\.\.)(?:\s|$)/.test(lines[k].body)

  const is = (k: number, own: number, name: RegExp): boolean => column(k) === own && name.test(lines[k].body)
  const [KIND, VERSION] = [/^(?:- +)?["']?kind["']?:/, /^(?:- +)?["']?apiVersion["']?:/]

  for (const [k, line] of lines.entries()) {
    if (!YAML_KIND_RE.test(line.body)) continue
    const own = column(k)
    // The mapping that `kind` stands in: `data` comes before it (kubectl), or after.
    let from = k
    let version = is(k, own, VERSION)
    while (from > 0 && lines[from].indent >= own && !version) {
      const above = lines[from - 1]
      if (isBreak(from - 1) || is(from - 1, own, KIND) || !(above.blank || column(from - 1) >= own)) break
      from--
      version = is(from, own, VERSION)
    }
    let to = k + 1
    // Another object that follows without `---` begins with its own kind or version.
    while (to < lines.length && !isBreak(to) && (lines[to].blank || (lines[to].indent >= own && !is(to, own, KIND) && !(version && is(to, own, VERSION))))) {
      version ||= is(to, own, VERSION)
      to++
    }
    for (let i = from; i < to; i++) {
      if (column(i) !== own || !/^(?:- +)?["']?(?:data|stringData)["']?:[ \t\r]*$/.test(lines[i].body)) continue
      let entry = -1
      let hidden = false
      for (let j = i + 1; j < to && (lines[j].blank || lines[j].indent > own); j++) {
        const { before, body, indent, blank } = lines[j]
        if (blank) continue
        if (entry < 0) entry = indent
        if (indent > entry) {
          // The value goes on: a block of text, or a long one that was folded.
          if (hidden) out[j] = null
          continue
        }
        const m = YAML_ENTRY_RE.exec(body.trimEnd())
        if (!m) continue
        const value = (m[3] ?? '').replace(/^[|>][-+\d]*(?:\s+#.*)?$/, '')
        const quote = /^(["']).*\1$/.exec(value)?.[1] ?? ''
        const plain = quote ? value.slice(1, -1) : value
        let n = j + 1
        while (n < to && lines[n].blank) n++
        const next = n < to ? lines[n] : undefined
        const goesOn = next !== undefined && next.indent > entry
        hidden = goesOn ? !TEMPLATE_RE.test(next.body.trim()) : (plain !== '' && !['null', '~', '{}', '[]'].includes(plain) && !TEMPLATE_RE.test(plain))
        if (hidden) out[j] = `${before}${' '.repeat(indent)}${m[1]}${m[2]} ${quote}${hide(plain !== '' ? plain : next!.body.trim())}${quote}`
      }
    }
  }
  return out.filter((l) => l !== null).join('\n')
}

// ── tables ──────────────────────────────────────────────────────────────────

const COLUMN_RE =
  /(?:password|passwd|passphrase|secret|token|apikey)s?$|(?:^|_)(?:pwd|pass|api_key|access_key|private_key|secret_key|encryption_key|signing_key|credentials?)$|^authentication_string$|(?:^|_)(?:password|passwd|pass|pwd|token|secret|key)_(?:hash|digest|encrypted|enc|value|plain|raw)$|^(?:encrypted|hashed)_|パスワード|秘密鍵|API ?キー/i
/** `passwordHash`, `"Password"`, `**password**`: the name of a column in one form. */
const columnName = (cell: string): string => cell.trim().replace(/^["'`*_]+|["'`*]+$/g, '').replace(/(?<=[a-z\d])(?=[A-Z])/g, '_').replace(/[ -]+/g, '_')
const isPasswordColumn = (name: string): boolean => /pass|pwd|authentication_string|パスワード/i.test(name)
/** Nothing is set, or only whether something is. */
const NO_VALUE_RE = /^(?:|null|\(null\)|<null>|nil|none|t|f|true|false|yes|no|y|n|[*•.-]+|\\N)$/i

/** One record under the other: `\x` in psql, `\G` in mysql. */
const RECORD_RE = /^(?:-\[ RECORD \d+ \][-+]*|\*{5,} \d+\. row \*{5,})[ \r]*$/
const TABLE_NAME_RE = /pass|pwd|secret|token|key|credential|authentication|encrypted|hashed|パスワード|鍵|キー/i

/** psql, mysql, Markdown, box drawing: a line of dashes, with a joint for each column. */
const isRuler = (line: string): boolean => /^[-|+: \t\r\u2500-\u257f]+$/.test(line) && /[-─━═]{2}/.test(line)
const BAR_RE = /[|│┃║]/
/** sqlite3, sqlcmd, PowerShell: `id  password` over `--  --------`. */
const DASHES_RE = /^ {0,200}-+(?: +-+){0,200} *\r?$/

/** A line cut at `|`, or at `,` with quotes as in a CSV file. `joints` are what stood between the cells. */
function cellsOf(line: string, separator: RegExp): { cells: string[]; joints: string[] } {
  if (separator.source === ',') {
    const cells = [...line.matchAll(/( *"(?:[^"]|"")*"[^,]*|[^,]*)(?:,|$)/g)].map((m) => m[1]).slice(0, line.endsWith(',') ? undefined : -1)
    return { cells, joints: cells.slice(1).map(() => ',') }
  }
  const parts = line.split(new RegExp(`(${separator.source})`))
  return { cells: parts.filter((_, k) => k % 2 === 0), joints: parts.filter((_, k) => k % 2 === 1) }
}

const MAX_TABLE_LINE = 20_000

function hideInTables(text: string, hide: Hide, counts: CellTest): string {
  if (!TABLE_NAME_RE.test(text)) return text
  const lines = text.split('\n')
  let changed = false
  /** The cell with a note in place of its value; the spaces and quotes around it stay. */
  const hideCell = (cell: string, isPassword: boolean, database: boolean): string => {
    const value = cell.trim().replace(/^(["'`])(.*)\1$/, '$2')
    if (NO_VALUE_RE.test(value) || TEMPLATE_RE.test(value) || value.includes('[hidden by Velar')) return cell
    // In a table of a database whatever stands under "password" is one.
    if (!(database && isPassword) && !counts(value, isPassword)) return cell
    changed = true
    const from = cell.indexOf(value)
    return cell.slice(0, from) + hide(value) + cell.slice(from + value.length)
  }

  for (let k = 0; k < lines.length; k++) {
    const header = lines[k]
    if (RECORD_RE.test(header)) {
      for (let j = k + 1; j < lines.length; j++) {
        const m = (header[0] === '*' ? /^( *\w+: )(.*?)(\r?)$/ : /^([^|]+\| ?)(.*?)(\r?)$/).exec(lines[j])
        if (!m) break
        const name = columnName(m[1].replace(/[|:] ?$/, ''))
        if (COLUMN_RE.test(name)) lines[j] = m[1] + hideCell(m[2], isPasswordColumn(name), true) + m[3]
      }
      continue
    }
    if (header.length > MAX_TABLE_LINE || !TABLE_NAME_RE.test(header) || isRuler(header)) continue
    const ruled = lines[k + 1] !== undefined && isRuler(lines[k + 1])
    // One column in psql: ` password ` in the middle over a line of dashes.
    if (ruled && /^ {1,200}\S+ *\r?$/.test(header) && /^-+\r?$/.test(lines[k + 1]) && lines[k + 1].trimEnd().length >= header.trimEnd().length) {
      const name = columnName(header)
      if (!COLUMN_RE.test(name)) continue
      for (k += 2; k < lines.length && lines[k].startsWith(' ') && lines[k].trim() !== ''; k++) lines[k] = hideCell(lines[k], isPasswordColumn(name), true)
      continue
    }
    // Columns that only their place shows: from one run of dashes to the next.
    if (ruled && DASHES_RE.test(lines[k + 1])) {
      const starts = [...lines[k + 1].matchAll(/-+/g)].map((m) => m.index)
      const columns = starts.map((from, i) => ({ from, to: starts[i + 1] ?? Infinity, name: columnName(header.slice(from, starts[i + 1])) })).filter((c) => COLUMN_RE.test(c.name))
      if (columns.length === 0) continue
      for (k += 2; k < lines.length && lines[k].trim() !== '' && lines[k].length <= MAX_TABLE_LINE; k++) {
        for (const { from, to, name } of [...columns].reverse()) {
          const line = lines[k]
          // A value that is longer than its column goes on to the next space.
          let [a, b] = [from, Math.min(to, line.length)]
          while (a > 0 && a < line.length && /\S/.test(line[a - 1])) a--
          while (b < line.length && /\S/.test(line[b - 1]) && /\S/.test(line[b])) b++
          if (a < b) lines[k] = line.slice(0, a) + hideCell(line.slice(a, b), isPasswordColumn(name), false) + line.slice(b)
        }
      }
      continue
    }
    const separator = ruled && BAR_RE.test(header) ? BAR_RE : /^"?\w+"?(?:, ?"?\w+"?)+\r?$/.test(header) ? /,/ : /^\w+(?:\t\w+)+\r?$/.test(header) ? /\t/ : /^\w+(?:\|\w+)+\r?$/.test(header) ? /\|/ : null
    if (!separator) continue
    const names = cellsOf(header, separator).cells.map(columnName)
    const hidden = names.flatMap((n, i) => (COLUMN_RE.test(n) ? [i] : []))
    if (names.length < 2 || hidden.length === 0) continue
    // `|---|---|` is Markdown: a document, where the column may hold words.
    const database = ruled && /[+┼╪╬╫╋]/.test(lines[k + 1])
    let j = ruled ? k + 2 : k + 1
    for (; j < lines.length && lines[j].length <= MAX_TABLE_LINE; j++) {
      if (ruled && isRuler(lines[j])) continue
      const { cells, joints } = cellsOf(lines[j], separator)
      // More than there are names: a value holds the separator itself. All that could be the value goes.
      const more = cells.length - names.length
      if (more < 0 || (more > 0 && !database)) break
      for (const i of [...hidden].reverse()) {
        const value = cells.slice(i, i + more + 1).reduce((all, c, n) => all + joints[i + n - 1] + c)
        const next = hideCell(value, isPasswordColumn(names[i]), database)
        if (next === value) continue
        cells.splice(i, more + 1, next)
        joints.splice(i, more)
      }
      lines[j] = cells.reduce((all, c, n) => all + joints[n - 1] + c)
    }
    k = j - 1
  }
  return changed ? lines.join('\n') : text
}

/** The three together. A text without one of them comes back as it is. */
export function hideBlocks(text: string, hide: Hide, counts: CellTest): string {
  return hideInTables(hideInYaml(hideInJson(text, hide), hide), hide, counts)
}
