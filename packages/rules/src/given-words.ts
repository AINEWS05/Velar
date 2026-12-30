import { placedCommands, type PlacedCommand, type Word } from './line-reader'
import { commandBasename, SHELL_KEYWORDS } from './shell-analysis'

/**
 * The words that a script is given (2026-12-29):
 *
 *   sh -c 'kubectl apply -n "$1" -f x.yaml' _ production
 *   bash deploy.sh production      sh -c '"$@"' _ npm test
 *
 * `$0`, `$1`, `$@` and `$*` are replaced by what stands behind the text, so
 * that the text can be judged as if it had been typed. Where the shell puts
 * nothing in (`'…'`, `<<'EOF'`, a comment) the text stays as it is.
 */

export interface GivenWords {
  /** The line that the words stand on. */
  line: string
  /** `$0`, when no word says it. */
  name: string
  /** `$0`, `$1`, `$2` … */
  words: Word[]
  /** More words can come behind them, or in their place: xargs. */
  more: boolean
  /** `%` of `xargs -I%`: in its place comes something that the line does not say. */
  place?: string
}

export interface Filled {
  text: string
  /** The new text does the same. false = a word is not known, or the text changes the words it is given. */
  exact: boolean
}

const PLAIN_RE = /^[\w@%+=:,./-]+$/
export const quote = (w: string): string => (PLAIN_RE.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`)
/** `"$@"` with `A=1` or `if` as its first word starts a program of that name. With the quotes it was typed with, if there is a source. */
const asWord = (w: string, source?: string): string => ((/^\w+\+?=/.test(w) || SHELL_KEYWORDS.has(w)) && (source ?? w) === w ? `'${w}'` : (source ?? quote(w)))

/** `$1`, `$@`, `$#`, `${1}`, `${@:2}`, `${1:-x}`. */
const USE_RE = /\$(?:([0-9@*#])|\{(#|[0-9]+|[@*])\}|\{[@*]:(\d+)\}|\{([0-9]+)(:?[-=?])([^{}$`"'\\]*)\})/y
/** The same names, used in another way: `${1%.*}`, `${!1}`, `${#1}`. */
const OTHER_USE_RE = /\$\{(?:[0-9@*]|[!#][0-9@*])/y
/** `set -- a b`, `for x; do`, `function f`: from there on the words are not the ones of the line any more. */
function changesWords({ words }: PlacedCommand): boolean {
  const k = words.findIndex((w) => !SHELL_KEYWORDS.has(w.loose) || w.loose === 'for' || w.loose === 'function')
  const said = words.slice(k + 1).map((w) => w.loose)
  switch (words[k]?.loose) {
    case 'set':
      // `set "$1"`: asked once more, when the word is in it.
      return said.some((w, n) => w === '--' || (!/^[-+$]/.test(w) && !/^[-+]\w*o$/.test(said[n - 1] ?? '')))
    case 'for':
      return said.length === 1
    case 'function':
    case 'getopts':
      return true
  }
  return false
}
const BRANCHES_RE = /(?:^|[\s;&|({])(?:if|while|until|for|case|\{)(?=[\s;])/
/** A file of find or a line of parallel: `{}`, `./{}`, `{/.}`, `{1}`. */
const PLACE_RE = /^[\w./:=@-]*(?<!\$)\{(?:[./+#%]*|\d+)\}[\w./:=@-]*$/
/** Behind these the place is theirs: `sh -c '"$@"' _ find . -exec rm {} +`. */
const HAS_PLACES = new Set(['find', 'fd', 'fdfind', 'xargs', 'parallel'])
/** Several words can come out of it: `*.txt`, `{a,b}`, `$V`. Not `"$V"` and `HEAD~1`. */
const mayBeMore = (source: string): boolean => /[*?[\]{}$`]/.test(source.replace(/"(?:[^"\\]|\\.)*"|'[^']*'|\\./g, ''))
const MAX_TEXT = 200_000

/** `fixed`: it says the same at any time. `one`: it is one word. */
type Value = { text: string; as?: string } | { source: string; fixed: boolean; one: boolean } | null

const usesGivenWords = (text: string): boolean => /\$(?:[0-9@*#]|\{[!#]?[0-9@*]|\{#\})/.test(text)

export function withGivenWords(text: string, given: GivenWords): Filled {
  if (!usesGivenWords(text)) return { text, exact: true }
  const asIs: Filled = { text, exact: false }
  const commands = placedCommands(text)
  if (!commands) return asIs

  const shifts = commands.filter((c) => c.words[0]?.text === 'shift')
  if (shifts.length > 0 && (BRANCHES_RE.test(text) || shifts.some((c) => c.inside || c.piped || !/^\d*$/.test(c.words[1]?.text ?? '')))) return asIs
  const shiftedAt = (i: number) => shifts.reduce((n, c) => (c.end <= i ? n + Number(c.words[1]?.text ?? 1) : n), 0)

  let exact = true
  let changes = commands.some(changesWords)
  let uses = false
  // Nothing before it can change what `$V` and `*` say.
  const isAlone = commands.length === 1
  const values = given.words.map((w, n): Value => {
    if ((PLACE_RE.test(w.loose) && !given.words.slice(0, n).some((x) => HAS_PLACES.has(commandBasename(x.loose)))) || (given.place && w.loose.includes(given.place))) return null
    const source = given.line.slice(w.at, w.end)
    if (w.text !== null && !w.open) return { text: w.text, as: source }
    return { source, fixed: w.text !== null && !mayBeMore(source), one: !mayBeMore(source) }
  })
  if (values.length === 0 && !given.more) values.push({ text: given.name })
  /** The place of `$k` among the values, where `i` stands in the text. */
  const placeOf = (k: number, i: number): number => {
    const place = k === 0 ? 0 : k + shiftedAt(i)
    // `_ $V a`: which one is `$1` is not known.
    if (values.slice(0, place).some((v) => v && 'source' in v && !v.one)) exact = false
    return place
  }
  /** undefined = there is no such word. null = it is not known. */
  const valueAt = (place: number): Value | undefined => (place < values.length ? values[place] : given.more ? null : undefined)

  /** One value where it stands. null = it cannot be written there. */
  const written = (v: Value, at: 'bare' | 'word' | 'quoted', isAll = false): string | null => {
    if (!v) return null
    if ('text' in v) {
      if (at === 'word') return asWord(v.text, v.as)
      if (at === 'quoted') return v.text.replace(/[\\"$`]/g, '\\$&')
      // The shell takes it apart, and looks for files.
      if (/[*?[]/.test(v.text)) exact = false
      return v.text.split(/[ \t\n]+/).filter(Boolean).map((f) => (/^[\w@%+=:,./*?[\]-]+$/.test(f) ? (/[*?[]/.test(f) ? f : asWord(f)) : quote(f))).join(' ')
    }
    if (at !== 'word' || !(v.fixed || (isAlone && (v.one || isAll)))) exact = false
    if (at !== 'quoted') return v.source
    return /^"([^"]*)"$/.exec(v.source)?.[1] ?? (/^\$\{?\w+\}?$/.test(v.source) ? v.source : null)
  }
  /** `$@` and `$*` from the word `from` on. */
  const all = (from: number, i: number, star: boolean, at: 'bare' | 'word' | 'quoted'): string | null => {
    if (given.more) return null
    const list = values.slice(placeOf(from, i)).map((v) => written(v, at, true))
    if (list.some((v) => v === null)) return null
    return list.join(at === 'quoted' && !star ? '" "' : ' ')
  }

  const heredocs = commands.flatMap((c) => c.redirects.flatMap((r) => (r.heredoc ? [r.heredoc] : []))).sort((x, y) => x.from - y.from)
  const frames: Array<{ quote: '' | '"' | 'heredoc'; close: string; from: number }> = [{ quote: '', close: '', from: -1 }]
  let out = ''
  let i = 0
  const copy = (to: number) => {
    out += text.slice(i, to)
    i = to
  }
  const upTo = (found: number, more: number) => copy(found < 0 ? text.length : found + more)

  while (i < text.length) {
    if (out.length > MAX_TEXT) return asIs
    const f = frames[frames.length - 1]
    if (f.quote === 'heredoc' && i >= Number(f.close)) {
      frames.pop()
      continue
    }
    if (heredocs[0]?.from <= i) {
      const h = heredocs.shift()!
      if (h.to <= i) continue
      if (h.fixed) copy(h.to)
      else frames.push({ quote: 'heredoc', close: String(h.to), from: i })
      continue
    }
    const c = text[i]
    if (c === '\\') copy(i + 2)
    else if (f.quote === '' && c === "'") upTo(text.indexOf("'", i + 1), 1)
    else if (f.quote === '' && c === '#' && (i === 0 || /[\s;&|(]/.test(text[i - 1]))) upTo(text.indexOf('\n', i), 0)
    else if (f.quote === '' && c === '$' && text[i + 1] === "'") {
      const end = /(?:[^'\\]|\\[^])*'/y
      end.lastIndex = i + 2
      copy(end.test(text) ? end.lastIndex : text.length)
    } else if (c === '"' && f.quote !== 'heredoc') {
      if (f.quote === '"') frames.pop()
      else frames.push({ quote: '"', close: '"', from: i })
      copy(i + 1)
    } else if (c === '`') {
      if (f.close === '`') frames.pop()
      else frames.push({ quote: '', close: '`', from: i })
      copy(i + 1)
    } else if ((c === '$' && text[i + 1] === '(') || (c === '(' && f.quote === '')) {
      // `f() { … }`: in there the words are its own.
      if (c === '(' && /^\(\s*\)/.test(text.slice(i, i + 20)) && /[\w-]\s*$/.test(text.slice(Math.max(0, i - 20), i))) changes = true
      frames.push({ quote: '', close: ')', from: i })
      copy(i + (c === '$' ? 2 : 1))
    } else if (c === ')' && f.quote === '' && f.close === ')') {
      frames.pop()
      copy(i + 1)
    } else if (c === '$') {
      USE_RE.lastIndex = OTHER_USE_RE.lastIndex = i
      const m = USE_RE.exec(text)
      if (!m) {
        if (OTHER_USE_RE.test(text)) {
          exact = false
          uses = true
        }
        copy(i + 1)
        continue
      }
      uses = true
      const end = i + m[0].length
      // `"$*"` is one word, and keeps its quotes.
      const isWhole = f.quote === '"' && f.from === i - 1 && text[end] === '"' && m[0] !== '$*' && m[0] !== '${*}'
      const at = isWhole ? 'word' : f.quote === '' ? 'bare' : 'quoted'
      const name = m[1] ?? m[2]
      let put: string | null
      if (name === '#') put = given.more ? null : String(Math.max(0, values.length - 1 - shiftedAt(i)))
      else if (name === '@' || name === '*') put = all(1, i, name === '*', at)
      else if (m[3] !== undefined) put = all(Number(m[3]), i, false, at)
      else {
        const v = valueAt(placeOf(Number(name ?? m[4]), i))
        const hasOther = !!m[5] && !m[5].endsWith('?')
        if (v === undefined && !hasOther) {
          // No such word: it is judged as if it were typed.
          copy(end)
          continue
        }
        const isEmpty = v === undefined || (!!v && 'text' in v && v.text === '' && !!m[5]?.startsWith(':'))
        put = isEmpty ? written({ text: hasOther ? m[6] : '' }, at) : written(v, at)
      }
      if (put === null) {
        exact = false
        copy(end)
        continue
      }
      if (isWhole) {
        // `"$1"` becomes one word, `"$@"` as many as there are: without these quotes.
        out = out.slice(0, -1) + put
        frames.pop()
        i = end + 1
      } else {
        out += put
        i = end
      }
    } else {
      const next = /[\\'"#`$()]/g
      next.lastIndex = i + 1
      const at = next.exec(text)?.index ?? text.length
      const stop = Math.min(at, heredocs[0]?.from ?? at, f.quote === 'heredoc' ? Number(f.close) : at)
      copy(Math.max(stop, i + 1))
    }
  }
  if (!uses) return { text, exact }
  return changes || (/\bset\b/.test(text) && placedCommands(out)?.some(changesWords)) ? asIs : { text: out, exact }
}
