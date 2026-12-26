import { baseName, isLooking, isQuiet } from './data-text'
import { inlineCodeRisks } from './inline-code'
import { dataWords } from './listing'
import { analyzeShellCommandWith, inlinePrograms, isOutputOrigin, type LineStep, type ShellAnalysis, type ShellCommand } from './shell-analysis'

/**
 * A script that is written and run on one line, and that downloads what it
 * runs (2026-12-26).
 *
 * `curl … | sh` is stopped, because what runs is not on the line. So is
 * `echo "curl … | sh" > x.sh && sh x.sh`: the same command, with a file in
 * between. The text is followed from the command that prints it into files,
 * through `cat`, `tee`, `cp` and `mv` into others, and read as a script
 * when one of them is run. Written into a file that nothing on the line
 * runs, it is a text like any other.
 *
 * Files are told apart by name only. `docs/x.sh` and `./x.sh` are the same
 * here: that can stop too much, never too little.
 */

// ── the text ────────────────────────────────────────────────────────────────

const DOWNLOADERS = new Set(['curl', 'wget', 'fetch', 'aria2c', 'http', 'https', 'xh', 'invoke-webrequest', 'invoke-restmethod', 'iwr', 'irm'])
/** Without one of these words no text is read. */
const MAY_DOWNLOAD_RE = /\b(?:curl|wget|fetch|aria2c|https?|xh|iwr|irm|invoke-(?:webrequest|restmethod)|downloadstring)\b/i
const FETCH_SRC = String.raw`\b(?:curl|wget|iwr|irm|invoke-(?:webrequest|restmethod)|downloadstring)\b`
const FETCH_RE = new RegExp(FETCH_SRC, 'i')
const INTO_SHELL_RE = /\|\s*(?:sudo\s+(?:-\S+\s+)*)?(?:\/[\w./-]*\/)?(?:(?:ba|z|da|k|a)?sh|python[\d.]*|node|perl|ruby|iex|invoke-expression)(?![\w-])/i
const FROM_FETCH_RE = new RegExp(String.raw`(?:\$\(|<\(|` + '`' + String.raw`|\()\s*` + FETCH_SRC, 'i')
const RUNS_WORD_RE = /(?:^|[^\w-])(?:(?:ba|z|da|k|a)?sh|eval|source|iex|invoke-expression)(?![\w-])/i

/** In a text that is no shell script: a line like `curl … | sh`, `sh -c "$(curl …)"`, `iwr … | iex`. */
function linePipesDownload(text: string): boolean {
  return text.replace(/\\\r?\n/g, ' ').split('\n').some((l) => {
    const at = l.search(FETCH_RE)
    if (at < 0) return false
    if (INTO_SHELL_RE.test(l.slice(at))) return true
    const from = l.search(FROM_FETCH_RE)
    return from >= 0 && RUNS_WORD_RE.test(l.slice(0, from))
  })
}

/** The same in a shell script, read as the shell reads it. */
function scriptRunsDownload(text: string): boolean {
  const a = analyzeShellCommandWith(text, {})
  const kinds = new Set(a.dynamic.map((d) => d.kind))
  // `iwr … | iex`, or a text the shell analysis cannot read.
  if (kinds.has('unparseable') || /\b(?:iex|invoke-expression)\b/i.test(text)) return linePipesDownload(text)
  if (!a.commands.some((c) => DOWNLOADERS.has(c.name))) return false
  if (kinds.has('pipe-to-interpreter')) return true
  const plain = new Set(a.own?.commands.map((o) => o.command))
  if (!a.commands.some((c) => DOWNLOADERS.has(c.name) && !plain.has(c))) return false
  // `eval "$(curl …)"`, `bash <(curl …)`, `X=$(curl …); sh -c "$X"`, `$(curl …)`
  return kinds.has('eval') || kinds.has('interpreter-string-dynamic') || a.commands.some((c) => isOutputOrigin(c.origins?.[0]))
}

// ── where it goes ───────────────────────────────────────────────────────────

const ESCAPES: Record<string, string> = { '\\n': '\n', '\\r': '\n', '\\t': '\t', '\\\\': '\\' }
const unescape = (s: string) => s.replace(/\\(?:n|r|t|\\|0?40|x20|x7c|0?174)/g, (m) => ESCAPES[m] ?? (/20|40/.test(m) ? ' ' : '|'))

/** What `echo` / `printf` print. */
function printedText(c: ShellCommand): string {
  if (c.name === 'echo') {
    let k = 1
    while (/^-[neE]+$/.test(c.argv[k] ?? '')) k++
    const options = c.argv.slice(1, k).join('')
    const text = c.argv.slice(k).join(' ') + (options.includes('n') ? '' : '\n')
    return options.includes('e') ? unescape(text) : text
  }
  const [format = '', ...rest] = c.argv.slice(c.argv[1] === '--' ? 2 : 1)
  let out = ''
  do {
    const before = rest.length
    out += unescape(format).replace(/%(?:%|-?\d*(?:\.\d+)?([sbdq]))/g, (m, kind: string | undefined) => (m === '%%' ? '%' : kind === 'b' ? unescape(rest.shift() ?? '') : (rest.shift() ?? '')))
    if (rest.length === before) break
  } while (rest.length > 0)
  return out
}

interface Text {
  text: string
  /** The code of a program that writes the script: only its lines are looked at. */
  program: boolean
}

const INTERPRETER_RE = /^(?:python[\d.]*|node|nodejs|perl|ruby)$/
const familyOf = (name: string) => (name.startsWith('python') ? 'python' : name === 'nodejs' ? 'node' : name)
const nameOf = (word: string) => baseName(word).toLowerCase()
const files = (words: string[]) => words.filter((w) => !/^\/dev\/(?:null|stdout|stderr|tty)$/.test(w)).map(nameOf).filter((n) => n !== '')
const positional = (c: ShellCommand) => c.argv.slice(1).filter((w) => !w.startsWith('-'))
const ddTarget = (c: ShellCommand) => c.argv.filter((w) => w.startsWith('of=')).map((w) => w.slice(3))

const COPIERS = new Set(['cp', 'mv', 'ln', 'install', 'rsync', 'scp', 'ditto'])
/** The names a copy gets. */
function copiedTo(c: ShellCommand): string[] {
  if (c.name === 'dd') return files(ddTarget(c))
  if (!COPIERS.has(c.name) && !(c.name === 'git' && c.argv.includes('mv'))) return []
  return files(positional(c).slice(-1))
}

/** `x.sh`, `./x.sh`, `*.sh`, `$F`: the word can name this file. */
function canName(word: string, name: string): boolean {
  const w = nameOf(word)
  if (w === name) return true
  if (/\$|__velar_subst/.test(w)) return !name.includes('$') && !name.includes('__velar_subst')
  if (!/[*?[]/.test(w) || w.length > 100 || (w.match(/\*/g)?.length ?? 0) > 5) return false
  return w.includes('[') || new RegExp('^' + w.replace(/[.+^{}()|\\]/g, '\\$&').replace(/\*+/g, '.*').replace(/\?/g, '.') + '$').test(name)
}

// ── what runs it ────────────────────────────────────────────────────────────

const SHELL_RE = /^(?:(?:ba|z|da|k|mk|a|fi|t?c)?sh|busybox|source|\.)$/
const PROGRAM_RUNNER_RE = /^(?:python[\d.]*|node|nodejs|deno|bun|tsx|ts-node|perl|ruby|php|lua|osascript|pwsh|powershell)$/
/** Run the lines of a file they are given, now or later. */
const LINE_RUNNERS = new Set(['make', 'gmake', 'just', 'crontab', 'at', 'batch', 'run-parts', 'expect'])
/** Run the program they are given, and are not unwrapped by the shell analysis. */
const STARTERS = new Set(['strace', 'ltrace', 'watch', 'flock', 'su', 'runuser', 'systemd-run', 'screen', 'tmux', 'script', 'parallel', 'entr', 'unbuffer', 'xvfb-run', 'hyperfine', 'valgrind', 'perf', 'gdb', 'start', 'open', 'chroot', 'unshare', 'nsenter', 'firejail', 'bwrap', 'proxychains', 'proxychains4'])
const DOCUMENT_RE = /\.(?:md|mdx|markdown|txt|rst|adoc|html?|json|ya?ml|toml|csv|log|pdf)$/
/** Files that a tool runs without naming them. */
const RUN_BY: ReadonlyArray<readonly [RegExp, RegExp]> = [
  [/^(?:gnu)?makefile$/, /^g?make$/],
  [/^\.?justfile$/, /^just$/],
  [/^package\.json$/, /^(?:npm|pnpm|yarn|bun)$/],
]

type Run = 'shell' | 'program' | null

/** How this command runs the file; null = it does not. */
function runs(c: ShellCommand, name: string): Run {
  const a = c.argv
  const fromStdin = c.stdinFile !== undefined && canName(c.stdinFile, name)
  if (nameOf(a[0]) === name && (/[\\/]/.test(a[0]) || name.includes('.'))) return 'shell'
  if (SHELL_RE.test(c.name)) {
    // `bash -n x.sh` only reads it. In `bash x.sh -n` the option is given to the script.
    const at = a.findIndex((w, k) => k > 0 && !/^[-+]/.test(w) && !/^(?:[-+][A-Za-z]*[oO]|--rcfile|--init-file)$/.test(a[k - 1]) && !(c.name === 'busybox' && SHELL_RE.test(w)))
    if (a.slice(1, at < 0 ? undefined : at).some((w) => /^-[a-z]*n[a-z]*$/.test(w)) && c.name !== 'source' && c.name !== '.') return null
    // The words after the script are given to it: `bash lint.sh docs/x.md`.
    return fromStdin || (at < 0 ? !!c.argsFromStdin : canName(a[at], name)) ? 'shell' : null
  }
  if (PROGRAM_RUNNER_RE.test(c.name)) {
    if (fromStdin) return 'program'
    // The program, or what stands after an option (`-r ./x.js`). The words after it are given to the program.
    for (let k = 1; k < a.length; k++) {
      if (a[k].startsWith('-')) continue
      if (canName(a[k], name)) return 'program'
      if (!a[k - 1].startsWith('-') && !/^(?:run|exec)$/.test(a[k])) return null
    }
    return null
  }
  if (LINE_RUNNERS.has(c.name) && positional(c).some((w) => canName(w, name))) return 'shell'
  // `open notes.md` shows it, and `watch cat x.sh` gives it to `cat`.
  if (STARTERS.has(c.name) && !DOCUMENT_RE.test(name)) {
    const k = a.findIndex((w, n) => n > 0 && !w.startsWith('-') && canName(w, name))
    const reads = (w: string, n: number) => n > 0 && n < k && !w.startsWith('-') && isLooking({ ...c, name: nameOf(w), argv: a.slice(n), origins: undefined })
    if (k > 0 && !a.some(reads)) return 'shell'
  }
  if (c.name === 'find' && a.some((w, k) => w === '{}' && /^-(?:exec|execdir|ok|okdir)$/.test(a[k - 1]))) return 'shell'
  if (RUN_BY.some(([file, tool]) => file.test(name) && tool.test(c.name))) return 'shell'
  if ((isLooking(c) && c.name !== 'find') || isQuiet(c)) return null
  // `docker run … sh /w/x.sh`, `npx tsx x.ts`, `find . -exec sh {} +`, `tmux new -d 'bash x.sh'`
  const data = dataWords(c)
  const k = a.findIndex((w, n) => n > 0 && w !== '.' && !data.includes(n) && (SHELL_RE.test(nameOf(w)) || PROGRAM_RUNNER_RE.test(nameOf(w))))
  // `ssh host bash < x.sh`
  if (k > 0 && (fromStdin || a.slice(k + 1).some((w) => w === '{}' || (!w.startsWith('-') && canName(w, name))))) return SHELL_RE.test(nameOf(a[k])) ? 'shell' : 'program'
  const isScript = (w: string) => /\s/.test(w) && w.toLowerCase().includes(name) && /(?:^|[\s;&|/])(?:(?:ba|z|da|k)?sh|source|\.)\s|(?:^|[\s;&|])\.?\//.test(w)
  return a.some((w, n) => n > 0 && !data.includes(n) && isScript(w)) ? 'shell' : null
}

/** A program that only holds such a line, as a text to look for or to show, runs nothing. */
const startsProcess = (code: string, interpreter: string) => !['python', 'node', 'perl', 'ruby'].includes(interpreter) || inlineCodeRisks({ interpreter, code }).some((r) => r === 'spawns-process' || r === 'dynamic-code')

const MAX_STEPS = 400
const MAX_TEXTS = 100
const CACHE = new WeakMap<ShellAnalysis, boolean>()

/** A file written on this line downloads and runs something, and this line runs the file, also under another name. */
export function runsWrittenDownload(a: ShellAnalysis): boolean {
  if (!a.steps || a.steps.length < 2) return false
  const known = CACHE.get(a)
  if (known !== undefined) return known
  const result = follow(a.steps, a.groupWrites ?? [])
  CACHE.set(a, result)
  return result
}

function follow(steps: LineStep[], groupWrites: string[]): boolean {
  const stepOf = new Map(steps.map((s) => [s.command, s]))
  const writes = ({ command: c, targets }: LineStep) => files([...targets, ...(c.name === 'tee' || c.name === 'sponge' ? positional(c) : []), ...(c.name === 'dd' ? ddTarget(c) : [])])
  // What reads a group (`{ …; } | tee x.sh`): any of them may write what the line prints.
  const around = [...files(groupWrites), ...steps.filter((s) => s.command.pipelineIndex > 0 && s.stages[0] === s.command).flatMap(writes)]
  /** The files that what a command prints ends up in. */
  const goesTo = (s: LineStep): string[] => {
    const later = s.stages.slice(s.stages.indexOf(s.command)).flatMap((c) => (stepOf.has(c) ? writes(stepOf.get(c)!) : []))
    return later.length > 0 ? later : around
  }

  const texts: Text[] = []
  /** Every text that goes into a file, for a line too long to follow. */
  let all = ''
  /** File → the texts in it. */
  const held = new Map<string, Set<number>>()
  const put = (names: string[], which: Iterable<number>) => {
    const ids = [...which]
    for (const n of names) {
      const set = held.get(n) ?? new Set<number>()
      for (const t of ids) set.add(t)
      held.set(n, set)
    }
  }
  const add = (text: string, names: string[], program = false) => {
    if (names.length === 0) return
    all += text
    if (texts.length >= MAX_TEXTS) return
    texts.push({ text, program })
    put(names, [texts.length - 1])
  }
  /** The names a program on the line may write to: those that stand on the line too, or a few more when a word there leaves the name open. */
  const onLine = new Set(steps.flatMap(({ command: c }) => [...c.argv, c.stdinFile ?? ''].map(nameOf)))
  const open = [...onLine].some((w) => /[*?[$]|__velar_subst/.test(w))
  const namesIn = (code: string) => {
    const words = [...new Set((code.match(/[\w.-]+/g) ?? []).map((w) => w.toLowerCase()))]
    return [...words.filter((w) => onLine.has(w)), ...(open ? words.filter((w) => /\.\w+$/.test(w)).slice(0, 50) : [])]
  }
  for (const s of steps) {
    const c = s.command
    if (c.name === 'echo' || c.name === 'printf') add(printedText(c), goesTo(s))
    else if (INTERPRETER_RE.test(c.name)) {
      const programs = inlinePrograms(familyOf(c.name), c.argv.slice(1)).map(({ at, from }) => c.argv[at + 1].slice(from))
      const code = [s.input ?? '', ...programs].join('\n')
      if (MAY_DOWNLOAD_RE.test(code)) add(code, [...namesIn(code), ...goesTo(s)], true)
    } else if (s.input !== undefined && !SHELL_RE.test(c.name)) add(s.input, goesTo(s))
  }
  if (!MAY_DOWNLOAD_RE.test(all)) return false
  // Too much to follow: such a text goes into some file, and some script is run.
  if (steps.length > MAX_STEPS || texts.length >= MAX_TEXTS) return linePipesDownload(all) && steps.some(({ command: c }) => SHELL_RE.test(c.name) || LINE_RUNNERS.has(c.name) || STARTERS.has(c.name) || PROGRAM_RUNNER_RE.test(c.name) || /[\\/]/.test(c.argv[0]))

  // Copies. Twice, for a copy made by a function or a loop that stands before the text.
  for (let round = 0; round < 2; round++) {
    for (const s of steps) {
      const c = s.command
      const read = [...positional(c).map((w) => w.replace(/^if=/, '')), ...(c.stdinFile !== undefined ? [c.stdinFile] : [])]
      const to = read.length > 0 ? [...goesTo(s), ...copiedTo(c)] : []
      if (to.length === 0) continue
      for (const [name, which] of [...held]) if (read.some((w) => canName(w, name))) put(to, which)
    }
  }

  /** Many files may hold the same text: it is read once. */
  const read = new Map<string, boolean>()
  const once = (key: string, find: () => boolean): boolean => {
    const seen = read.get(key) ?? find()
    read.set(key, seen)
    return seen
  }
  for (const [name, which] of held) {
    const ids = [...which].sort((x, y) => x - y)
    const inFile = ids.map((n) => texts[n])
    const script = inFile.filter((t) => !t.program).map((t) => t.text).join('')
    const programs = inFile.filter((t) => t.program).map((t) => t.text)
    if (![script, ...programs].some((t) => MAY_DOWNLOAD_RE.test(t))) continue
    const language = /^#!.*\b(python|node|perl|ruby)/.exec(script)?.[1] ?? (/\.py$/.test(name) ? 'python' : /\.[cm]?[jt]sx?$/.test(name) ? 'node' : undefined)
    for (const { command } of steps) {
      const how = runs(command, name)
      if (!how) continue
      if (once(`programs ${ids}`, () => programs.some(linePipesDownload))) return true
      const asProgram = how === 'program' || (language !== undefined && !SHELL_RE.test(command.name))
      const interpreter = language ?? familyOf(command.name)
      if (asProgram) {
        if (once(`${interpreter} ${ids}`, () => linePipesDownload(script) && startsProcess(script, interpreter))) return true
      } else if (once(`shell ${ids}`, () => scriptRunsDownload(script)) || (!SHELL_RE.test(command.name) && once(`lines ${ids}`, () => linePipesDownload(script)))) return true
    }
  }
  return false
}
