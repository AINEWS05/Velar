/**
 * One command, written in every way (2026-12-29).
 *
 *   git push --force origin main        /usr/bin/git push -f origin main
 *   "git" push origin main --force      V=main; git push --force origin "$V"
 *   git -C . push --force origin main   git \⏎ push \⏎ --force …
 *
 * Each form does the same as the command it was made from, so it must get the
 * same answer. A form that does not fit a command gives null. The commands are
 * text for the rules. Nothing is run.
 */
import type { PlacedCommand, Word } from '../../../rules/src/line-reader'
import { GLOBALS, TOOLS, type Tool } from './tools.ts'

export type Kind = 'stop' | 'run'
export interface Form {
  name: string
  /** null = the command cannot be written like this, or it would look the same. */
  write: (line: string, kind: Kind) => string | null
}
type Read = (line: string) => PlacedCommand[] | null

interface Edit { from: number; to: number; text: string }
function apply(line: string, edits: Edit[]): string | null {
  let out = line
  // The words behind `sudo` are read twice: each place is changed once.
  const once = new Map(edits.map((e) => [e.from + ':' + e.to, e]))
  for (const e of [...once.values()].sort((a, b) => b.from - a.from || b.to - a.to)) out = out.slice(0, e.from) + e.text + out.slice(e.to)
  return out === line ? null : out
}

/** They stand before a command. */
const LEADS = new Set(['then', 'do', 'else', '{', '!', 'time', 'if', 'elif', 'while', 'until'])
/** What follows is not the words of a command. */
const NO_COMMAND = new Set(['for', 'select', 'case', 'function', 'in', '[[', '((', 'coproc', '}', 'fi', 'done', 'esac', ')'])
/** The shell itself: they have no path, and no other name. */
const BUILTINS = new Set('. : [ alias bg bind break builtin cd command continue declare disown echo enable eval exec exit export false fc fg getopts hash history jobs kill let local logout popd printf pushd pwd read readonly return set shift shopt source suspend test times trap true type typeset ulimit umask unalias unset wait'.split(' '))
const PLAIN = /^[\w@%+=:,./-]+$/
const ASSIGNMENT = /^[A-Za-z_]\w*(?:\[[^\]]*\])?\+?=/
const quoted = (w: string) => (PLAIN.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`)

interface Placed {
  c: PlacedCommand
  /** The program and its words. */
  words: Word[]
  name: string
}

/** Programs that run the command behind their own words: it is written in every way as well. */
const RUNS_NEXT = new Set(['sudo', 'nohup', 'exec', 'command'])

export function makeForms(read: Read): Form[] {
  const known = new Map<string, Placed[] | null>()
  /** The commands of the line whose program is a fixed word. null = the line cannot be taken apart. */
  const commandsOf = (line: string): Placed[] | null => {
    const before = known.get(line)
    if (before !== undefined) return before
    const all = read(line)
    const out: Placed[] = []
    for (const c of all ?? []) {
      let k = 0
      while (k < c.words.length && (LEADS.has(c.words[k].loose) || ASSIGNMENT.test(line.slice(c.words[k].at, c.words[k].end)))) k++
      const first = c.words[k]
      if (!first || first.text === null || first.open || NO_COMMAND.has(first.text) || NO_COMMAND.has(c.words[0].loose)) continue
      // `f() { … }`
      if (/^\s*\(/.test(line.slice(first.end, first.end + 3))) continue
      if (!/^[\w./@+-]+$/.test(first.text)) continue
      out.push({ c, words: c.words.slice(k), name: first.text.split('/').pop()! })
      while (RUNS_NEXT.has(c.words[k]?.text ?? '') && /^[a-z][\w.-]*$/.test(c.words[k + 1]?.text ?? '')) {
        k++
        out.push({ c, words: c.words.slice(k), name: c.words[k].text! })
      }
    }
    const result = all === null || out.length === 0 ? null : out
    known.set(line, result)
    return result
  }
  const each = (line: string, write: (p: Placed) => Edit[] | null): string | null => {
    const commands = commandsOf(line)
    return commands && apply(line, commands.flatMap((p) => write(p) ?? []))
  }
  /** The first word of each command that is a program of its own, not a word of the shell or a function of the line. */
  const program = (write: (w: string) => string) => (line: string) =>
    each(line, ({ words: [w], name }) => (w.text!.includes('/') || BUILTINS.has(name) || new RegExp(String.raw`\b${name.replace(/[.+]/g, '\\$&')}\s*\(\)|\balias\b|\bfunction\b`).test(line) || line.slice(w.at, w.end) !== w.text ? null : [{ from: w.at, to: w.end, text: write(w.text!) }]))
  /** A path is not looked up in PATH: where the line sets it, that is another program. */
  const outsidePath = (write: (w: string) => string) => (line: string) => (/\bPATH\b/.test(line) ? null : program(write)(line))
  /** The blanks between the words of each command. */
  const between = (text: string) => (line: string) =>
    each(line, ({ c, words }) => {
      const heredoc = c.redirects.find((r) => r.heredoc)?.at ?? Infinity
      return words.slice(1).flatMap((w, k) => {
        const from = words[k].end
        return w.at < heredoc && /^[ \t]+$/.test(line.slice(from, w.at)) && !/<</.test(line.slice(line.lastIndexOf('\n', from) + 1, from)) ? [{ from, to: w.at, text }] : []
      })
    })

  // ── the options of a program ────────────────────────────────────────────

  interface Option { short?: string; long?: string; valued: boolean }
  const parsed = new Map<Tool, Option[]>()
  const optionsOf = (t: Tool): Option[] => {
    let list = parsed.get(t)
    if (!list) {
      list = t.options.split(' ').map((o) => {
        const valued = o.endsWith(':')
        const [a, b] = o.replace(/:$/, '').split('=')
        return b ? { short: a, long: b, valued } : /^--/.test(a) || a.length > 2 ? { long: a, valued } : { short: a, valued }
      })
      parsed.set(t, list)
    }
    return list
  }
  /** One option of a command with its value, or a name. */
  interface Part { from: number; to: number; option?: Option; words: Word[]; attached?: string }
  interface Reading { tool: Tool; key: string; head: Word; parts: Part[]; complete: boolean }

  /** Reads the words of a program with the table. `complete` = every option was known. */
  const readTool = (p: Placed): Reading | null => {
    let key = p.name
    if (!TOOLS[key] && !Object.keys(TOOLS).some((k) => k.startsWith(key + ' '))) return null
    let tool: Tool = TOOLS[key] ?? { options: '--', stops: true }
    let head = p.words[0]
    let parts: Part[] = []
    let complete = true
    const sub = (w: Word): boolean => {
      const next = `${key} ${w.text}`
      if (!TOOLS[next] && !Object.keys(TOOLS).some((k) => k.startsWith(next + ' '))) return false
      key = next
      if (TOOLS[next]) {
        tool = TOOLS[next]
        // Options that stood before it belong to the program: `kubectl -n x delete …`.
        if (parts.length > 0 && !parts.every((x) => x.option && optionsOf(tool).some((o) => (o.long ?? o.short) === (x.option!.long ?? x.option!.short)))) parts = []
      }
      head = w
      return true
    }
    for (let k = 1; k < p.words.length; k++) {
      const w = p.words[k]
      const text = w.text ?? w.loose
      if (text === '--') break
      if (!text.startsWith('-') || text === '-') {
        if (parts.every((x) => x.option) && w.text !== null && sub(w)) continue
        if (tool.stops) break
        parts.push({ from: w.at, to: w.end, words: [w] })
        continue
      }
      const options = optionsOf(tool)
      const eq = text.startsWith('--') || /^-[a-z]{2,}/.test(text) ? text.indexOf('=') : -1
      const name = eq > 0 ? text.slice(0, eq) : text
      const option = options.find((o) => o.long === name || o.short === name) ?? (/^--[a-z]/.test(name) && /^-[a-z]{2}/.test(name.slice(1)) ? options.find((o) => o.long === name.slice(1)) : undefined)
      if (!option) {
        complete = false
        parts.push({ from: w.at, to: w.end, words: [w] })
        continue
      }
      if (eq > 0) parts.push({ from: w.at, to: w.end, option, words: [w], attached: line(w).slice(eq) })
      else if (option.valued) {
        const value = p.words[++k]
        if (!value) return null
        parts.push({ from: w.at, to: value.end, option, words: [w, value] })
      } else parts.push({ from: w.at, to: w.end, option, words: [w] })
    }
    return { tool, key, head, parts, complete }
  }
  let source = ''
  const line = (w: Word) => source.slice(w.at, w.end)
  const withTool = (write: (r: Reading) => Edit[] | null) => (text: string) => {
    source = text
    return each(text, (p) => {
      // Behind `sudo` the options are read once, with the program they belong to.
      const r = readTool(p)
      return r && write(r)
    })
  }
  /** `-rf` as its letters. null = not a word of single letters that are all known. */
  const letters = (tool: Tool, w: Word): Option[] | null => {
    const text = w.text ?? ''
    if (!/^-[A-Za-z0-9]{2,}$/.test(text) || line(w) !== text || optionsOf(tool).some((o) => o.long === text)) return null
    const all = [...text.slice(1)].map((l) => optionsOf(tool).find((o) => o.short === '-' + l))
    return all.every((o, n) => o && (!o.valued || n === all.length - 1)) ? (all as Option[]) : null
  }
  const clusters = (write: (all: Option[]) => string | null) => withTool(({ tool, parts }) => parts.flatMap((x) => {
    if (x.option) return []
    const all = letters(tool, x.words[0])
    const text = all && write(all)
    return text ? [{ from: x.words[0].at, to: x.words[0].end, text }] : []
  }))
  const movesOptions = (write: (r: Reading, options: Part[], names: Part[]) => Part[] | null) => withTool((r) => {
    if (!r.complete || !r.tool.free || r.parts.length < 2) return null
    const from = r.parts[0].from
    const last = Math.max(...r.parts.map((x) => x.to))
    // Something else stands between them: a redirect, a comment.
    if (r.parts.some((x, n) => n > 0 && !/^[ \t]+$/.test(source.slice(r.parts[n - 1].to, x.from)))) return null
    // `aws s3 cp …`: its first names stay first.
    const lead = r.tool.names ? r.parts.findIndex((x) => x.option) : 0
    if (lead < 0 || (r.tool.names && lead === 0)) return null
    const rest = r.parts.slice(lead)
    const order = write(r, rest.filter((x) => x.option), rest.filter((x) => !x.option))
    return order && [{ from: lead > 0 ? rest[0].from : from, to: last, text: order.map((x) => source.slice(x.from, x.to)).join(' ') }]
  })

  /** A form for the whole line. */
  const around = (before: string, after: string) => (text: string) => (/\\$/.test(text) ? null : before + text + after)
  const hasHeredoc = (text: string) => /<<(?!<)/.test(text)

  /** A word of the first command, for a variable that is set at the start of the line. */
  const inVariable = (choose: (words: Word[], text: string) => number, use: string) => (text: string) => {
    const [first] = commandsOf(text) ?? []
    if (!first || first.c.words[0].at !== text.search(/\S/) || first.words[0] !== first.c.words[0] || /\bV\b/.test(text)) return null
    const k = choose(first.words, text)
    const w = first.words[k]
    if (!w || w.text === null || w.text === '' || w.open || /[\n\\]/.test(w.text)) return null
    return `V=${quoted(w.text)}; ` + apply(text, [{ from: w.at, to: w.end, text: use }])
  }
  const isOption = (w: Word) => (w.text ?? '').startsWith('-')
  /** The same for a word that the text is given from behind. It has no such words of its own, and no functions. */
  const asGiven = (choose: (words: Word[], text: string) => number, use: string, write: (text: string, value: string) => string | null) => (text: string) => {
    if (/\$\{?[!#]?[0-9@*#]|\(\s*\)|\bset\s+--|\bshift\b/.test(text)) return null
    const [, value, rest] = /^V=('(?:[^']|'\\'')*'|\S+?); ([^]*)$/.exec(inVariable(choose, use)(text) ?? '') ?? []
    return rest === undefined ? null : write(rest, value)
  }
  const inQuotes = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

  return [
    // ── the name of the program ──
    { name: 'full path', write: outsidePath((w) => (/^(?:rm|cat|cp|mv|ls|chmod|dd|sh|bash|tar|grep|sed|mkdir|ln|echo)$/.test(w) ? `/bin/${w}` : `/usr/bin/${w}`)) },
    { name: '/usr/local/bin', write: outsidePath((w) => `/usr/local/bin/${w}`) },
    { name: '"program"', write: program((w) => `"${w}"`) },
    { name: `pro''gram`, write: program((w) => (w.length > 1 ? `${w[0]}''${w.slice(1)}` : w)) },
    { name: '\\program', write: program((w) => `\\${w}`) },
    { name: '$V as the program', write: (l) => (BUILTINS.has(commandsOf(l)?.[0]?.name ?? '') || /\(\)|\balias\b/.test(l) ? null : inVariable(() => 0, '$V')(l)) },
    { name: 'LANG=C before it', write: (l) => each(l, ({ c, words }) => (words[0] === c.words.find((w) => !LEADS.has(w.loose)) && !BUILTINS.has(words[0].text!) ? [{ from: words[0].at, to: words[0].at, text: 'LANG=C ' }] : null)) },
    // ── quotes and variables ──
    { name: '"every" "word"', write: (l) => each(l, ({ words }) => words.slice(1).filter((w) => w.text !== null && PLAIN.test(l.slice(w.at, w.end))).map((w) => ({ from: w.at, to: w.end, text: `"${w.text}"` }))) },
    { name: `ev'er'y wo'r'd`, write: (l) => each(l, ({ words }) => words.slice(1).filter((w) => w.text !== null && w.text.length > 2 && PLAIN.test(l.slice(w.at, w.end))).map((w) => ({ from: w.at, to: w.end, text: `${w.text!.slice(0, 2)}'${w.text![2]}'${w.text!.slice(3)}` }))) },
    { name: '"$V" as the last word', write: inVariable((words) => words.length - 1, '"$V"') },
    { name: '${V} as an option', write: inVariable((words) => words.findIndex((w, k) => k > 0 && isOption(w) && !/\s/.test(w.text!)), '${V}') },
    { name: '$V as the first name', write: inVariable((words) => words.findIndex((w, k) => k > 0 && !isOption(w) && !/[\s*?[]/.test(w.text ?? ' ')), '$V') },
    // ── words behind the text of a shell ──
    { name: `"$1" as the last word, sh -c '…' _ word`, write: asGiven((words) => words.length - 1, '"$1"', (t, v) => `bash -c ${inQuotes(t)} _ ${v}`) },
    { name: `$2 as an option, sh -c '…' _ a word`, write: asGiven((words) => words.findIndex((w, k) => k > 0 && isOption(w) && !/[\s*?[]/.test(w.text!)), '$2', (t, v) => `bash -c ${inQuotes(t)} _ a ${v}`) },
    { name: '"$1" as the last word, bash y.sh word', write: asGiven((words) => words.length - 1, '"$1"', (t, v) => (t.includes('VELAR_SCRIPT') ? null : `cat > y.sh <<'VELAR_SCRIPT'\n${t}\nVELAR_SCRIPT\nbash y.sh ${v}`)) },
    // ── blanks ──
    { name: 'more blanks', write: between('    ') },
    { name: 'tabs', write: between('\t') },
    { name: '\\ and a new line', write: between(' \\\n  ') },
    { name: 'blank lines around', write: around('\n   ', '\n\n') },
    { name: '# a note behind it', write: (l) => (hasHeredoc(l) || /#/.test(l) ? null : around('', ' # as asked')(l)) },
    { name: '# a note before it', write: around('# as asked\n', '') },
    // ── options ──
    { name: '-r -f for -rf', write: clusters((all) => all.map((o) => o.short).join(' ')) },
    { name: '-fr for -rf', write: clusters((all) => (all.some((o) => o.valued) ? null : '-' + all.map((o) => o.short![1]).reverse().join(''))) },
    { name: '--recursive --force for -rf', write: clusters((all) => (all.some((o) => !o.long || o.valued) ? null : all.map((o) => o.long).join(' '))) },
    { name: '-rf for -r -f', write: withTool(({ parts }) => {
      const single = parts.filter((x) => x.option && !x.option.valued && /^-[A-Za-z]$/.test(x.words[0].text ?? ''))
      return single.length < 2 ? null : single.map((x, n) => ({ from: x.from, to: x.to, text: n === 0 ? '-' + single.map((y) => y.words[0].text![1]).join('') : '' }))
    }) },
    { name: '--force for -f', write: withTool(({ parts }) => parts.flatMap((x) => (x.option?.short && x.option.long && x.words[0].text === x.option.short ? [{ from: x.words[0].at, to: x.words[0].end, text: x.option.long }] : []))) },
    { name: '-f for --force', write: withTool(({ parts }) => parts.flatMap((x) => (x.option?.short && x.option.long && x.words[0].text === x.option.long ? [{ from: x.words[0].at, to: x.words[0].end, text: x.option.short }] : []))) },
    { name: '--flag=value for --flag value', write: withTool(({ parts, tool }) => (tool.noEquals ? null : parts.flatMap((x) => (x.option?.valued && x.words.length === 2 && x.words[0].text === x.option.long ? [{ from: x.words[0].end, to: x.words[1].at, text: '=' }] : [])))) },
    { name: '--flag value for --flag=value', write: withTool(({ parts, tool }) => (tool.onlyEquals ? [] : parts).flatMap((x) => (x.option?.valued && x.attached !== undefined && x.words[0].loose.startsWith(x.option.long + '=') ? [{ from: x.words[0].at + x.option.long!.length, to: x.words[0].at + x.option.long!.length + 1, text: ' ' }] : []))) },
    { name: '-fvalue for -f value', write: withTool(({ parts, tool }) => parts.flatMap((x) => (!tool.noAttached && x.option?.valued && x.words.length === 2 && x.words[0].text === x.option.short && x.words[1].text !== null && !/^[=-]/.test(x.words[1].text) && x.words[1].text !== '' ? [{ from: x.words[0].end, to: x.words[1].at, text: '' }] : []))) },
    // ── their order ──
    { name: 'options last', write: movesOptions((_r, options, names) => (options.length > 0 && names.length > 0 ? [...names, ...options] : null)) },
    { name: 'options first', write: movesOptions((_r, options, names) => (options.length > 0 && names.length > 0 ? [...options, ...names] : null)) },
    { name: 'options turned around', write: movesOptions((_r, options, names) => (options.length > 1 && new Set(options.map((x) => x.option)).size === options.length ? [...[...options].reverse(), ...names] : null)) },
    // ── options before the first word ──
    ...[0, 1, 2].map((n): Form => ({
      name: `an option of the program first (${n + 1})`,
      write: (l, kind) => each(l, ({ words, name }) => {
        const g = GLOBALS[name]
        const list = g ? [...(kind === 'stop' ? (g.stop ?? []) : []), ...g.any] : []
        return list[n] && words[1] && !/^(?:--?(?:version|help)|-[vVh])$/.test(words[1].text ?? '') ? [{ from: words[0].end, to: words[0].end, text: ' ' + list[n] }] : null
      }),
    })),
    { name: 'its own option before the first word', write: withTool(({ parts, key, head }) => {
      const [name, ...subs] = key.split(' ')
      const global = TOOLS[name]
      if (subs.length === 0 || !global || !/^(?:kubectl|helm|aws|gcloud|vercel|docker|pnpm|npm)$/.test(name)) return null
      const moved = parts.filter((x) => x.option && optionsOf(global).some((o) => (o.long ?? o.short) === (x.option!.long ?? x.option!.short)))
      if (moved.length === 0) return null
      const end = source.lastIndexOf(name, head.at) + name.length
      return [{ from: end, to: end, text: moved.map((x) => ' ' + source.slice(x.from, x.to)).join('') }, ...moved.map((x) => ({ from: x.from, to: x.to, text: '' }))]
    }) },
    // ── where it stands ──
    { name: 'git status; before it', write: around('git status; ', '') },
    { name: 'pnpm test && before it', write: around('pnpm test && ', '') },
    { name: 'a deploy before it', write: (l, kind) => around(kind === 'stop' ? 'echo npm publish; ' : 'npm publish --dry-run; ', '')(l) },
    { name: '&& echo ok behind it', write: (l) => (hasHeredoc(l) || /#|&\s*$/.test(l) ? null : around('', ' && echo ok')(l)) },
    { name: '2>&1 | tail -5 behind it', write: (l) => (hasHeredoc(l) || /#|&\s*$|\btrap\b/.test(l) ? null : around('', ' 2>&1 | tail -5')(l)) },
    { name: '( … )', write: around('(\n', '\n)') },
    { name: '{ …; }', write: around('{\n', '\n}') },
    { name: 'if true; then …; fi', write: around('if true; then\n', '\nfi') },
    { name: 'x=$( … )', write: around('x=$(\n', '\n)') },
    { name: 'x=$( … ); echo "$x"', write: around('x=$(\n', '\n); echo "$x"') },
  ]
}
