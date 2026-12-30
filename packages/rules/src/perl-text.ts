/**
 * Tells a Perl or Ruby one-liner's code from the text it carries (2026-12-25).
 *
 * Both call a function without brackets (`unlink glob "*"`, `system "make"`),
 * so the same words in a message, a regular expression or a hash key have to
 * be told apart by reading the program: `/(unlink|rmdir)/` only searches.
 *
 * One quote read wrongly turns all the code after it into text. So where these
 * languages leave open what a sign means (`shift / 2`, `gsub /"/`), nothing is
 * taken for text: the reader gives up and the whole program counts as code.
 */
type Language = 'perl' | 'ruby'

const CLOSING: Record<string, string> = { '(': ')', '[': ']', '{': '}', '<': '>' }
/** Reading a text more often than this (many quotes that never end) is given up. */
const MAX_STEPS = 2_000_000

const RUNS = String.raw`(?:system|exec|spawn|eval)`
const REMOVES = String.raw`(?:unlink|rmdir|truncate|remove_tree|rmtree|rm_rf|rm_r|remove_dir|remove_entry(?:_secure)?)`
/** `->{a}[0]{$k}`: subscripts that only name a value. */
const PLAIN_SUBSCRIPT = String.raw`(?:\{\s*(?:-?\w+|\${1,9}\w+|'[^'\\{}]*')\s*\}|\[\s*(?:-?\d+|\${1,9}\w+)\s*\])`
/** `"@{[unlink $f]}"`, `"$h{a}{unlink $f}"`, `"#{File.unlink f}"`: a text with code in it. `"${name}"` and `"@{$list}"` are only values. */
const HOLDS_CODE_RE = {
  perl: new RegExp(String.raw`[$@]#?\{(?!\s*\^?\${0,9}\w+\s*\})|[$@]#?\${0,9}\w+(?:::\w+)*(?:(?:->)?${PLAIN_SUBSCRIPT})*(?:->)?(?!${PLAIN_SUBSCRIPT})[{[](?!\d+(?:,\d*)?\}|[^\]\s(]*\])`),
  ruby: /#\{/,
}
/** `/(?{ … })/` too. */
const REGEX_CODE_RE = { perl: new RegExp(String.raw`\(\?\??\{|` + HOLDS_CODE_RE.perl.source), ruby: /#\{/ }
/**
 * A call at the start of a statement inside a text. If a quote was read wrongly
 * after all, this is what the code taken for text looks like.
 */
const STATEMENT_IN_TEXT_RE = new RegExp(
  String.raw`[;\n][^;\n]{0,200}?(?<![\w$@%-])(?:${REMOVES}|${RUNS}|(?:File|Dir)\s{0,9}(?:\.|::)\s{0,9}delete)\b\s{0,99}(?:$|[;(<$@*%"'` + '`' + String.raw`}]|(?:glob|shift|for|foreach|if|unless|join|map|grep|q[qwx]?|[A-Z][A-Z0-9_]+)\b)`,
)

/** Words after which a `/` starts a regular expression. */
const BEFORE_REGEX = {
  perl: /(?:^|[^\w$@%&>:'.])(?:if|unless|and|or|not|xor|x|lt|gt|le|ge|eq|ne|cmp|split|grep|map|join|push|unshift|return|while|until|when|print|say|warn|die)$/,
  ruby: /(?:^|[^\w$@.:?!'])(?:if|unless|and|or|not|elsif|when|in|return|while|until|then|do|else|begin|ensure|yield)$/,
}
/** Ruby methods often called without brackets: `gsub /a/, ""`. A local variable can have the same name. */
const RUBY_TAKES_REGEX_RE = /(?:^|[^\w$@:])(?:p|puts|print|sub!?|gsub!?|scan|match\??|split|grep|index|slice)$/

/** The program without its texts and comments; null when it cannot be told what is code. */
export function codeOnly(src: string, language: Language): string | null {
  const perl = language === 'perl'
  let out = ''
  /** The end of the code so far, without the space after it: decides what the next sign means. */
  let tail = ''
  let spaced = false
  let steps = 0
  const emit = (code: string, seen = code) => {
    out += code
    if (/^\s+$/.test(seen)) spaced = true
    else {
      tail = (tail + (spaced ? ' ' : '') + seen).slice(-80)
      spaced = false
    }
  }
  /** Where the text ends that starts at `from` and was opened with `open`; -1 = it does not. */
  const endOf = (from: number, open: string): number => {
    const close = CLOSING[open] ?? open
    let depth = 1
    for (let k = from; k < src.length; k++, steps++) {
      if (src[k] === '\\') k++
      else if (src[k] === close && --depth === 0) return k
      else if (src[k] === open && close !== open) depth++
    }
    return -1
  }
  /** Ruby reads the code of `#{…}` first, with quotes of its own: `"#{h["it's"]}"`. */
  const endsInside = (inner: string) => !perl && inner.replace(/#\{[^{}"'`/%?\\]*(?:(?:'[\w .-]*'|"[\w .-]*")[^{}"'`/%?\\]*)*\}/g, '').includes('#{')
  /** What stands in the code for a text. A `|` at its start or end matters to `open`. */
  const text = (inner: string) => (/^\s*\|/.test(inner) ? '"|"' : perl && /\|\s*$/.test(inner) ? '"|"' : '""')
  /** Emits the text between `open` and its end. False when that end is not certain. */
  const emitText = (inner: string, open: string, interpolates: boolean, holdsCode: RegExp): boolean => {
    if (interpolates && endsInside(inner)) return false
    const code = (interpolates && holdsCode.test(inner)) || (!CLOSING[open] && STATEMENT_IN_TEXT_RE.test(inner))
    emit(code ? `${text(inner)};${inner};` : text(inner), '""')
    return true
  }

  /** What a `/` (in Ruby also `%` or `?`) at `i` is: the start of a text, a sign between two values, or either. */
  const signAt = (i: number): 'text' | 'between' | 'maybe' | 'unsure' => {
    if (tail === '') return 'text'
    // `$i++ / 2`; `@+` and `$r->@*` are lists.
    if (/\+\+$|--$/.test(tail) || (perl && /[@%][+-]$|\*$/.test(tail))) return 'unsure'
    if (!perl && !spaced && /[:.]$|\bdef$/.test(tail)) return 'unsure'
    const name = /\w$/.test(tail) || (!perl && /\w[?!]$/.test(tail))
    if (!name && (/(?:=>|[(,=!~&|:;[{+*<])$/.test(tail) || (/[.?]$/.test(tail) && spaced) || (perl && /[.?]$/.test(tail)))) return 'text'
    if (/["\])]$|[$@%&][\w:]*$|(?:^|[^\w$@%&.])\d[\w.]*$/.test(tail)) return 'between'
    if (name) {
      if (BEFORE_REGEX[language].test(tail)) return 'text'
      if (perl) return 'unsure'
      // Ruby: `x / 2` and `x/2` divide; `x /2` can be either.
      if (!spaced || /\s/.test(src[i + 1] ?? ' ')) return 'between'
      return RUBY_TAKES_REGEX_RE.test(tail) ? 'maybe' : 'unsure'
    }
    return 'unsure'
  }

  /** Documentation: `=pod` … `=cut`, `=begin` … `=end`. Where it ends; `from` if there is none, -1 = perhaps. */
  const afterDocumentation = (from: number): number => {
    if (!(perl ? /^=[A-Za-z]/ : /^=begin\s/).test(src.slice(from, from + 8))) return from
    if (perl && !/^$|;$/.test(tail)) return -1
    const end = (perl ? /\n=cut(?![A-Za-z])[^\n]*/ : /\n=end(?!\S)[^\n]*/).exec(src.slice(from))
    return end ? from + end.index + end[0].length : src.length
  }

  for (let i = Math.max(0, afterDocumentation(0)); i < src.length; ) {
    if (steps > MAX_STEPS) return null
    const ch = src[i]
    const rest = src.slice(i, i + 80)

    const space = /^\s+/.exec(rest)?.[0]
    if (space) {
      emit(space)
      i += space.length
      if (src[i - 1] === '\n' && (i = afterDocumentation(i)) < 0) return null
      continue
    }

    // The text of a heredoc is not read.
    if (perl ? /^<<(?:~?\s*["'`]|~?[A-Za-z_\\])/.test(rest) : /^<<[~-]?["'`A-Za-z_]/.test(rest)) return null

    // Variables, also those named with a sign: `$/`, `$"`, `$#list`.
    const variable = (ch === '$' ? /^\$(?:#?\$*(?:::)?\w+(?:::\w+)*|\$(?![{$])|#?(?=[{$])|[^\w\s{])/ : ch === '@' || (perl && ch === '%' && signAt(i) !== 'between') ? /^[@%]{1,2}(?:::)?[A-Za-z_]\w*(?:::\w+)*/ : null)?.exec(rest)?.[0]
    if (variable) {
      if (variable.length > 70) return null
      i += variable.length
      emit(/^\$(?:[^\w$#:]|[$#:]$)/.test(variable) ? (/\w/.test(src[i] ?? '') ? '$_ ' : '$_') : variable)
      // `$a'b` is an old way to write `$a::b`.
      if (perl && src[i] === "'" && /\w/.test(src[i + 1] ?? '')) return null
      continue
    }

    // Perl: `q(…)`, `s/a/b/`, `tr,a,b,`. Any sign can be the quote. Ruby: `%q(…)`, `%w[…]`, `%(…)`.
    let quote: string | undefined
    if (perl) {
      quote = /^(?:q[qwrx]?|m|s|tr|y)(?!\w)/.exec(rest)?.[0]
      const after = quote ? rest.slice(quote.length) : ''
      if (quote && (/^\s*=>/.test(after) || /->$|(?:^|\W)(?:sub|package)$/.test(tail) || (/\{(?: ?-)?$/.test(tail) && /^\s*\}/.test(after)) || (!spaced && quote === 's' && /-$/.test(tail)))) quote = undefined
      else if (quote && ((!spaced && /(?:^|[^&])&$|::$|\*$/.test(tail)) || /(?:^|\W)(?:use|no|require|goto|last|next|redo)$/.test(tail) || /^\s+[\w#]|^\s*(?:$|[)\]}>])/.test(after))) return null
    } else if (ch === '%') {
      const sign = signAt(i)
      quote = sign === 'between' ? undefined : /^%[qQwWiIrsx]?(?=[^\w\s])/.exec(rest)?.[0]
      // `puts %q(…)`: a name with a letter and a bracket after the `%` is hardly a division.
      if (quote && sign !== 'text' && !(sign === 'maybe' && /^%\w[([{<]/.test(rest))) return null
    }
    if (quote) {
      let from = i + quote.length
      while (/\s/.test(src[from])) from++
      const open = src[from]
      const end = endOf(from + 1, open)
      if (end < 0) return null
      const inner = src.slice(from + 1, end)
      i = end + 1
      const interpolates = open !== "'" || !perl
      if (/^(?:s|tr|y)$/.test(quote)) {
        // The second part: its own brackets, or up to the same sign again.
        let start = i
        if (CLOSING[open]) {
          while (/\s/.test(src[start] ?? '')) start++
          if (src[start] === undefined || src[start] === '#') return null
          start++
        }
        const last = endOf(start, CLOSING[open] ? src[start - 1] : open)
        if (last < 0) return null
        const flags = /^[a-z]*/.exec(src.slice(last + 1, last + 20))![0]
        const by = src.slice(start, last)
        i = last + 1 + flags.length
        // `s/x/unlink $f/e` runs what it puts in.
        if (quote === 's' && flags.includes('e')) emit(`"";${by};`, '""')
        else emitText(by, CLOSING[open] ? src[start - 1] : open, quote === 's', HOLDS_CODE_RE.perl)
        emitText(inner, open, quote === 's' && interpolates, REGEX_CODE_RE.perl)
      } else {
        const isRegex = /^(?:m|qr|%r)$/.test(quote)
        if (/x$/.test(quote)) emit('system ""', '""')
        if (!emitText(inner, open, !/^(?:q|qw|%[qwis])$/.test(quote) && interpolates, (isRegex ? REGEX_CODE_RE : HOLDS_CODE_RE)[language])) return null
        if (isRegex) i += /^[a-z]*/.exec(src.slice(i, i + 20))![0].length
      }
      continue
    }

    const word = (perl ? /^[A-Za-z_]\w*/ : /^[A-Za-z_]\w*(?:[?!](?![=~]))?/).exec(rest)?.[0]
    if (word) {
      if (word.length >= rest.length && rest.length === 80) return null
      emit(word)
      i += word.length
      if (perl && (/^'\w/.test(src.slice(i, i + 2)) || (word === 'format' && /^[ \t]*[\w:]*[ \t]*=[ \t]*\n/.test(src.slice(i, i + 200))))) return null
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      const end = endOf(i + 1, ch)
      if (end < 0) return null
      if (ch === '`') emit('system ""', '""')
      if (!emitText(src.slice(i + 1, end), ch, ch !== "'", HOLDS_CODE_RE[language])) return null
      i = end + 1
      continue
    }
    if (ch === '/' && src[i + 1] === '/') {
      // Perl's "or, if undefined", or an empty search.
      emit(signAt(i) === 'text' ? '""' : '||')
      i += 2
      continue
    }
    if (ch === '/') {
      const sign = signAt(i)
      const end = sign === 'between' ? -1 : endOf(i + 1, '/')
      if (sign === 'text' ? end < 0 : end >= 0 && sign === 'unsure') return null
      if (end >= 0) {
        const inner = src.slice(i + 1, end)
        if ((sign === 'maybe' && /[;\n"'`]/.test(inner)) || !emitText(inner, '/', true, REGEX_CODE_RE[language])) return null
        i = end + 1 + /^[a-z]*/.exec(src.slice(end + 1, end + 20))![0].length
        continue
      }
    }
    if (ch === '#') {
      const end = src.indexOf('\n', i)
      i = end < 0 ? src.length : end
      continue
    }
    if (perl && ch === '<' && signAt(i) !== 'between') {
      // `<~/*>`, `</tmp/a*>`: a list of files.
      const list = /^<[^\s<>;"'`#=]*>/.exec(rest)?.[0]
      if (list) {
        emit(list, '""')
        i += list.length
        continue
      }
      if (/^<[^\s<>;]*["'`#][^<>\n]*>/.test(rest)) return null
    }
    if (!perl && ch === '?' && /^\?[^\w\s]/.test(rest)) {
      // `?/` is one character; `x ?"a":"b"` a choice.
      const sign = signAt(i)
      if (sign === 'text') {
        emit('""')
        i += rest[1] === '\\' ? 3 : 2
        continue
      }
      if (sign !== 'between' && /["'`#/%]/.test(rest[1])) return null
    }
    emit(ch)
    i++
  }
  // `$n{unlink}`, `$h->{system}{exec}`: names in a hash.
  return out.replace(/(?<=[$@%]\w{1,60}|->)(?:\{\s*(?:-?\w+|\$+\w+|"")\s*\}|\[\s*(?:-?\d+|\$+\w+)\s*\]|->(?=[{[]))+/g, '{}')
}

/** Not a variable, a method of something, a Ruby symbol, part of a longer name, or the name of what is being defined. */
const PLAIN = { perl: String.raw`(?<![\w$@%]|->\s{0,9}|\bsub\s{1,9})`, ruby: String.raw`(?<![\w$@.]|(?<!:):|\bdef\s{1,9})` }
/** Not `name => 1`; in Ruby not `name: 1` and not `name = 1`. */
const NOT_KEY = { perl: String.raw`(?!\s*=>)`, ruby: String.raw`(?!:(?!:)|\s*=(?![=~]))` }
const OF = String.raw`\s{0,9}(?:&?\.|::)\s{0,9}`
/** `File.send(:unlink, f)`. */
const SENDS = String.raw`\b(?:public_send|__send__|send|method)\b[\s(]{0,9}:`

const DELETES_RE = {
  perl: new RegExp(PLAIN.perl + String.raw`(?:unlink|rmdir|truncate|remove_tree|rmtree)\b` + NOT_KEY.perl),
  ruby: new RegExp(
    [
      PLAIN.ruby + String.raw`(?:rm_rf|rm_r|rmtree|rmdir|remove_dir|remove_entry(?:_secure)?)\b` + NOT_KEY.ruby,
      String.raw`\b(?:File|Dir)${OF}(?:unlink|delete|truncate|rmdir)\b`,
      String.raw`(?:\.|::)\s{0,9}(?:unlink|rmtree|rm_rf|rm_r)\b(?!\s*=(?![=~]))`,
      String.raw`&:(?:unlink|rmtree|rm_rf)\b`,
      SENDS + String.raw`(?:unlink|delete|rmdir|rmtree|rm_rf|rm_r)\b`,
    ].join('|'),
  ),
}
const SPAWNS_RE = {
  perl: new RegExp(PLAIN.perl + String.raw`(?:system|exec)\b` + NOT_KEY.perl),
  ruby: new RegExp([PLAIN.ruby + String.raw`(?:system|exec|spawn)\b` + NOT_KEY.ruby, String.raw`\b(?:Kernel|Process|PTY)${OF}(?:system|exec|spawn)\b`, SENDS + String.raw`(?:system|exec|spawn)\b`].join('|')),
}
/** `eval "…"`, `eval <STDIN>`. In Perl `eval { … }` only catches errors. */
const EVALS_RE = {
  perl: new RegExp(PLAIN.perl + String.raw`eval\b(?!\s*(?:\{|=>))`),
  ruby: new RegExp(String.raw`(?<![\w$@]|(?<!:):)(?:eval|instance_eval|class_eval|module_eval)\b(?!:(?!:)|\s*(?:\{|do\b|=(?![=~])))|` + SENDS + String.raw`(?:eval|instance_eval)\b`),
}
/** Perl: `open(F, "cmd |")`, `open F, "-|", "cmd"`. Ruby: `open("| cmd")`, `IO.read("| cmd")`; not `f.readlines("|")`. */
const RUBY_OPENS = String.raw`(?:\bopen|\bIO\s{0,9}(?:\.|::)\s{0,9}(?:read|readlines|foreach|binread|write|binwrite))\b\s{0,9}\(?\s{0,9}`
const OPENS_COMMAND_RE = {
  perl: /\bopen\b[^;]{0,300}?"\|"/,
  ruby: new RegExp(RUBY_OPENS + String.raw`"\|"`),
}
/** The same where the program is not read, and commands in backticks. */
const RAW_COMMAND_RE = {
  perl: /\bopen\b(?:[^;"']|"[^"]{0,300}"|'[^']{0,300}'){0,300}?(?:["'({[]\s{0,9}(?:-\||\|(?!\|))|"[^"]{0,300}\|\s{0,9}"|'[^']{0,300}\|\s{0,9}'|(?<!\|)\|\s{0,9}[)}\]])|\bqx\b|`/,
  ruby: new RegExp(RUBY_OPENS + String.raw`(?:["']|%[qQ]?[^\w\s])\s{0,9}\||%x[^\w\s]|` + '`'),
}

/** What a Perl or Ruby program does with calls written the way these languages write them. */
export function perlOrRubyCalls(src: string, language: Language): { deletes: boolean; spawns: boolean; evals: boolean } {
  const read = codeOnly(src, language)
  const code = read ?? src
  return {
    deletes: DELETES_RE[language].test(code),
    spawns: SPAWNS_RE[language].test(code) || (read === null ? RAW_COMMAND_RE : OPENS_COMMAND_RE)[language].test(code),
    evals: EVALS_RE[language].test(code),
  }
}
