import { dataWords } from './listing'
import type { NormalizedOperation } from '@usevelar/shared'
import { PROGRAM_VARIABLE_RE, type ReadHeredoc, type ShellCommand } from './shell-analysis'
import { gitInvocation } from './coverage-rules'
import { pointsOutsideProject } from './dynamic-target'
import { inlineCodeRisks } from './inline-code'
import { programStrings, programText } from './program-text'
import { shellAnalysisOf, VIEW_OF } from './shell-rules'

/**
 * Text on a command line that is written or sent as it is, and never run
 * (2026-12-25): a search term, a commit message, a heredoc that `cat` puts
 * into a file, the strings of a Python program that edits a file.
 *
 * Several rules look for words in the whole command. A commit message that
 * mentions `git push --force`, or a test file holding `terraform apply` as an
 * example, was stopped as if it ran them. Writing the same file with the
 * Write tool never was. So these texts are left out of that search — only
 * when it is certain that nothing on the line runs them.
 */

const isFixed = (c: ShellCommand, k: number) => (c.origins?.[k] ?? 'fixed') === 'fixed'
const baseName = (p: string) => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? p
const hasFlag = (c: ShellCommand, re: RegExp) => c.argv.some((w, k) => k > 0 && re.test(w))

/** Prints or shows something and changes nothing, whatever it is given. */
const LOOKING = new Set([
  'ls', 'dir', 'cat', 'head', 'tail', 'wc', 'du', 'df', 'stat', 'file', 'test', '[', '[[', 'grep', 'egrep', 'fgrep', 'jq', 'diff', 'cmp', 'comm', 'sha256sum', 'sha1sum', 'md5sum', 'cksum', 'realpath', 'readlink', 'basename', 'dirname',
  'echo', 'printf', 'cut', 'tr', 'nl', 'tac', 'od', 'true', 'false', ':', 'pwd', 'sleep', 'which', 'type',
])
/** Of those, the ones that show names, sizes and dates, and nothing a file holds. */
const NAMES_ONLY = new Set(['ls', 'dir', 'stat', 'test', '[', '[[', 'wc', 'du', 'find', 'realpath', 'readlink', 'basename', 'dirname'])

function isLooking(c: ShellCommand): boolean {
  if (LOOKING.has(c.name)) return true
  switch (c.name) {
    case 'sort':
      // GNU tools and git accept shortened options: `--outp=FILE`.
      return !hasFlag(c, /^(?:-[a-zA-Z]*[oT]|--(?:o|c|f|t))/)
    case 'uniq':
      return c.argv.slice(1).filter((w) => w === '-' || !w.startsWith('-')).length < 2
    case 'rg':
      return !hasFlag(c, /^--(?:pre|hostname-bin)/)
    case 'find':
      return !hasFlag(c, /^-(?:exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)$/)
    case 'sed':
      // `sed -n 1,140p file`
      return c.argv[1] === '-n' && /^(?:\d+|\$)(?:,(?:\d+|\$))?p$/.test(c.argv[2] ?? '') && !c.argv.slice(3).some((w) => w.startsWith('-'))
    case 'npm':
    case 'pnpm':
      return c.argv[1] === 'view'
    case 'git': {
      const g = gitInvocation(c)
      if (!g || g.configs.length > 0 || hasFlag(c, /^(?:-O|--(?:ou|ext|exec|up|no-i))/)) return false
      if (g.sub === 'remote') return g.rest.every((w) => w === '-v' || w === '--verbose')
      return ['status', 'log', 'diff', 'show', 'rev-parse', 'ls-files', 'describe'].includes(g.sub)
    }
    default:
      return false
  }
}

/** `$d/project/src/*`: two folders or more below a folder that is not known. What `.velar` keeps secret lies directly in it. */
const FAR_BELOW_RE = /^(?:\$\w+|\$\{\w+\}|__VELAR_SUBST\w*__)(?:\/(?!\.\.?\/)[\w.-]+){2,}\/(?!\.\.?$)[\w.*-]+$/

/**
 * `ls ~/.velar/vendor`, `cat .claude/settings.json`: every command on the
 * line only looks, and nothing is written there. Files under `.velar` may be
 * listed, not shown: the login token is one of them. So nothing on the line
 * may read a file whose name comes from somewhere else either, and every
 * mention must be an argument (`cat < ~/.velar/config.json` has none).
 */
export function onlyLooksAtVelar(op: NormalizedOperation, own: RegExp): boolean {
  if (op.shellDialect === 'powershell') return false
  const a = shellAnalysisOf(VIEW_OF.get(op) ?? op)
  if (!a || a.commands.length === 0 || a.dynamic.some((d) => d.kind !== 'command-substitution') || a.inlineCode.length > 0) return false
  if (a.redirectWrites.some((t) => own.test(t) || /[$*?[]|__VELAR_SUBST/.test(t))) return false
  const mentions = (text: string) => text.match(new RegExp(own.source, 'gi'))?.length ?? 0
  if (mentions(a.normalized) !== a.commands.reduce((n, c) => n + mentions(c.argv.join(' ')), 0)) return false
  const folder = /\.velar\b/i.test(a.normalized)
  return a.commands.every((c) => {
    const touches = mentions(c.argv.join(' ')) > 0
    if (c.name === 'cd') return !touches
    if (!isLooking(c)) return false
    if (!folder || NAMES_ONLY.has(c.name)) return true
    return !c.argsFromStdin && c.argv.every((w, k) => (isFixed(c, k) || FAR_BELOW_RE.test(w)) && !/\.velar\b/i.test(w))
  })
}

/**
 * The same for files that hold no secret (the hook files of Codex and
 * Cursor): only the commands that name one must look, whatever else is on
 * the line. A mention that is no argument (a heredoc, a program) is no look.
 */
export function onlyLooksAtNamed(op: NormalizedOperation, own: RegExp): boolean {
  const a = shellAnalysisOf(VIEW_OF.get(op) ?? op)
  if (!a || a.redirectWrites.some((t) => own.test(t))) return false
  const mentions = (text: string) => text.match(new RegExp(own.source, 'gi'))?.length ?? 0
  let asArgument = 0
  for (const c of a.commands) {
    const data = dataWords(c)
    const n = c.argv.reduce((sum, w, k) => (data.includes(k) ? sum : sum + mentions(w)), 0)
    if (n > 0 && !isLooking(c)) return false
    asArgument += n
  }
  return mentions(op.command as string) <= asArgument
}

// ── heredocs ────────────────────────────────────────────────────────────────

const SHELL_NAMES = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'source', '.'])
const SCRIPT_RUNNERS = new Set(['node', 'nodejs', 'tsx', 'ts-node'])
const isPython = (name: string) => /^python[0-9.]*$/.test(name)
/** Commands that may run a file they are given. Any command that is not known is taken to run whatever was just written. */
const RUNNERS = new Set([...SHELL_NAMES, 'node', 'nodejs', 'tsx', 'ts-node', 'pnpm', 'npm', 'yarn', 'npx', 'tsc', 'vitest', 'jest', 'eslint', 'prettier', 'cp', 'mv', 'sed', 'rsync'])
/** Files that tools read and run without being named on the line. */
const RUN_BY_TOOLS_RE = /(?:^|[\\/])(?:\.git|\.husky|\.githooks|hooks|bin|\.ssh|\.config|\.vscode|\.github)(?:[\\/]|$)|(?:^|[\\/])\.[^\\/]*$|(?:^|[\\/])(?:package\.json|[Mm]akefile|[\w.-]+\.config\.\w+|conftest\.py|__init__\.py|sitecustomize\.py)$/
/** A script that a shell runs, by its name or its first line. It is judged like the commands in it, also when nothing on this line runs it. */
const isShellScript = (file: string, body: string) => !/\.\w+$/.test(baseName(file)) || /\.(?:sh|bash|zsh|ksh|fish|command|ps1|psm1|bat|cmd|service|plist|timer|mk)$/i.test(file) || /^#!(?!.*\b(?:node|python[\d.]*)\s*$)/.test(body.split('\n')[0])
const PROGRAM_FILE_RE = /^[^*?[$]+\.(?:py|[cm]?[jt]s|[jt]sx)$/i

function isQuiet(c: ShellCommand): boolean {
  if (isLooking(c) || ['cd', 'mkdir', 'touch', 'tee', 'rm', 'rmdir', 'chmod', 'set', 'exit', 'return', 'wait', 'date'].includes(c.name)) return true
  if (c.name === 'git') {
    const g = gitInvocation(c)
    return !!g && g.configs.length === 0 && ['add', 'commit', 'tag', 'push', 'fetch', 'switch', 'checkout', 'branch', 'stash', 'restore', 'worktree'].includes(g.sub)
  }
  return c.name === 'gh' && ['pr', 'issue', 'release', 'run', 'api', 'repo', 'label', 'search'].includes(c.argv[1])
}

const GIVES_NEW_NAME_RE = /\b(?:rename|renames|renameSync|copyFile\w*|copy2?|copytree|move|symlink\w*|link\w*|shutil)\b/
const SCRIPT_NAME_RE = /[\w.-]*\.(?:sh|bash|zsh|ksh)\b/g
/** The programs name this script, or an ending of it (`n + '.sh'`, `f"{n}-up.sh"`), or give files other names. */
function mayWrite(programs: string, script: string): boolean {
  if (programs.includes(script) || GIVES_NEW_NAME_RE.test(programs)) return true
  return (programs.replace(/%[a-z]/g, ' ').match(SCRIPT_NAME_RE) ?? []).some((name) => script.endsWith(name))
}

type Use = 'none' | 'program' | 'unknown'

/** What the rest of the line does, for judging one heredoc on it. */
interface Line {
  commands: ShellCommand[]
  /** Commands that read a heredoc. */
  readers: Set<ShellCommand>
  /** Names of the program files written here that do no harm. */
  programs: Set<string>
  /** The programs themselves, put together. */
  programTexts: string
  /** Files written by anything but a heredoc's own command: perhaps by a group around it. */
  writes: string[]
  cwd: string | undefined
}

/** The words that can name a file to run. `pnpm exec vitest run`, `node x.js packages/cli`: a bare word or a folder after the program is not one. */
function fileWords(c: ShellCommand): string[] {
  const every = SHELL_NAMES.has(c.name) || ['cp', 'mv', 'rsync', 'sed'].includes(c.name)
  const program = isPython(c.name) || SCRIPT_RUNNERS.has(c.name) ? c.argv.findIndex((w, k) => k > 0 && !w.startsWith('-')) : -1
  return c.argv.filter((w, k) => k > 0 && (every || k === program || !isFixed(c, k) || /[*?[$]|\.\w+$/.test(baseName(w))))
}

/**
 * How the other commands of the line may use what one of them writes.
 * 'program' = only as a Python or JavaScript file that is run; 'unknown' = in any way.
 */
function useBy(others: ShellCommand[], { readers, programs: harmless, programTexts: programs, writes }: Line, isWritten: (word: string) => boolean): Use {
  let use: Use = 'none'
  // A program on the line can write or rename the file that a shell then runs.
  if (programs && others.some((c) => SHELL_NAMES.has(c.name) && !readers.has(c) && !c.argv.slice(1).every((w, k) => isFixed(c, k + 1) && !mayWrite(programs, baseName(w))))) return 'unknown'
  for (const c of others) {
    if (isQuiet(c)) {
      // `cat x.txt > y.sh`: the same text under another name.
      if (writes.length > 0 && c.argv.some((w, k) => k > 0 && isWritten(w))) return 'unknown'
      continue
    }
    const runner = RUNNERS.has(c.name) || isPython(c.name)
    const files = fileWords(c).filter((w) => /[*?[$]|__VELAR_SUBST/.test(baseName(w)) || isWritten(w))
    // `python3 - <<EOF`: its own program is on the line and judged by itself.
    if (runner && readers.has(c) && files.length === 0) continue
    if (!runner || c.argsFromStdin || c.argv.length < 2) return 'unknown'
    // `bash -s < x.txt`, `python3 - < x.txt`: the program comes from somewhere the words do not show.
    if (SHELL_NAMES.has(c.name) || SCRIPT_RUNNERS.has(c.name) || isPython(c.name)) {
      const first = c.argv.slice(1).find((w) => w === '-' || !w.startsWith('-'))
      if (!first || first === '-' || first.startsWith('/dev/') || c.argv.includes('-s')) return 'unknown'
    }
    // `node probe.cjs cases.txt`: the program is on the line too, and it runs nothing of what it reads.
    const program = c.argv.find((w, k) => k > 0 && !w.startsWith('-')) ?? ''
    if (files.length === 0 || (!isWritten(program) && harmless.has(baseName(program)) && !SHELL_NAMES.has(c.name))) continue
    if (SHELL_NAMES.has(c.name) || !files.every((w) => PROGRAM_FILE_RE.test(baseName(w)))) return 'unknown'
    use = 'program'
  }
  return use
}

function languageOf(file: string): 'python' | 'node' | null {
  if (!PROGRAM_FILE_RE.test(baseName(file))) return null
  return /\.py$/i.test(file) ? 'python' : 'node'
}

/** `git commit -F -`, `gh pr create --body-file -`: the heredoc is the message. */
function readsMessage(c: ShellCommand): boolean {
  const messages = c.name === 'git' ? ['commit', 'tag'].includes(gitInvocation(c)?.sub ?? '') : c.name === 'gh' && ['pr', 'issue', 'release'].includes(c.argv[1])
  return messages && c.argv.some((w, k) => w === '-' && /^(?:-[a-zA-Z]*F|--file|--body-file|--notes-file)$/.test(c.argv[k - 1]))
}

/** Runs, loads, sends and deletes nothing, and names no secret. */
function isHarmlessProgram(file: string, h: ReadHeredoc): boolean {
  const interpreter = languageOf(file)
  return interpreter !== null && !h.expands && programText(interpreter, h.body) !== null && inlineCodeRisks({ interpreter, code: h.body }).length === 0
}

/** The body as the text rules should see it; null = as it is. */
function bodyWithoutData(h: ReadHeredoc, line: Line): string | null {
  const c = h.command
  if (h.piped || h.expands) return null
  if (readsMessage(c)) return 'DATA'
  const others = line.commands.filter((x) => x !== c)
  // `{ cat <<EOF … } > x.sh`, `exec > x.sh`: what is printed ends up in a file.
  const printsToFile = h.targets.length === 0 && line.writes.length > 0
  if (isPython(c.name)) {
    if (c.argv.slice(1).some((w) => w.startsWith('-') && !['-', '-I', '-u'].includes(w))) return null
    const text = programText('python', h.body)
    if (text === null || inlineCodeRisks({ interpreter: 'python', code: h.body }).length > 0) return null
    const printed = h.targets.map(baseName)
    if (h.targets.some((f) => isShellScript(f, '')) || (printsToFile && others.some((x) => SHELL_NAMES.has(x.name)))) return null
    const use = useBy(others, line, (w) => baseName(w).length > 2 && (printed.includes(baseName(w)) || h.body.includes(baseName(w))))
    if (use === 'unknown') return null
    if (programStrings('python', h.body).some((text) => /^\s*#!/.test(text) || (/^[^\s"'`;|&<>=(){}]+\.\w+$/.test(text) && isShellScript(text, '')))) return null
    if (use === 'program' && programStrings('python', h.body).some((code) => (['node', 'python'] as const).some((interpreter) => inlineCodeRisks({ interpreter, code }).length > 0))) return null
    return text
  }
  if (c.name !== 'cat' && c.name !== 'tee') return null
  const named = c.argv.slice(1).filter((w) => !w.startsWith('-'))
  if (c.argv.slice(1).some((w) => w.startsWith('-') && w !== '-' && !(c.name === 'tee' && w === '-a')) || (c.name === 'cat' && named.length > 0)) return null
  if (printsToFile) return null
  const files = [...h.targets, ...named]
  if (files.some((f) => RUN_BY_TOOLS_RE.test(f) || /[$*?]|__VELAR_SUBST/.test(f) || (f !== '/dev/null' && isShellScript(f, h.body)))) return null
  // Only in the project or a temporary folder: `/etc/cron.d/x` is run without being named again.
  if (c.dir === null || files.some((f) => f !== '/dev/null' && pointsOutsideProject(f, c.dir ?? undefined, line.cwd))) return null
  const names = files.map(baseName).filter((n) => n !== 'null')
  // A program may itself write the file that a later command runs.
  const program = files.some((f) => languageOf(f) !== null)
  const use = useBy(others, line, (w) => names.some((n) => w.includes(n)) || (program && baseName(w).length > 2 && h.body.includes(baseName(w))))
  if (use === 'none') return 'DATA'
  if (use === 'unknown') return null
  return files.every((f) => isHarmlessProgram(f, h)) ? 'DATA' : null
}

/** Takes a word out once, where it stands in quotes, between spaces or on lines of its own. `parts` is the text around the heredocs. */
function cutWord(parts: string[], word: string): void {
  for (let p = 0; p < parts.length; p++) {
    const text = parts[p]
    for (let at = text.indexOf(word), n = 0; at >= 0 && n < 50; at = text.indexOf(word, at + 1), n++) {
      const before = text[at - 1] ?? ' '
      const after = text[at + word.length] ?? ' '
      if (/['"]/.test(before) ? after !== before : !(/\s/.test(before) && /\s/.test(after))) continue
      parts[p] = text.slice(0, at) + 'DATA' + text.slice(at + word.length)
      return
    }
  }
}

/** A heredoc of this line, or what it wrote, goes to a command through `<`. */
const readsBack = (command: string) => /(?<!<)<(?![<(&])\s*[^\s<]/.test(command.replace(/<</g, '  '))

/** More than anyone writes: then nothing is left out, so a hostile line cannot make this slow. */
const MAX_HEREDOCS = 40
const MAX_WORDS = 200

/** A variable that decides which program runs is set on the line (`PATH=. ls`). */
const setsProgramVariable = (command: string) => [...command.matchAll(/(?:^|[\s;&|(])([A-Za-z_]\w*)\+?=/g)].some((m) => PROGRAM_VARIABLE_RE.test(m[1]))

/**
 * The command without the texts that are only data. A command that really
 * runs cannot be hidden this way: it is also in the normalized view, where
 * words are taken out by position.
 */
export function commandWithoutData(op: NormalizedOperation): string {
  const command = op.command as string
  const a = shellAnalysisOf(op)
  if (!a || (!a.data && !a.heredocs) || a.dynamic.some((d) => d.kind === 'unparseable')) return command
  if ((a.heredocs?.length ?? 0) > MAX_HEREDOCS || (a.data?.length ?? 0) > MAX_WORDS) return command
  // The text around the heredocs, and the heredocs between them.
  const parts: string[] = []
  const bodies: string[] = []
  let at = 0
  const heredocs = [...(a.heredocs ?? [])].sort((x, y) => x.start - y.start)
  for (const h of heredocs) {
    parts.push(command.slice(at, h.start))
    bodies.push(command.slice(h.start, h.end))
    at = h.end
  }
  parts.push(command.slice(at))
  if (a.heredocs && !setsProgramVariable(command) && !parts.some(readsBack)) {
    const readers = new Set(a.heredocs.map((h) => h.command))
    const written = a.heredocs.flatMap((h) => h.targets.map((file) => ({ file: baseName(file), ok: isHarmlessProgram(file, h) })))
    const programs = new Set(written.filter((w) => written.every((x) => x.file !== w.file || x.ok)).map((w) => w.file))
    const programTexts = a.heredocs.filter((h) => isPython(h.command.name) || SCRIPT_RUNNERS.has(h.command.name) || h.targets.some((file) => PROGRAM_FILE_RE.test(file))).map((h) => h.body).join('\n')
    const tees = a.commands.filter((c) => c.name === 'tee' && !readers.has(c)).flatMap((c) => c.argv.slice(1).filter((w) => !w.startsWith('-')))
    const writes = [...(a.otherWrites ?? []), ...tees].filter((f) => !/^\/dev\/(?:null|stderr|stdout|tty)$/.test(f))
    const line: Line = { commands: a.commands, readers, programs, programTexts, writes, cwd: op.cwd }
    heredocs.forEach((h, k) => {
      const body = bodyWithoutData(h, line)
      if (body !== null) bodies[k] = body + '\n'
    })
  }
  for (const w of a.data ?? []) if (w.length > 1) cutWord(parts, w)
  return parts.map((p, k) => p + (bodies[k] ?? '')).join('')
}
