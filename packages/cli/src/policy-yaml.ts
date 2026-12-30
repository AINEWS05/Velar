/**
 * Reads the YAML of velar.yaml (0.8.0): maps, lists and texts on one line, and
 * nothing else.
 *
 * YAML as a whole is large: anchors, tags, merged keys, texts over several
 * lines, words that turn into dates or `false`. In a file that decides what is
 * stopped, somebody would read one thing and the program another. So whatever is
 * not plain is refused, with its line, and what is accepted means the same in
 * every YAML program. It also costs a hook no further package to load.
 */

export interface Mistake {
  /** null = the file as a whole. */
  line: number | null
  ja: string
  en: string
}
export class YamlMistake extends Error {
  constructor(readonly mistake: Mistake) {
    super(mistake.en)
  }
}

export type YamlNode = YamlText | YamlList | YamlMap
export interface YamlText {
  kind: 'text'
  text: string
  line: number
}
export interface YamlList {
  kind: 'list'
  items: YamlNode[]
  line: number
}
export interface YamlMap {
  kind: 'map'
  entries: Map<string, { line: number; value: YamlNode }>
  line: number
}

interface Line {
  indent: number
  text: string
  line: number
}

const MAX_DEPTH = 8
/** Characters that do not show, or that show the text in another order than it is read: nobody could check what the file says. */
// eslint-disable-next-line no-control-regex
const HIDDEN_RE = /[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufe00-\ufe0f\ufeff\ufff9-\ufffb]|[\u{e0000}-\u{e0fff}]/u
const KEY_RE = /^([A-Za-z_][\w-]*)[ ]*:(?:[ ]+(.*))?$/
/** Words that YAML does not read as a text. */
const NO_TEXT_RE = /^(?:~|null|true|false|yes|no|on|off)$/i

const refuse = (line: number | null, ja: string, en: string): never => {
  throw new YamlMistake({ line, ja, en })
}

/** Takes a comment off: `#` at the beginning or after a space, not inside quotes. */
function withoutComment(text: string): string {
  let quote = ''
  for (let k = 0; k < text.length; k++) {
    const c = text[k]
    if (quote === '"' && c === '\\') k++
    else if (quote) {
      if (c === quote) quote = ''
    } else if ((c === '"' || c === "'") && /(?:^|[\s[,:])$/.test(text.slice(0, k))) quote = c
    else if (c === '#' && (k === 0 || text[k - 1] === ' ')) return text.slice(0, k)
  }
  return text
}

function linesOf(source: string): Line[] {
  const out: Line[] = []
  source.split('\n').forEach((raw, k) => {
    const line = k + 1
    const whole = raw.replace(/\r$/, '')
    if (whole.includes('\t')) refuse(line, 'タブは使えません。空白で書いてください。', 'Tabs cannot be used. Write spaces.')
    if (HIDDEN_RE.test(whole)) refuse(line, '目に見えない文字が入っています。', 'There is a character in it that does not show.')
    const text = withoutComment(whole).trimEnd()
    if (text.trim() === '') return
    if (out.length === 0 && text === '---') return
    if (/^(?:---|\.\.\.)(?: |$)/.test(text)) refuse(line, '1つのファイルに書けるのは、1つの文書だけです。', 'The file can hold one document only.')
    out.push({ indent: text.length - text.trimStart().length, text: text.trimStart(), line })
  })
  return out
}

const DOUBLE_ESCAPES: Record<string, string> = { '"': '"', '\\': '\\', '/': '/' }

/** A text in quotes that begins at `at`. Returns it and where it ends. */
function quotedAt(s: string, at: number, line: number): { text: string; end: number } {
  const quote = s[at]
  let text = ''
  for (let k = at + 1; k < s.length; k++) {
    const c = s[k]
    if (quote === '"' && c === '\\') {
      const plain = DOUBLE_ESCAPES[s[++k] ?? '']
      if (plain === undefined) refuse(line, '"…" の中の \\ は、\\" と \\\\ だけ使えます。\'…\' で囲むと、\\ をそのまま書けます。', 'In "…" a \\ is only possible as \\" and \\\\. In \'…\' it can be written as it is.')
      text += plain
    } else if (c !== quote) text += c
    else if (quote === "'" && s[k + 1] === "'") {
      text += "'"
      k++
    } else return { text, end: k + 1 }
  }
  return refuse(line, '引用符が閉じていません。', 'A quote is not closed.')
}

function plainText(s: string, line: number, inList: boolean): string {
  const text = s.trim()
  if (text === '') refuse(line, '値がありません。', 'There is no value.')
  if (/^[&*!|>%@`{}\][,?#"']/.test(text) || /^-(?: |$)/.test(text) || /:(?: |$)/.test(text) || (inList && /[[\]{}]/.test(text)))
    refuse(line, 'この書き方は読めません。文なら、\'…\' で囲んでください。', "This cannot be read. If it is a text, put it in '…'.")
  if (NO_TEXT_RE.test(text)) refuse(line, `${text} は文として読めません。文なら、'…' で囲んでください。`, `${text} is not read as a text. If it is one, put it in '…'.`)
  return text
}

/** `[a, "b"]`, on one line. */
function shortList(s: string, line: number): YamlList {
  const items: YamlNode[] = []
  let k = 1
  const skip = () => {
    while (s[k] === ' ') k++
  }
  const open = () => refuse(line, '[ ] は1行の中で閉じてください。長い時は、「- 」で始まる行に分けます。', 'Close [ ] on the same line. For a long list, write lines that begin with "- ".')
  for (skip(); s[k] !== ']'; skip()) {
    if (k >= s.length) open()
    if (s[k] === '"' || s[k] === "'") {
      const q = quotedAt(s, k, line)
      items.push({ kind: 'text', text: q.text, line })
      k = q.end
    } else {
      const from = k
      while (k < s.length && s[k] !== ',' && s[k] !== ']') k++
      items.push({ kind: 'text', text: plainText(s.slice(from, k), line, true), line })
    }
    skip()
    if (s[k] === ',') k++
    else if (s[k] !== ']') open()
  }
  if (s.slice(k + 1).trim() !== '') refuse(line, '] の後ろに、余分な文字があります。', 'There is something after the ].')
  return { kind: 'list', items, line }
}

function value(s: string, line: number): YamlNode {
  if (s[0] === '[') return shortList(s, line)
  if (s[0] === '"' || s[0] === "'") {
    const q = quotedAt(s, 0, line)
    if (s.slice(q.end).trim() !== '') refuse(line, '閉じた引用符の後ろに、余分な文字があります。', 'There is something after the closing quote.')
    return { kind: 'text', text: q.text, line }
  }
  return { kind: 'text', text: plainText(s, line, false), line }
}

/** Reads what stands from `lines[0]` on at its depth, and takes it away. */
function block(lines: Line[], depth: number): YamlNode {
  const { indent, line } = lines[0]
  if (depth > MAX_DEPTH) refuse(line, '入れ子が深すぎます。', 'This is nested too deeply.')
  const misplaced = (l: Line) => refuse(l.line, '字下げが、上の行とそろっていません。', 'The indentation does not fit the lines above.')
  if (/^-(?: |$)/.test(lines[0].text)) {
    const list: YamlList = { kind: 'list', items: [], line }
    while (lines.length > 0 && lines[0].indent === indent && /^-(?: |$)/.test(lines[0].text)) {
      const first = lines[0]
      const rest = first.text.slice(1).trimStart()
      if (rest === '') {
        lines.shift()
        if (lines.length === 0 || lines[0].indent <= indent) refuse(first.line, '「-」の後ろに、何もありません。', 'There is nothing after the "-".')
        list.items.push(block(lines, depth + 1))
      } else if (KEY_RE.test(rest) || /^-(?: |$)/.test(rest)) {
        // `- rule: x`: the map begins on this line, as deep as its first key stands.
        lines[0] = { indent: indent + first.text.length - rest.length, text: rest, line: first.line }
        list.items.push(block(lines, depth + 1))
      } else {
        lines.shift()
        list.items.push(value(rest, first.line))
        if (lines.length > 0 && lines[0].indent > indent) misplaced(lines[0])
      }
    }
    if (lines.length > 0 && lines[0].indent > indent) misplaced(lines[0])
    return list
  }
  const map: YamlMap = { kind: 'map', entries: new Map(), line }
  while (lines.length > 0 && lines[0].indent === indent && !/^-(?: |$)/.test(lines[0].text)) {
    const here = lines.shift()!
    const m = KEY_RE.exec(here.text)
    if (!m) return refuse(here.line, '「名前: 値」の形で読めません。', 'This cannot be read as "name: value".')
    const [, key, rest] = m
    if (map.entries.has(key)) refuse(here.line, `${key} が2回あります。`, `${key} is there twice.`)
    if (rest !== undefined && rest !== '') {
      map.entries.set(key, { line: here.line, value: value(rest, here.line) })
      if (lines.length > 0 && lines[0].indent > indent) misplaced(lines[0])
      continue
    }
    // A list may stand as deep as its name.
    const next = lines[0]
    if (!next || next.indent < indent || (next.indent === indent && !/^-(?: |$)/.test(next.text))) refuse(here.line, `${key} に、値がありません。`, `${key} has no value.`)
    map.entries.set(key, { line: here.line, value: block(lines, depth + 1) })
  }
  if (lines.length > 0 && lines[0].indent > indent) misplaced(lines[0])
  return map
}

/** Throws a YamlMistake. An empty file is an empty map. */
export function readYaml(source: string): YamlNode {
  const lines = linesOf(source.replace(/^\ufeff/, ''))
  if (lines.length === 0) return { kind: 'map', entries: new Map(), line: 1 }
  const top = lines[0]
  const node = KEY_RE.test(top.text) || /^-(?: |$)/.test(top.text) ? block(lines, 0) : refuse(top.line, '「名前: 値」の形で読めません。', 'This cannot be read as "name: value".')
  if (lines.length > 0) refuse(lines[0].line, '字下げが、上の行とそろっていません。', 'The indentation does not fit the lines above.')
  return node
}
