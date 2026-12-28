import type { NormalizedOperation } from '@usevelar/shared'
import type { ShellCommand } from './shell-analysis'
import { gitInvocation, positionals } from './coverage-rules'
import { shellAnalysisOf } from './shell-rules'

/**
 * Whether a force push to main or master that `git-force-push-protected-branch`
 * sees in a command of several lines comes from the push itself (2026-12-27).
 *
 * The rule looks for the flag and for the branch in the whole text. With
 * `rm -f x` on one line, the word "main" in a sentence on another, and
 * `git push origin $commit:refs/heads/pictures/x` on a third, all three were
 * there and nothing was forced. So a command that the rule would stop is looked
 * at once more, line by line: only the line of the push counts, and what the
 * text gives to the variables on it.
 *
 * This can only take a stop away, and only when all of it can be read. The rule
 * keeps its verdict for arguments of a function or a script, `read`, a quote
 * that does not end, PowerShell, and for a forced push that does not say which
 * branch it goes to (`git checkout main`, then `git push --force`).
 */

/** `--force`, `-f`, `+ref`, and the forms that delete: `--delete`, `-d`, `:ref`. */
const FORCED_RE = /(?:--force(?:-with-lease)?|--delete|(?<![\w-])-[a-zA-Z]*[fd])(?!\w)|(?<![\w+])\+|(?:^|[\s('"]):(?=\S)/
const PROTECTED_RE = /\b(?:main|master)\b/i
/** `git push`, `git -C repo push`; not `git stash push`. */
const PUSH_RE = /\bgit(?:\s+-{1,2}[^\s;&|]+(?:\s+[^\s;&|-][^\s;&|]*)??)*\s+push\b([^;&|\n]*)/gi
const PUSH_VALUED = new Set(['-o', '--push-option', '--receive-pack', '--exec', '--repo'])
const MAX_DEPTH = 20
const MAX_NAMES = 40
const MAX_PUSHES = 20

/** The text of a view and the same as the shell will see it. Set by evaluate(). */
export const WRITTEN_AS = new WeakMap<object, { text: string; normalized: string }>()

type Cut = (from: number, to: number) => void
type Until = 'end' | ')' | 'word'

/** Reads shell text from `i` to the end, to the `)` that closes a group, or to the end of a word. -1 = it does not end. */
function walk(s: string, i: number, until: Until, depth = 0, cut?: Cut): number {
  if (depth > MAX_DEPTH) return -1
  const begin = i
  let line = i
  const heredocs: Array<{ end: string; tabs: boolean }> = []
  while (i < s.length) {
    const ch = s[i]
    if (until === 'word' && /[\s;&|<>)]/.test(ch)) return i
    if (ch === '\\') i += 2
    else if (ch === "'" || ch === '"' || ch === '`') {
      i = quoteEnd(s, i, depth)
      if (i < 0) return -1
    } else if (ch === '(') {
      i = walk(s, i + 1, ')', depth + 1)
      if (i < 0) return -1
      i++
    } else if (ch === ')') {
      // `case x in a) …` inside a group: which `)` closes it is not clear.
      if (until === ')') return /\bcase\s+\S+\s+in\b/.test(s.slice(begin, i)) ? -1 : i
      i++
    } else if (ch === '#' && /[\s;&|(]/.test(s[i - 1] ?? '\n')) {
      while (i < s.length && s[i] !== '\n') i++
    } else if (s.startsWith('<<<', i)) i += 3
    else if (s.startsWith('<<', i)) {
      const m = /^<<(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([\w.-]+))/.exec(s.slice(i, i + 200))
      if (m) heredocs.push({ end: m[2] ?? m[3] ?? m[4], tabs: m[1] === '-' })
      i += m ? m[0].length : 2
    } else if (ch === '\n') {
      cut?.(line, i)
      i++
      for (const h of heredocs.splice(0)) {
        const from = i
        let end = -1
        while (i < s.length && end < 0) {
          const next = s.indexOf('\n', i)
          const stop = next < 0 ? s.length : next
          const text = s.slice(i, stop)
          if ((h.tabs ? text.replace(/^\t+/, '') : text) === h.end) end = i
          i = stop + 1
        }
        if (end < 0) return -1
        if (cut) for (const [a, b] of logicalLines(s.slice(from, end), depth + 1) ?? [[0, end - from]]) cut(from + a, from + b)
      }
      line = i
    } else i++
  }
  if (until === ')' || heredocs.length > 0) return -1
  cut?.(line, s.length)
  return s.length
}

/** The place after the quote that starts at `i`. -1 = it does not end. */
function quoteEnd(s: string, i: number, depth: number): number {
  if (depth > MAX_DEPTH) return -1
  const quote = s[i]
  const ansi = quote === "'" && s[i - 1] === '$'
  for (i++; i < s.length; i++) {
    if (s[i] === quote) return i + 1
    if (quote === "'") {
      if (ansi && s[i] === '\\') i++
    } else if (s[i] === '\\') i++
    else if (quote === '"' && s[i] === '`') {
      i = quoteEnd(s, i, depth + 1)
      if (i < 0) return -1
      i--
    } else if (quote === '"' && s[i] === '$' && s[i + 1] === '(') {
      i = walk(s, i + 2, ')', depth + 1)
      if (i < 0) return -1
    }
  }
  return -1
}

/** Where bash starts a new line: not inside quotes and `( … )`. The lines of a heredoc count as lines. null = not clear. */
function logicalLines(s: string, depth = 0): Array<[number, number]> | null {
  const lines: Array<[number, number]> = []
  return walk(s, 0, 'end', depth, (from, to) => lines.push([from, to])) < 0 ? null : lines
}

/** `$F`, `${F…}`: the names. null = also `$1`, `$@`, `${!F}`, whose value comes from somewhere else. */
function namesIn(text: string): string[] | null {
  const names: string[] = []
  // `awk '{print $1}'`: a field, not an argument.
  for (const m of text.replace(/\bawk\s+(?:-F\s*\S+\s+)?'[^']*'/g, 'awk').matchAll(/\$(?:\{([!#]?)([A-Za-z_]\w*|[\d@*])|([A-Za-z_]\w*|[\d@*]))/g)) {
    const name = m[2] ?? m[3]
    if (m[1] === '!' || /^[\d@*]/.test(name)) return null
    names.push(name)
  }
  return names
}

/** What the text gives to the variable `name`, and the lines that compare it. null = not all of it can be read. */
function givenTo(name: string, s: string, lines: string[]): { values: string[]; compared: string[] } | null {
  const named = new RegExp(String.raw`\b${name}\b`)
  const used = new RegExp(String.raw`\$\{?${name}\b`)
  // `read F`, `case $F in`: the word, and the name anywhere after it.
  const after = (parts: string[], word: RegExp, what: RegExp) => parts.some((p) => word.test(p) && what.test(p.slice(p.search(word))))
  if (after(s.split(/[\n;|&]/), /\b(?:read|mapfile|readarray|getopts)\b/, named) || after(s.split('\n'), /\bcase\b/, used)) return null
  if (new RegExp(String.raw`\bprintf\s+-v\s*['"]?${name}\b|\b(?:declare|local|typeset)\s+-\w*n|\b(?:for|select)\s+${name}\b(?!\s+in\b)`).test(s)) return null
  const values: string[] = []
  for (const m of s.matchAll(new RegExp(String.raw`(?<![\w$])${name}(?:\[[^\]\n]*\])?\+?=|\$\{${name}:?=`, 'g'))) {
    const from = m.index + m[0].length
    const to = walk(s, from, 'word')
    if (to < 0) return null
    values.push(s.slice(from, to))
  }
  for (const m of s.matchAll(new RegExp(String.raw`\b(?:for|select)\s+${name}\s+in\b([^\n;]*)`, 'g'))) values.push(m[1])
  return { values, compared: lines.filter((l) => used.test(l) && /\[|\btest\b/.test(l)) }
}

/** The line of a push, with everything the text gives to the variables on it. null = not all of it can be read. */
function reachOf(line: string, s: string, lines: string[]): { text: string; values: Map<string, string[]> } | null {
  const values = new Map<string, string[]>()
  // The loop also goes through what is added while it runs.
  const parts = new Set([line])
  for (const part of parts) {
    const names = namesIn(part)
    if (!names) return null
    for (const name of names) {
      if (values.has(name)) continue
      const given = values.size < MAX_NAMES ? givenTo(name, s, lines) : null
      if (!given) return null
      values.set(name, given.values)
      for (const p of [...given.values, ...given.compared]) parts.add(p)
    }
  }
  return { text: [...parts].join(' '), values }
}

/** `$b`, `${b}` on its own: every word the text gives it, when all are plain words that cannot be options. */
function plainValues(word: string, values?: Map<string, string[]>): string[] | null {
  const name = /^\$\{?([A-Za-z_]\w*)\}?$/.exec(word)?.[1]
  const words = name === undefined ? [] : (values?.get(name) ?? []).flatMap((v) => v.replace(/["']/g, '').trim().split(/\s+/))
  return words.length > 0 && words.every((w) => /^[\w./][\w./-]*$/.test(w)) ? words : null
}

/** `$F` on its own: the text gives it nothing but options, or nothing at all. */
function onlyOptions(word: string, values?: Map<string, string[]>): boolean {
  const given = values?.get(/^\$\{?([A-Za-z_]\w*)\}?$/.exec(word)?.[1] ?? '') ?? []
  return given.length > 0 && given.every((v) => /^(?:-[\w-]+(?:\s+-[\w-]+)*)?$/.test(v.replace(/["']/g, '').trim()))
}

/** The refspec goes to a branch that the text names, and it is not main or master. */
function goesElsewhere(ref: string, values?: Map<string, string[]>): boolean {
  // `${b:-…}`: its `:` is not the one of the refspec.
  if (/\$\{\w*[^\w}]/.test(ref)) return false
  const branch = ref.replace(/^\+/, '').split(':').pop()!.replace(/^(?:refs\/)?(?:heads\/)?/, '')
  const given = plainValues(branch, values)
  if (given) return given.every((w) => goesElsewhere(w))
  const to = branch.toLowerCase()
  if (to === '' || to === 'head' || to === '@' || PROTECTED_RE.test(to.split(/[/$]/)[0]) || /[*?[{]/.test(to.replace(/\$\{/g, '$'))) return false
  // `feat/$n` never becomes main. `ma$n` could.
  const start = to.split(/[^\w./-]|__velar/)[0]
  return start === to || (start !== '' && !'main'.startsWith(start) && !'master'.startsWith(start))
}

/** Every branch the push goes to is named, and none is main or master. Without a refspec it is the current branch. */
function namesOtherBranch(words: string[], values?: Map<string, string[]>): boolean {
  if (words.some((w) => /^--(?:repo|all|mirror|branches)/.test(w))) return false
  const known: string[] = []
  for (const w of words) {
    if (/^[^$\u0001`]/.test(w) && !w.startsWith('__VELAR')) known.push(w)
    else if (/^\$(?:\w+|\{\w+\}):/.test(w) || plainValues(w, values)) known.push(w)
    // `git push $F origin`: no branch is named when $F is an option. Any other value could be one.
    else if (!onlyOptions(w, values)) return false
  }
  const refs = positionals(['push', ...known], PUSH_VALUED).slice(1)
  return refs.length > 0 && refs.every((r) => goesElsewhere(r, values))
}

/** A loop is judged once for each value: every push the shell will see is one of those written, with the values put in. */
function onlyRepeats(seen: string[], written: string[], s: string): boolean {
  if (!/\bfor\b/.test(s)) return false
  const forms = written.map((w) => {
    const parts = w.replace(/\d*[<>].*$/, '').replace(/["']/g, '').trim().split(/\$(?:\{\w+\}|\w+)/)
    return new RegExp('^' + parts.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')).join('\\S*') + '\\s*$')
  })
  return seen.every((w) => forms.some((f) => f.test(w)))
}

const hasForceFlag = (c: ShellCommand, rest: string[]): boolean => !!c.argsFromStdin || rest.some((w) => /^--for/.test(w) || /^-[a-zA-Z]*f/.test(w))

/** The flag and the branch stand on the line of a push, or in what its variables get; or that cannot be told. */
export function forcesProtectedOnItsLine(op: NormalizedOperation, original: NormalizedOperation): boolean {
  const written = WRITTEN_AS.get(op)
  if (!written || original.shellDialect === 'powershell') return true
  // Same length: the places stay right.
  const s = written.text.replace(/\\\r?\n/g, (x) => ' '.repeat(x.length))
  const spans = logicalLines(s)
  if (!spans || spans.length < 2) return true
  const lines = spans.map(([a, b]) => s.slice(a, b))
  const pushes = [...s.matchAll(PUSH_RE)]
  // `gi''t push`, `git $P`: a push that is not written out. One in a comment is none.
  const live = pushes.filter((m) => !/(?:^|\s)#/.test(s.slice(s.lastIndexOf('\n', m.index) + 1, m.index)))
  const seen = written.normalized.match(PUSH_RE) ?? []
  if (pushes.length > MAX_PUSHES || (live.length < seen.length && !onlyRepeats(seen, live.map((m) => m[0]), s))) return true

  for (const m of pushes) {
    const at = m.index + m[0].length - m[1].length - 1
    const line = lines[spans.findIndex(([a, b]) => at >= a && at < b)]
    const reach = line === undefined ? null : reachOf(line, s, lines)
    if (!reach) return true
    if (!FORCED_RE.test(m[1]) && !(/[$`]/.test(m[1]) && FORCED_RE.test(reach.text))) continue
    const words = m[1].replace(/\d*[<>].*$/, '').replace(/["'\\]/g, '').split(/\s+/).filter(Boolean)
    if (PROTECTED_RE.test(reach.text) || !namesOtherBranch(words, reach.values)) return true
  }
  // The words as the analysis has them: `$X$Y` put together, `sh -c`.
  return (shellAnalysisOf(original)?.commands ?? []).some((c) => {
    const g = gitInvocation(c)
    return g?.sub === 'push' && hasForceFlag(c, g.rest) && (PROTECTED_RE.test(g.rest.join(' ')) || !namesOtherBranch(g.rest))
  })
}
