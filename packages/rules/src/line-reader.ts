import { closingBacktick, decodeAnsiC, heredocEnd, matchParen } from './shell-analysis'

/**
 * Where each command of a line stands, and each of its words (2026-12-29).
 *
 * The shell analysis says what a line does, but no longer where it stood. To
 * take a wrapper off (wrapped.ts) the text around the command must stay as it
 * was typed, with its quotes and variables. So this reads the same line once
 * more and keeps the places. What it cannot read gives null, and then the
 * line is judged as before.
 */

export interface Word {
  at: number
  end: number
  /** The word as the program gets it. null = the shell puts something in: a variable, an output. */
  text: string | null
  /** The same with the variables and `$(…)` left standing in it. */
  loose: string
  /** `*`, `?`, `[`, `{`, `~` outside of quotes. */
  open: boolean
}

export interface Heredoc {
  text: string
  /** From the first character of the text to the end of the word that closes it. */
  from: number
  to: number
  /** The shell puts nothing in. */
  fixed: boolean
}

export interface Redirect {
  at: number
  end: number
  /** `>`, `>>`, `<`, `<<`, `<<<`, `>&` …, without a number before it. */
  op: string
  target?: Word
  heredoc?: Heredoc
}

export interface PlacedCommand {
  at: number
  end: number
  words: Word[]
  redirects: Redirect[]
  /** It reads what the command before it prints, or stands in `( … )` that does. */
  piped: boolean
  /** Inside `$(…)` or `(…)`: what is around it can give it input too. */
  inside: boolean
  /** The place of the innermost `(` around it. */
  group?: number
}

const REDIRECT_RE = /(?:\d+|\{\w+\})?(&>>|&>|<<<|<<|<>|>>|>\||>&|<&|<|>)/y
const DELIMITER_RE = /(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|(\\?)([A-Za-z_0-9.-]+))/y
const at = (re: RegExp, src: string, i: number): RegExpExecArray | null => {
  re.lastIndex = i
  return re.exec(src)
}

/** `$(… $(… $(…)))`: more than this is no everyday command, and is judged as it was typed. */
const MAX_DEPTH = 20

class Reader {
  readonly commands: PlacedCommand[] = []
  private depth = 0
  constructor(private readonly src: string) {}

  /** `$(…)`, `<(…)` or a backtick text that opens at `open`: its end, after the commands in it were read. -1 = no end. */
  private skipNested(open: number): number {
    if (this.depth >= MAX_DEPTH) return -1
    const end = matchParen(this.src, open)
    if (end < 0) return -1
    this.depth++
    // `$((1 + 2))` runs nothing.
    const isRead = this.src[open + 1] === '(' || this.read(open + 1, end, open)
    this.depth--
    return isRead ? end + 1 : -1
  }

  private word(from: number, to: number): Word | null {
    const { src } = this
    let text = ''
    let loose = ''
    let fixed = true
    let open = false
    let quoted = false
    let i = from
    const both = (s: string) => {
      text += s
      loose += s
    }
    while (i < to) {
      const c = src[i]
      if (!quoted) {
        if ((c === '<' || c === '>') && src[i + 1] === '(') {
          const end = this.skipNested(i + 1)
          if (end < 0) return null
          fixed = false
          loose += src.slice(i, end)
          i = end
          continue
        }
        if (/[\s;&|<>()]/.test(c)) break
        if (c === "'") {
          const end = src.indexOf("'", i + 1)
          if (end < 0 || end >= to) return null
          both(src.slice(i + 1, end))
          i = end + 1
          continue
        }
      }
      if (c === '"') {
        quoted = !quoted
        i++
        continue
      }
      if (c === '\\') {
        const n = src[i + 1]
        if (n === undefined) return null
        if (n !== '\n') both(!quoted || /[$`"\\]/.test(n) ? n : '\\' + n)
        i += 2
        continue
      }
      if (c === '`') {
        const end = closingBacktick(src, i + 1)
        if (end < 0 || end >= to) return null
        fixed = false
        loose += src.slice(i, end + 1)
        i = end + 1
        continue
      }
      if (c === '$') {
        const n = src[i + 1] ?? ''
        if (n === '(') {
          const end = this.skipNested(i + 1)
          if (end < 0 || end > to) return null
          fixed = false
          loose += src.slice(i, end)
          i = end
          continue
        }
        if (!quoted && n === "'") {
          const dec = decodeAnsiC(src, i + 2)
          if (!dec || dec.end > to) return null
          both(dec.text)
          i = dec.end
          continue
        }
        if (!quoted && n === '"') {
          i++
          continue
        }
        if (/[\w{@*#?$!-]/.test(n)) fixed = false
        // `${X:-a b}`: one piece, whatever stands in it.
        const end = n === '{' ? src.indexOf('}', i) + 1 : i + 1
        if (end <= 0 || end > to) return null
        both(src.slice(i, end))
        i = end
        continue
      }
      if (!quoted && /[*?[{~]/.test(c)) open = true
      both(c)
      i++
    }
    return quoted ? null : { at: from, end: i, text: fixed ? text : null, loose, open }
  }

  /** Reads the commands between two places. false = something here is not known. */
  read(from: number, to: number, within?: number): boolean {
    const { src } = this
    let words: Word[] = []
    let redirects: Redirect[] = []
    let piped = false
    /** For every open `(`: its place, and whether a pipe leads into it. */
    const groups: Array<{ at: number; piped: boolean }> = []
    const waiting: Array<{ redirect: Redirect; delim: string; stripTabs: boolean; quoted: boolean }> = []
    const close = (operator: string) => {
      const parts = [...words, ...redirects]
      if (parts.length > 0) this.commands.push({ at: Math.min(...parts.map((p) => p.at)), end: Math.max(...parts.map((p) => p.end)), words, redirects, piped: piped || groups.some((g) => g.piped), inside: within !== undefined || groups.length > 0, group: groups[groups.length - 1]?.at ?? within })
      if (parts.length > 0 || operator !== '\n') piped = operator === '|' || operator === '|&'
      words = []
      redirects = []
    }
    let i = from
    while (i < to) {
      const c = src[i]
      if (c === '\\' && src[i + 1] === '\n') {
        i += 2
        continue
      }
      if (c === '\n') {
        close('\n')
        i++
        for (const h of waiting.splice(0)) {
          const end = heredocEnd(src, i, h.delim, h.stripTabs)
          if (end < 0 || end > to) return false
          const text = src.slice(i, Math.max(i, src.lastIndexOf('\n', end - 1) + 1))
          h.redirect.heredoc = { text: h.stripTabs ? text.replace(/^\t+/gm, '') : text, from: i, to: end, fixed: h.quoted || !/[$`\\]/.test(text) }
          i = src[end] === '\n' ? end + 1 : end
        }
        continue
      }
      if (/\s/.test(c)) {
        i++
        continue
      }
      if (c === '#') {
        while (i < to && src[i] !== '\n') i++
        continue
      }
      const nestedWord = (c === '<' || c === '>') && src[i + 1] === '('
      const r = nestedWord ? null : at(REDIRECT_RE, src, i)
      if (r) {
        const redirect: Redirect = { at: i, end: i + r[0].length, op: r[1] }
        i = redirect.end
        if (r[1] === '<<') {
          const d = at(DELIMITER_RE, src, i)
          if (!d) return false
          i += d[0].length
          waiting.push({ redirect, delim: d[2] ?? d[3] ?? d[5], stripTabs: d[1] === '-', quoted: d[2] !== undefined || d[3] !== undefined || d[4] !== '' })
        } else {
          while (src[i] === ' ' || src[i] === '\t') i++
          const target = this.word(i, to)
          if (!target || target.end === i) return false
          redirect.target = target
          i = target.end
        }
        redirect.end = i
        redirects.push(redirect)
        continue
      }
      const operator = /[;&|()]/.test(c) ? (/^(?:&&|\|\||\|&|;;&?|;&)/.exec(src.slice(i, i + 3))?.[0] ?? c) : ''
      if (operator) {
        const intoGroup = piped
        close(operator)
        if (operator === '(') groups.push({ at: i, piped: intoGroup })
        if (operator === ')') groups.pop()
        i += operator.length
        continue
      }
      const word = this.word(i, to)
      if (!word || word.end === i) return false
      words.push(word)
      i = word.end
    }
    close('\n')
    return waiting.length === 0
  }
}

/** The commands of a line in the order in which they end, those in `$(…)` before the one around them. null = not read. */
export function placedCommands(line: string): PlacedCommand[] | null {
  const reader = new Reader(line)
  return reader.read(0, line.length) ? reader.commands : null
}
