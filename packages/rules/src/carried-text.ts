import type { NormalizedOperation } from '@usevelar/shared'
import { gitInvocation } from './coverage-rules'
import { baseName, isChecker, isFixed, isLooking, isPlainAwkProgram, isPlainSedScript, isPython, isQuiet, isRunByTools, isShellScript, languageOf, laterStages, lineOf, NAMES_ONLY, piecesWithoutData, printedTo, readsBack, setsProgramVariable, takesNames, useBy, type Line } from './data-text'
import { pointsOutsideProject } from './dynamic-target'
import { inlineCodeRisks } from './inline-code'
import { filesWritten, loadsOnlyBuiltIns, programStrings, programText } from './program-text'
import { inlinePrograms, type OwnCommand, type OwnText, type ShellCommand } from './shell-analysis'
import { shellAnalysisOf } from './shell-rules'

/**
 * Text that a command prints, compares, replaces or leaves out (2026-12-25).
 *
 * `echo "never run terraform destroy" >> notes.md` runs no terraform, and
 * `tar --exclude=.env` does not open that file. A rule that looks for words
 * in the whole command cannot tell. So a line that was stopped is looked at
 * once more without such texts — only those where the line itself shows that
 * nothing runs them:
 *   - the command they belong to does not run its arguments (the list below);
 *   - what it prints goes to the terminal, or through commands that only
 *     look, or into a file of the project that no tool runs by itself;
 *   - nothing else on the line uses that file.
 * Everything else stays as it was. The rules that look at the commands
 * themselves always see the whole line.
 */

interface Carried {
  /** Index in argv → what to put in its place. */
  words: Map<number, string>
}

/** More than anyone writes: then nothing is left out, so a hostile line cannot make this slow. */
const MAX_CARRIED = 200
const MAX_COMMANDS = 400

/** By its bare name: `./echo` or `/tmp/x/sed` can be any program. */
const byName = (c: ShellCommand) => c.argv[0]?.toLowerCase() === c.name && !c.argsFromStdin && c.feed === undefined

/** Files that people read. Anything else may be loaded by a tool that is started on the same line. */
const DOCUMENT_RE = /\.(?:md|mdx|markdown|txt|rst|adoc|log|csv|tsv|html|svg)$/i

/** Looking commands that open no file. */
const READS_NO_FILE = new Set([...NAMES_ONLY, 'echo', 'printf', 'true', 'false', ':', 'pwd', 'sleep', 'which', 'type'])
/** Copies files, perhaps with the folder they lie in. */
const COPIERS = new Set(['cp', 'mv', 'rsync'])

/**
 * Another command of the line may carry a written file on. Which files it
 * reads cannot be told from its words (`grep -rh . docs > x.sh`, `git diff`),
 * so all that counts is where it prints: to the terminal, or not.
 */
function carriesOn(c: ShellCommand, own: OwnText): boolean {
  if (COPIERS.has(c.name)) return true
  if (!isLooking(c)) return c.argsFromStdin === true || c.feed !== undefined
  if (READS_NO_FILE.has(c.name)) return false
  const o = own.commands.find((x) => x.command === c)
  // Not among the line's own: it stands in `$(…)`.
  return !o || printedTo(o, own)?.length !== 0
}

/** A text in these files stays a text: no tool runs them by themselves, and nothing else on the line uses them. */
function staysText(files: string[], text: string, o: OwnCommand, own: OwnText, line: Line, command: string): boolean {
  if (files.length === 0) return true
  const c = o.command
  if (readsBack(command) || c.dir === null) return false
  if (files.some((f) => isRunByTools(f, c.dir, line.cwd) || /[$*?[]|__VELAR_SUBST/.test(f) || isShellScript(f, text))) return false
  if (files.some((f) => pointsOutsideProject(f, c.dir ?? undefined, line.cwd))) return false
  const names = files.map(baseName)
  const program = files.some((f) => languageOf(f) !== null)
  const later = laterStages(o)
  const others = line.commands.filter((x) => x !== c && !later.includes(x))
  if (takesNames(others, own, names) || others.some((x) => carriesOn(x, own))) return false
  if (!files.every((f) => DOCUMENT_RE.test(f)) && !others.every((x) => x.loopHeader || isQuiet(x) || isChecker(x, program))) return false
  return (
    useBy(
      others,
      { ...line, writes: line.writes.filter((f) => !files.includes(f)) },
      (w) => names.some((n) => w.includes(n)) || (program && baseName(w).length > 2 && text.includes(baseName(w))),
    ) === 'none'
  )
}

/** Words that say what another command of the line works on, and options: `echo "deploying to prod"; kubectl apply …`. They stay. */
const CONTEXT_RE = /(?<![\w-])--?[a-z][\w-]*|\b(?:main|master)\b|prod\w*/gi
const contextOf = (word: string, kept = ''): string => [...new Set(word.match(CONTEXT_RE) ?? [])].filter((w) => !kept.includes(w)).slice(0, 40).map((w) => ' ' + w).join('')

const all = (c: ShellCommand, from: number): number[] => c.argv.flatMap((_w, k) => (k >= from && isFixed(c, k) ? [k] : []))
const asData = (c: ShellCommand, indexes: number[]): Carried => ({ words: new Map(indexes.map((k) => [k, 'DATA' + contextOf(c.argv[k])])) })

// ── sed, awk, jq ────────────────────────────────────────────────────────────

/** The scripts of a sed call, and the files it changes in place. null = not certain which word is what. */
function sedCall(c: ShellCommand): { scripts: number[]; changed: string[] } | null {
  const scripts: number[] = []
  const words: number[] = []
  let inPlace = false
  for (let k = 1; k < c.argv.length; k++) {
    const w = c.argv[k]
    if (/^(?:-[nErsuz]+|--quiet|--silent|--regexp-extended|--posix)$/.test(w)) continue
    if (/^(?:-i(?:\.\w+)?|--in-place(?:=\.\w+)?)$/.test(w)) {
      inPlace = true
      if (c.argv[k + 1] === '') k++ // BSD: `sed -i '' …`
    } else if (w === '-e' || w === '--expression') scripts.push(++k)
    else if (w.startsWith('-') && w !== '-') return null
    else words.push(k)
  }
  if (scripts.length === 0) {
    const first = words.shift()
    if (first === undefined) return null
    scripts.push(first)
  }
  if (!scripts.every((k) => c.argv[k] !== undefined && isFixed(c, k) && isPlainSedScript(c.argv[k]))) return null
  return { scripts, changed: inPlace ? words.map((k) => c.argv[k]) : [] }
}

/** The word that holds the program of awk / jq; -1 = not certain. */
function programWord(c: ShellCommand, valued: Record<string, number>, plain: RegExp): number {
  for (let k = 1; k < c.argv.length; k++) {
    const w = c.argv[k]
    if (valued[w] !== undefined) k += valued[w]
    else if (!w.startsWith('-')) return isFixed(c, k) ? k : -1
    else if (!plain.test(w)) return -1
  }
  return -1
}
const awkProgram = (c: ShellCommand) => programWord(c, { '-F': 1, '-v': 1 }, /^-(?:F.+|v\w+=.*)$/)
const jqProgram = (c: ShellCommand) => programWord(c, { '--arg': 2, '--argjson': 2, '--slurpfile': 2, '--rawfile': 2, '--indent': 1 }, /^(?:-[rcsneSCMaj]+|--(?:raw-output|compact-output|slurp|null-input|exit-status|sort-keys|color-output|monochrome-output|ascii-output|join-output|tab|raw-input))$/)

// ── names that are only left out ────────────────────────────────────────────

interface Leaving {
  /** Options that name what is left out. */
  out: string[]
  /** Options whose value is the next word. */
  valued: RegExp
  /** Options without a value, or with it in the same word. */
  plain: RegExp
}
const TAR: Leaving = {
  out: ['--exclude'],
  valued: /^(?:-C|--directory|--file|-[cxtvzjJapPhkSZO]*f)$/,
  plain: /^(?:-[cxtvzjJapPhkSZO]+|--(?:create|extract|list|verbose|gzip|xz|bzip2|zstd|exclude-vcs|exclude-caches|auto-compress)|--(?:directory|file|transform|strip-components|owner|group|mtime|sort)=.*)$/,
}
const GREP: Leaving = {
  out: ['--exclude', '--exclude-dir'],
  valued: /^(?:-[ABCme]|--(?:regexp|max-count|context|after-context|before-context))$/,
  plain: /^(?:-[rRnilLcoEFPwxHhqsvIaz]+|-[ABCm]\d+|--(?:recursive|line-number|ignore-case|files-with-matches|files-without-match|count|only-matching|extended-regexp|fixed-strings|perl-regexp|word-regexp|with-filename|no-filename|quiet|no-messages|invert-match|color)|--(?:color|regexp|max-count|context|after-context|before-context)=.*)$/,
}
const LEAVING: Record<string, Leaving> = {
  tar: TAR,
  bsdtar: TAR,
  grep: GREP,
  egrep: GREP,
  fgrep: GREP,
  rsync: {
    out: ['--exclude'],
    valued: /^(?:-e|--rsh)$/,
    plain: /^(?:-[avzhPnruLlptgoDHAXxWcqRSi]+|--(?:archive|compress|delete|delete-after|delete-before|delete-during|dry-run|human-readable|partial|progress|recursive|stats|update|verbose|quiet|checksum|links|times|perms)|--(?:info|bwlimit|timeout|chmod|rsh)=.*)$/,
  },
  du: { out: ['--exclude'], valued: /^(?:-d|--max-depth)$/, plain: /^(?:-[hsackmbx]+|-d\d+|--(?:human-readable|summarize|all|total|apparent-size|max-depth=\d+))$/ },
  diff: {
    out: ['--exclude', '-x'],
    valued: /^(?:-U|-C|--label|-L)$/,
    plain: /^(?:-[rqNubwBiasydt]+|-U\d+|--(?:brief|recursive|unified|new-file|side-by-side|ignore-all-space|ignore-blank-lines|no-dereference|text|color|unified=\d+|color=\w+))$/,
  },
}
/** `*.ts`: takes in no file that has only an ending. */
const BY_ENDING_RE = /^\*\.(?!env)\w+$/

/** Read from left to right: `--exclude --exclude .env` leaves out a file called `--exclude`. An option that is not known ends it all. */
function leftOutBy(a: string[], leaving: Leaving): number[] {
  const { out, valued, plain } = leaving
  const found: number[] = []
  // `tar czf a.tgz …`
  let k = leaving === TAR && /^[cxtvzjJapPhkSZO]+f?$/.test(a[1] ?? '') ? (a[1].endsWith('f') ? 3 : 2) : 1
  for (; k < a.length && a[k] !== '--'; k++) {
    const w = a[k]
    if (out.includes(w)) {
      if (++k < a.length) found.push(k)
    } else if (out.some((n) => n.startsWith('--') && w.startsWith(n + '='))) found.push(k)
    else if (!w.startsWith('-') || w === '-' || plain.test(w)) continue
    else if (valued.test(w)) k++
    // For grep the last of `--exclude` and `--include` that fits a file decides.
    else if (!(leaving === GREP && w.startsWith('--include=') && BY_ENDING_RE.test(w.slice('--include='.length)))) return []
  }
  return found
}

const FIND_NAME_RE = /^-(?:i?path|i?name|wholename)$/
const FIND_TEST_RE = /^-(?:type|size|mtime|mmin|newer|maxdepth|mindepth)$/
const OR_RE = /^-or?$/

/** `find . -not -path '*\/.env'`, `find . -name .env -prune -o …`, `find . \( -name a -o -name .env \) -prune -o …`. */
function leftOutByFind(argv: string[]): number[] {
  const a = argv.map((w) => w.replace(/^\\(?=[()!]$)/, ''))
  let k = 1
  while (k < a.length && !/^[-!(,]/.test(a[k])) k++
  while (/^-(?:max|min)depth$/.test(a[k] ?? '')) k += 2
  const from = k
  if (a.includes(',', from)) return []
  // The names come first: what follows `-prune -o` never sees a file that has one of them.
  const names: number[] = []
  const group = a[k] === '('
  if (group) k++
  while (FIND_NAME_RE.test(a[k] ?? '') && k + 1 < a.length) {
    names.push(k + 1)
    k += 2
    if (!group || !OR_RE.test(a[k] ?? '')) break
    k++
  }
  if (group && a[k] === ')') k++
  else if (group) return []
  if (names.length > 0 && a[k] === '-prune' && OR_RE.test(a[k + 1] ?? '') && !a.includes('-depth') && !a.includes('-delete')) return names
  // `! -name x`, one after the other, before anything is done with a file.
  if (a.slice(from).some((w) => OR_RE.test(w) || w === '(' || w === ')')) return []
  const found: number[] = []
  for (k = from; k < a.length; k += 2) {
    const not = a[k] === '!' || a[k] === '-not'
    if (not) k++
    if (not && FIND_NAME_RE.test(a[k] ?? '')) found.push(k + 1)
    else if (!FIND_NAME_RE.test(a[k] ?? '') && !FIND_TEST_RE.test(a[k] ?? '')) break
  }
  return found.filter((n) => n < a.length)
}

/** `zip -r out.zip . -x '.env' '*.log'`: up to the next option or a lone `@`. */
function leftOutByZip(a: string[]): number[] {
  const found: number[] = []
  let leaving = false
  for (let k = 1; k < a.length; k++) {
    if (a[k] === '-x' || a[k] === '--exclude') leaving = true
    else if (a[k] === '@') leaving = false
    else if (a[k].startsWith('-')) {
      if (!/^-[rqyjv0-9]+$/.test(a[k])) return []
      leaving = false
    } else if (leaving) found.push(k)
  }
  return found
}

/** `rg x -g '!.env'`: a later `-g` that takes names in wins over it. */
function leftOutByRg(a: string[]): number[] {
  const globs = a.flatMap((w, k) => {
    if (/^(?:-g|--glob|--iglob)$/.test(a[k - 1] ?? '')) return [{ k, glob: w, option: k - 1 }]
    return /^--i?glob=/.test(w) ? [{ k, glob: w.slice(w.indexOf('=') + 1), option: k }] : []
  })
  if (a.some((w) => /^-[a-zA-Z]*g./.test(w) || /^-[a-zA-Z]+g$/.test(w)) || !globs.every((g) => g.glob.startsWith('!') || BY_ENDING_RE.test(g.glob))) return []
  // An option before it may take it as its value: `-e -g '!.env'`.
  if (!globs.every(({ option }) => !a[option - 1].startsWith('-') || /^(?:-[nilcowFSHNuU.]+|--(?:hidden|no-ignore|files|files-with-matches|line-number|ignore-case|count)|--i?glob=.*)$/.test(a[option - 1]))) return []
  return globs.filter((g) => g.glob.startsWith('!')).map((g) => g.k)
}

/** Names a command is told to leave alone. */
function leftOut(c: ShellCommand): number[] {
  if (LEAVING[c.name]) return leftOutBy(c.argv, LEAVING[c.name])
  if (c.name === 'find') return leftOutByFind(c.argv)
  if (c.name === 'zip') return leftOutByZip(c.argv)
  return c.name === 'rg' ? leftOutByRg(c.argv) : []
}

// ── programs on the command line ────────────────────────────────────────────

const PLAIN_OPTION_RE = { python: /^-[IuBsSE]*c?$/, node: /^(?:-e|-p|-pe|--eval|--print|--no-warnings|--input-type=(?:module|commonjs))$/ }

/** `python3 -c '…'`, `node -e '…'`: the program without the texts it only carries. null = it may do more with them. */
function programWithoutText(o: OwnCommand, own: OwnText, line: Line, command: string): Carried | null {
  const c = o.command
  const language = isPython(c.name) ? 'python' : 'node'
  const programs = inlinePrograms(language, c.argv.slice(1))
  if (programs.length !== 1 || programs[0].from !== 0) return null
  const at = programs[0].at + 1
  if (!isFixed(c, at) || !c.argv.slice(1, at).every((w) => PLAIN_OPTION_RE[language].test(w))) return null
  const code = c.argv[at]
  const text = programText(language, code)
  if (text === null || !loadsOnlyBuiltIns(language, code) || inlineCodeRisks({ interpreter: language, code }).length > 0) return null
  if (programStrings(language, code).some((t) => /^\s*#!/.test(t))) return null
  const printed = printedTo(o, own)
  const written = filesWritten(language, code)
  if (!printed || !written || !staysText([...printed, ...written], code, o, own, line, command)) return null
  return { words: new Map([[at, text + contextOf(code, text)]]) }
}

// ── what a command carries ──────────────────────────────────────────────────

/** `velar explain "…"`, `npx @usevelar/cli explain "…"`: Velar judges the text and prints why. */
function explainedWords(c: ShellCommand): number[] {
  let k = 1
  if (c.name !== 'velar') {
    if (c.name === 'pnpm' && !/^(?:exec|dlx)$/.test(c.argv[k++] ?? '')) return []
    while (/^(?:-y|--yes)$/.test(c.argv[k] ?? '')) k++
    if (!/^(?:velar|@usevelar\/cli(?:@[\w.-]+)?)$/.test(c.argv[k++] ?? '')) return []
  }
  return c.argv[k] === 'explain' ? all(c, k + 1) : []
}

const GIT_SEARCH_RE = /^(?:--grep|-S|-G|--author|--committer)$/
const GIT_LOG_PLAIN_RE =
  /^(?:-\d+|-n\d+|-[pistuEFP]|--(?:oneline|stat|shortstat|numstat|all|branches|tags|remotes|merges|no-merges|first-parent|name-only|name-status|graph|reverse|patch|no-patch|decorate|no-decorate|regexp-ignore-case|extended-regexp|fixed-strings|perl-regexp|pickaxe-regex|pickaxe-all|all-match|abbrev-commit|follow|left-right|cherry-pick|count)|--(?:format|pretty|since|until|after|before|date|max-count|skip|decorate|diff-filter|author|committer|abbrev)=.*)$/
const GIT_LOG_VALUED_RE = /^(?:-n|--(?:since|until|after|before|date|max-count|skip|format))$/

/** What `git log` searches for. Read from left to right: in `-S -S HEAD:x` the second one is the text, and `HEAD:x` is shown. */
function gitSearchWords(c: ShellCommand): number[] {
  const g = gitInvocation(c)
  if (!g || g.configs.length > 0 || !['log', 'show', 'shortlog', 'rev-list', 'whatchanged'].includes(g.sub)) return []
  const found: number[] = []
  for (let k = c.argv.length - g.rest.length; k < c.argv.length && c.argv[k] !== '--'; k++) {
    const w = c.argv[k]
    if (GIT_SEARCH_RE.test(w)) found.push(++k)
    else if (/^(?:--grep=|-[SG].)/.test(w)) found.push(k)
    else if (GIT_LOG_VALUED_RE.test(w)) k++
    else if (w.startsWith('-') && !GIT_LOG_PLAIN_RE.test(w)) return []
  }
  return found.filter((k) => k < c.argv.length && isFixed(c, k))
}

function carriedBy(o: OwnCommand, own: OwnText, line: Line, command: string): Carried | null {
  const c = o.command
  if (!byName(c)) return null
  /** These words, if what the command prints (and changes) stays a text. */
  const printed = (indexes: number[], changed: string[] = []): Carried | null => {
    const files = indexes.length > 0 ? printedTo(o, own) : null
    return files && staysText([...files, ...changed], indexes.map((k) => c.argv[k]).join(' '), o, own, line, command) ? asData(c, indexes) : null
  }
  if (isPython(c.name)) return programWithoutText(o, own, line, command)
  switch (c.name) {
    case 'echo':
      return printed(all(c, 1))
    case 'printf':
      // `printf -v X …` sets a variable.
      return c.argv[1]?.startsWith('-') && c.argv[1] !== '--' ? null : printed(all(c, 1))
    case 'node':
    case 'nodejs':
      return programWithoutText(o, own, line, command)
    case 'sed':
    case 'gsed': {
      const call = sedCall(c)
      return call && printed(call.scripts, call.changed)
    }
    case 'awk':
    case 'gawk':
    case 'mawk': {
      const k = awkProgram(c)
      return k > 0 && isPlainAwkProgram(c.argv[k]) ? printed([k]) : null
    }
    case 'jq': {
      const k = jqProgram(c)
      return k > 0 ? printed([k]) : null
    }
    case 'test':
    case '[':
    case '[[':
      // Only `-f .env`: after `[ "$f" = .env ]` that name is what `$f` holds. `[[ 'a[$(x)]' -eq 0 ]]` does run x.
      return asData(c, all(c, 1).filter((k) => /^-[a-zA-Z]$/.test(c.argv[k - 1]) && !/^(?:[!=]?=|=~|[<>]|-\w\w)$/.test(c.argv[k + 1] ?? '') && !/[$`]/.test(c.argv[k])))
    case 'git':
      return asData(c, gitSearchWords(c))
    case 'velar':
    case 'npx':
    case 'bunx':
    case 'pnpm':
      return printed(explainedWords(c))
    default:
      return asData(c, leftOut(c).filter((k) => isFixed(c, k)))
  }
}

// ── taking the words out ────────────────────────────────────────────────────

/** Where a word stands in the text, in whatever quotes: [start, end]. */
export function rawSpan(text: string, word: string, from = 0): [number, number] | null {
  for (let at = from; at < text.length; at++) {
    if (at > 0 && !/[\s;&|()=]/.test(text[at - 1])) continue
    let quote = ''
    let k = 0
    let i = at
    for (; i < text.length; i++) {
      let ch = text[i]
      if (quote === "'") {
        if (ch === "'") {
          quote = ''
          continue
        }
      } else if (ch === '\\' && (quote === '' || /["\\$`\n]/.test(text[i + 1] ?? ''))) {
        ch = text[++i]
        if (ch === '\n') continue
      } else if (quote === '"' ? ch === '"' : ch === '"' || ch === "'") {
        quote = quote ? '' : ch
        continue
      } else if (quote === '' && /[\s;&|()<>]/.test(ch)) break
      if (ch !== word[k]) {
        k = -1
        break
      }
      k++
    }
    if (k === word.length && quote === '' && i > at) return [at, i]
  }
  return null
}

function cut(parts: string[], c: ShellCommand, carried: Carried, start: { part: number; at: number }): void {
  // From the command itself on: the same word may stand before it.
  let { part, at } = start
  for (let p = part; p < parts.length; p++) {
    const span = rawSpan(parts[p], c.argv[0], p === part ? at : 0)
    if (span) {
      ;[part, at] = [p, span[1]]
      break
    }
  }
  for (const [k, by] of [...carried.words].sort((x, y) => x[0] - y[0])) {
    const word = c.argv[k]
    if (word.length < 2) continue
    const value = word.startsWith('-') ? word.slice(word.indexOf('=') + 1) : word
    const span = rawSpan(parts[part], word, at) ?? (value !== word && value.length > 1 ? rawSpan(parts[part], value, at) : null)
    if (!span) continue
    parts[part] = parts[part].slice(0, span[0]) + by + parts[part].slice(span[1])
    at = span[0] + by.length
  }
  start.part = part
  start.at = at
}

/** Another command gets hold of a word that was only printed: `echo a.txt; cat $_`. */
const LOOKS_BACK_RE = /\$\{?[!#]?(?:_(?!\w)|BASH_(?:REMATCH|COMMAND|ARGV|EXECUTION_STRING))|\bBASH_XTRACEFD\b|\balias\b/
/** After these a name may stand for another program, or a line comes back. */
const RENAMES = new Set(['alias', 'enable', 'hash', 'history', 'fc'])

/**
 * A line without the texts it only carries: as written, and as the shell
 * will see it. null = there is nothing to leave out.
 */
export function withoutCarriedText(op: NormalizedOperation): { text: string; normalized: string } | null {
  const command = op.command as string
  const a = op.shellDialect === 'powershell' ? null : shellAnalysisOf(op)
  const own = a?.own
  if (!a || !own || own.redirected || own.commands.length > MAX_COMMANDS || LOOKS_BACK_RE.test(command) || a.commands.some((c) => RENAMES.has(c.name)) || setsProgramVariable(command)) return null
  const pieces = piecesWithoutData(op)
  if (!pieces) return null
  const line = lineOf(op, a)
  const parts = [...own.parts]
  const start = { part: 0, at: 0 }
  let count = 0
  for (const o of own.commands) {
    const carried = carriedBy(o, own, line, command)
    if (!carried || carried.words.size === 0) continue
    if ((count += carried.words.size) > MAX_CARRIED) return null
    cut(pieces.parts, o.command, carried, start)
    const shown = [...o.shown]
    for (const [k, by] of carried.words) if (shown[o.at[k]] === o.command.argv[k]) shown[o.at[k]] = by
    parts[o.part] = shown.join(' ')
  }
  if (count === 0) return null
  return {
    text: pieces.parts.map((p, k) => p + (pieces.bodies[k] ?? '')).join(''),
    normalized: [parts.filter(Boolean).join(' ').trim(), ...own.nested].filter(Boolean).join(' ; '),
  }
}
