import path from 'node:path'
import { dataWords } from './listing'
import type { NormalizedOperation } from '@usevelar/shared'
import { isOutputOrigin, setsProgram, type OwnCommand, type OwnText, type ReadHeredoc, type ShellAnalysis, type ShellCommand } from './shell-analysis'
import { gitInvocation } from './coverage-rules'
import { pointsOutsideProject } from './dynamic-target'
import { inlineCodeRisks } from './inline-code'
import { filesWritten, namesPlainFiles, programStrings, programText, pythonPaths } from './program-text'
import { spawnText } from './parts'
import { orUnread } from './unread'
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

export const isFixed = (c: ShellCommand, k: number) => (c.origins?.[k] ?? 'fixed') === 'fixed'
export const baseName = (p: string) => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? p
const hasFlag = (c: ShellCommand, re: RegExp) => c.argv.some((w, k) => k > 0 && re.test(w))

/** Prints or shows something and changes nothing, whatever it is given. */
const LOOKING = new Set([
  'ls', 'dir', 'cat', 'head', 'tail', 'wc', 'du', 'df', 'stat', 'file', 'test', '[', '[[', 'grep', 'egrep', 'fgrep', 'jq', 'diff', 'cmp', 'comm', 'sha256sum', 'sha1sum', 'md5sum', 'cksum', 'realpath', 'readlink', 'basename', 'dirname',
  'echo', 'printf', 'cut', 'tr', 'nl', 'tac', 'od', 'true', 'false', ':', 'pwd', 'sleep', 'which', 'type',
])
/** Of those, the ones that show names, sizes and dates, and nothing a file holds. */
export const NAMES_ONLY = new Set(['ls', 'dir', 'stat', 'test', '[', '[[', 'wc', 'du', 'find', 'realpath', 'readlink', 'basename', 'dirname'])

const SED_ADDRESS = String.raw`(?:\d+|\$|\/(?:[^/\\\n]|\\[^\n])*\/I?)`
/** One command that prints, deletes, stops or replaces. `e` runs a command, `w` and `r` name a file. */
const SED_COMMAND_RE = new RegExp(String.raw`\s*(?:${SED_ADDRESS}(?:\s*,\s*${SED_ADDRESS})?\s*!?\s*)?(?:[pdq=]|s([^\w\s\\])(?:(?!\1)[^\\\n]|\\[^\n])*\1(?:(?!\1)[^\\\n]|\\[^\n])*\1[gIip\d]*)\s*(?:;|\n|$)`, 'y')

export function isPlainSedScript(script: string): boolean {
  let at = 0
  do {
    SED_COMMAND_RE.lastIndex = at
    const m = SED_COMMAND_RE.exec(script)
    if (!m || m[0] === '') return false
    at += m[0].length
  } while (at < script.length)
  return true
}

/** awk runs commands with `system`, `|` and `getline`, writes files with `>`, and reads the files named in `ARGV`. */
export const isPlainAwkProgram = (program: string): boolean => !/system|getline|ARG[VC]|[|>@]/.test(program)

/** `cat`, `/bin/cat`: the tool of that name. `./cat` or `/tmp/x/cat` can be any program. */
export const isInstalledTool = (c: ShellCommand): boolean => /^(?:\/(?:usr\/(?:local\/)?)?bin\/)?[^\\/]+$/.test(c.argv[0] ?? '')

export function isLooking(c: ShellCommand): boolean {
  if (!isInstalledTool(c)) return false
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
    case 'sed': {
      // `sed -n 1,140p file`, `sed 's/a/b/'`
      const script = c.argv[1] === '-n' || c.argv[1] === '-E' ? 2 : 1
      return isFixed(c, script) && isPlainSedScript(c.argv[script] ?? '') && !c.argv.slice(script + 1).some((w) => w.startsWith('-'))
    }
    case 'awk':
      return c.argv.length > 1 && !c.argv[1].startsWith('-') && isFixed(c, 1) && isPlainAwkProgram(c.argv[1])
    case 'npm':
    case 'pnpm':
      return c.argv[1] === 'view'
    case 'git': {
      const g = gitInvocation(c)
      if (!g || g.configs.length > 0 || hasFlag(c, /^(?:-O|--(?:ou|ext|exec|up|no-i|std|paths))/)) return false
      if (g.sub === 'remote') return g.rest.every((w) => w === '-v' || w === '--verbose')
      return ['status', 'log', 'diff', 'show', 'rev-parse', 'ls-files', 'describe', 'check-ignore'].includes(g.sub)
    }
    default:
      return false
  }
}

/** `$d/project/src/*`: two folders or more below a folder that is not known. What `.velar` keeps secret lies directly in it. */
const FAR_BELOW_RE = /^(?:\$\w+|\$\{\w+\}|__VELAR_SUBST\w*__)(?:\/(?!\.\.?\/)[\w.-]+){2,}\/(?!\.\.?$)[\w.*-]+$/

/** What Velar has recorded. The file-reading tools may show it too. */
const EVENT_LOG_RE = /(?:^|[\\/])\.velar[\\/]events\.jsonl$/i

/**
 * `ls ~/.velar/vendor`, `cat .claude/settings.json`: every command that names
 * them only looks, and nothing is written there. Files under `.velar` may be
 * listed, not shown: the login token is one of them. Only the event log may be
 * shown. So nothing on the line may read a file whose name comes from
 * somewhere else either, no other program may be handed what is listed, and
 * every mention must be an argument (`cat < ~/.velar/config.json` has none).
 */
export function onlyLooksAtVelar(op: NormalizedOperation, own: RegExp): boolean {
  if (op.shellDialect === 'powershell') return false
  const a = shellAnalysisOf(VIEW_OF.get(op) ?? op)
  if (!a || a.commands.length === 0 || a.dynamic.some((d) => d.kind !== 'command-substitution') || a.inlineCode.some((p) => inlineCodeRisks(p).length > 0)) return false
  if (a.redirectWrites.some((t) => own.test(t) || /[$*?[]|__VELAR_SUBST/.test(t))) return false
  const mentions = (text: string) => text.match(new RegExp(own.source, 'gi'))?.length ?? 0
  if (mentions(a.normalized) !== a.commands.reduce((n, c) => n + mentions(c.argv.join(' ')), 0)) return false
  const folder = /\.velar\b/i.test(a.normalized)
  let listed = false
  return a.commands.every((c) => {
    const touches = mentions(c.argv.join(' ')) > 0
    listed = touches || (listed && c.pipelineIndex > 0)
    if (c.name === 'cd') return !touches
    if (!isLooking(c) && (listed || !folder)) return false
    if (!folder || NAMES_ONLY.has(c.name) || (c.name === 'git' && ['check-ignore', 'ls-files', 'status'].includes(gitInvocation(c)?.sub ?? '') && !c.argsFromStdin)) return true
    return !c.argsFromStdin && c.argv.every((w, k) => EVENT_LOG_RE.test(w) || ((isFixed(c, k) || FAR_BELOW_RE.test(w)) && !/\.velar\b/i.test(w)))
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
  // `cd .grok/hooks && ls`: what follows happens in that folder, so all of it must look.
  const onlyLooking = a.redirectWrites.every((t) => DEVICES_RE.test(t)) && a.commands.every((c) => c.name === 'cd' || isLooking(c))
  for (const c of a.commands) {
    const data = dataWords(c)
    const n = c.argv.reduce((sum, w, k) => (data.includes(k) ? sum : sum + mentions(w)), 0)
    if (n > 0 && !isLooking(c) && !(c.name === 'cd' && onlyLooking)) return false
    asArgument += n
  }
  return mentions(op.command as string) <= asArgument
}

// ── where a text goes ───────────────────────────────────────────────────────

const DEVICES_RE = /^\/dev\/(?:null|stderr|stdout|tty)$/
export const laterStages = (o: OwnCommand): ShellCommand[] => o.stages.slice(o.stages.indexOf(o.command) + 1)

/** The files that what a command prints ends up in; none = the terminal. null = something else reads it. */
export function printedTo(o: OwnCommand, own: OwnText): string[] | null {
  if (o.otherOutput) return null
  const files = [...o.targets]
  if (o.piped) {
    const later = laterStages(o)
    if (later.length === 0) return null
    for (const c of later) {
      const stage = own.commands.find((x) => x.command === c)
      // Run by xargs, also with `-I{}`: the text becomes the name of a file, or an option.
      if (!stage || stage.otherOutput || c.argsFromStdin || c.feed !== undefined) return null
      if (c.name === 'tee' && isInstalledTool(c)) {
        if (!c.argv.slice(1).every((w, k) => isFixed(c, k + 1) && (!w.startsWith('-') || /^(?:-[aip]+|--append|--ignore-interrupts)$/.test(w)))) return null
        files.push(...c.argv.slice(1).filter((w) => !w.startsWith('-')))
      } else if (!isLooking(c)) return null
      files.push(...stage.targets)
    }
  }
  return files.filter((f) => !DEVICES_RE.test(f))
}

// ── heredocs ────────────────────────────────────────────────────────────────

const SHELL_NAMES = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'source', '.'])
const SCRIPT_RUNNERS = new Set(['node', 'nodejs', 'tsx', 'ts-node'])
export const isPython = (name: string) => /^python[0-9.]*$/.test(name)
/** Commands that may run a file they are given. Any command that is not known is taken to run whatever was just written. */
const RUNNERS = new Set([...SHELL_NAMES, 'node', 'nodejs', 'tsx', 'ts-node', 'pnpm', 'npm', 'yarn', 'npx', 'tsc', 'vitest', 'jest', 'eslint', 'prettier', 'cp', 'mv', 'ln', 'sed', 'rsync', 'gzip', 'gunzip', 'tar', 'zip', 'unzip'])
/** Files that tools read and run without being named on the line. */
const RUN_BY_TOOLS_RE = new RegExp(
  [
    // Folders: hooks, CI, editors, scheduled jobs.
    String.raw`(?:^|[\\/])(?:\.git|\.husky|\.githooks|hooks|bin|\.ssh|\.config|\.vscode|\.github|\.gitlab|\.circleci|\.buildkite|\.woodpecker|\.devcontainer|cron\.\w+|systemd|LaunchAgents|LaunchDaemons|autostart)(?:[\\/]|$)`,
    // Dot files, and what lies in a dot folder and is no document: `.bashrc`, `.gitlab-ci.yml`, `.cursor/mcp.json`, `.cargo/config.toml`. A list of names to leave out (`.gitignore`) starts nothing.
    String.raw`(?:^|[\\/])\.(?!\w*ignore$)[^\\/]*$`,
    String.raw`(?:^|[\\/])\.(?!\.?[\\/])[^\\/]*[\\/](?!.*\.(?:md|markdown|txt|rst|log)$)`,
    // An agent runs the commands that these documents hold.
    String.raw`(?:^|[\\/])\.(?:claude|codex|cursor|agents)[\\/](?:.*[\\/])?(?:commands|skills|plugins|prompts)[\\/]`,
    String.raw`(?:^|[\\/])(?:package\.json|[Mm]akefile|[\w.-]+\.config\.\w+|conftest\.py|__init__\.py|sitecustomize\.py|setup\.(?:py|cfg)|pyproject\.toml|tox\.ini|noxfile\.py|fabfile\.py|tasks\.py|build\.rs|Cargo\.toml|pom\.xml|(?:composer|deno|turbo|nx|lerna|vercel)\.jsonc?|(?:netlify|fly|wrangler)\.toml|(?:gulpfile|Gruntfile)\.\w+|action\.ya?ml)$`,
    String.raw`(?:^|[\\/])[\w.-]*(?:pipelines?|compose|Taskfile|lefthook|appveyor|cloudbuild|buildspec|playbook|workflow)[\w.-]*\.ya?ml$`,
    String.raw`\.(?:gradle|kts|cron|crontab)$`,
  ].join('|'),
)
/** A working copy that an agent keeps in its own folder: `.claude/worktrees/x/notes.md` is a file of the project like any other. */
const WORKTREE_RE = /^.*[\\/]\.(?:claude|codex|cursor)[\\/]worktrees[\\/][^\\/]+[\\/]/
/** Folders of tools, for the place where the shell already stands. Not every dot folder: a whole project may lie in one. */
const TOOL_FOLDER_RE = /(?:^|\/)(?:\.(?:git|husky|githooks|ssh|config|vscode|github|gitlab|circleci|buildkite|woodpecker|devcontainer|cursor|cargo|claude|codex|agents|windsurf|gemini|zed|idea|mvn|yarn)|hooks|cron\.\w+|systemd|LaunchAgents|LaunchDaemons|autostart)(?:\/|$)/
const IS_ABSOLUTE_RE = /^(?:[\\/~$]|[A-Za-z]:)/
const inFolderOf = (dir: string | null | undefined, file: string) => (dir && !IS_ABSOLUTE_RE.test(file) ? dir.replace(/[\\/]*$/, '/') + file : file)
/** Such a file, by its name, the folder of the line (`cd .git/hooks && echo … > x`) and the folder the shell stands in. */
export function isRunByTools(file: string, dir: string | null | undefined, cwd: string | undefined): boolean {
  const named = inFolderOf(dir, file)
  if (RUN_BY_TOOLS_RE.test(named.replace(WORKTREE_RE, ''))) return true
  if (!cwd || IS_ABSOLUTE_RE.test(named)) return false
  const here = (cwd.replace(/[\\/]*$/, '/') + 'x').replace(WORKTREE_RE, '').split(/[\\/]/).slice(-4, -1).join('/')
  return TOOL_FOLDER_RE.test(here) && RUN_BY_TOOLS_RE.test(here + '/' + named)
}
/** A script that a shell runs, by its name or its first line. It is judged like the commands in it, also when nothing on this line runs it. */
export const isShellScript = (file: string, body: string) => !/\.\w+$/.test(baseName(file)) || /\.(?:sh|bash|zsh|ksh|fish|command|ps1|psm1|bat|cmd|service|plist|timer|mk)$/i.test(file) || /^#!(?!.*\b(?:node|python[\d.]*)\s*$)/.test(body.split('\n')[0])
const PROGRAM_FILE_RE = /^[^*?[$]+\.(?:py|[cm]?[jt]s|[jt]sx)$/i

/** Of the tools below, those whose settings may name files of the project that they then run: plugins, rules. */
const LOADS_PROJECT = new Set(['prettier', 'eslint', 'stylelint', 'markdownlint', 'markdownlint-cli2'])
/** Tools that read, check or format the files they are given and never run them. */
const CHECKERS = new Set(['prettier', 'eslint', 'tsc', 'stylelint', 'markdownlint', 'markdownlint-cli2', 'ruff', 'black', 'isort', 'flake8', 'gofmt', 'rustfmt', 'shellcheck', 'shfmt', 'yamllint'])
/** Not `--config x.js`, `--plugin ./x.js`, `--rulesdir x`: those files are run. */
const CHECKER_OPTION_RE = /^(?:-w|-l|-d|-q|--(?:check|write|fix|list-different|diff|quiet|cache|strict|pretty|noEmit|no-color|color|max-warnings=\d+|ext=[\w.,]+))$/
export function isChecker(c: ShellCommand, programs = false): boolean {
  let k = 0
  if (/^(?:npx|bunx|yarn|pnpm)$/.test(c.name)) {
    k = 1
    while (/^(?:exec|-y|--yes|--no-install)$/.test(c.argv[k] ?? '')) k++
  }
  const tool = k === 0 ? c.name : (c.argv[k] ?? '')
  if (LOADS_PROJECT.has(tool) && (programs || c.argv.some((w) => PROGRAM_FILE_RE.test(w)))) return false
  return CHECKERS.has(tool) && (isInstalledTool(c) || /^(?:\.\/)?node_modules\/\.bin\/[^/]+$/.test(c.argv[0])) && !c.argsFromStdin && c.argv.slice(k + 1).every((w, n) => isFixed(c, k + 1 + n) && (!w.startsWith('-') || CHECKER_OPTION_RE.test(w)))
}

export function isQuiet(c: ShellCommand): boolean {
  if (!isInstalledTool(c)) return false
  if (isLooking(c) || ['cd', 'mkdir', 'touch', 'tee', 'rm', 'rmdir', 'chmod', 'set', 'exit', 'return', 'wait', 'date'].includes(c.name)) return true
  if (c.name === 'git') {
    const g = gitInvocation(c)
    // `--pathspec-from-file=x`: names out of a file.
    return !!g && g.configs.length === 0 && !hasFlag(c, /^--(?:std|paths)/) && ['add', 'commit', 'tag', 'push', 'fetch', 'switch', 'checkout', 'branch', 'stash', 'restore', 'worktree', 'init', 'clone', 'grep', 'rm', 'reset', 'merge', 'cherry-pick', 'pull', 'blame', 'cat-file', 'rev-list', 'reflog'].includes(g.sub)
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

/**
 * A command of the line takes names from what the others print: `cat list.txt | xargs cat`,
 * `cat $(cat list.txt)`. `names`: the files just written. Their text is then more than text.
 */
export function takesNames(commands: ShellCommand[], own: OwnText | undefined, names: string[]): boolean {
  const mentions = (c: ShellCommand) => c.argv.some((w, k) => k > 0 && (names.some((n) => w.includes(n)) || /[*?[]/.test(w)))
  const shows = (c: ShellCommand) => c.argsFromStdin === true || c.feed !== undefined || (!NAMES_ONLY.has(c.name) && mentions(c))
  return commands.some((c) => {
    const o = own?.commands.find((x) => x.command === c)
    // In `$( … )`: what it prints becomes a word. `gh pr create --body "$(cat x.md)"` sends it.
    if (!o) return shows(c) && commands.some((x) => isLooking(x) && !NAMES_ONLY.has(x.name) && x.origins?.some(isOutputOrigin))
    return (c.argsFromStdin === true || c.feed !== undefined) && o.stages.slice(0, o.stages.indexOf(c)).some(shows)
  })
}

type Use = 'none' | 'program' | 'unknown'

/** `node judge.cjs cases.txt`, `python3 tools/check_rules.py a.txt`: the name of the script says that it looks at what the file holds. */
const JUDGING_SCRIPT_RE = /^(?:[\w.]+-)?(?:judge|probe|check|lint|classify|explain|verify|validate|compare|bench|count|why|review)(?:[-_.][\w.-]*)?\.(?:[cm]?[jt]s|py)$/i

/** `$S/tools/check.sh`: which folder it is is not known, the name of the file is. `$PWD` names no file. */
const NAME_IS_FIXED_RE = /^(?:\$(?:PWD|HOME)\/?|\$\w+(?:\/[\w.-]+)*\/[\w-][\w.-]*)$/

/** What the rest of the line does, for judging one heredoc on it. */
export interface Line {
  commands: ShellCommand[]
  /** Commands that read a heredoc. */
  readers: Set<ShellCommand>
  /** Names of the program files written here that do no harm. */
  programs: Set<string>
  /** The programs themselves, put together. */
  /** Asked for only when a shell runs a file: following a Python program takes a few milliseconds. */
  programTexts: () => string
  /** Those of them that write no file either. */
  silent: Set<string>
  /** All files written here, with their folder where it is known. */
  written: string[]
  /** Files written by anything but a heredoc's own command: perhaps by a group around it. */
  writes: string[]
  own: OwnText | undefined
  cwd: string | undefined
}

/** They run no file, and nothing that a file holds comes out of them. */
const SHOWS_NO_TEXT = new Set(['cd', 'mkdir', 'rmdir', 'rm', 'touch', 'chmod', 'umask', 'mktemp', 'seq', 'sleep', 'wait', 'set', 'exit', 'return', 'date', 'kill', 'unset', 'pwd', 'true', 'false', ':'])

/** The words that can name a file to run. `pnpm exec vitest run`, `node x.js packages/cli`: a bare word or a folder after the program is not one. */
function fileWords(c: ShellCommand): string[] {
  const every = SHELL_NAMES.has(c.name) || ['cp', 'mv', 'ln', 'rsync', 'sed', 'gzip', 'gunzip', 'tar', 'zip', 'unzip'].includes(c.name)
  const program = isPython(c.name) || SCRIPT_RUNNERS.has(c.name) ? c.argv.findIndex((w, k) => k > 0 && !w.startsWith('-')) : -1
  return c.argv.filter((w, k) => k > 0 && (every || k === program || !isFixed(c, k) || (/[*?[$]|\.\w+$/.test(baseName(w)) && !/^\$(?:PWD|HOME)\/?$/.test(w))))
}

/**
 * How the other commands of the line may use what one of them writes.
 * 'program' = only as a Python or JavaScript file that is run; 'unknown' = in any way.
 */
export function useBy(others: ShellCommand[], { readers, programs: harmless, programTexts: programs, writes, written }: Line, isWritten: (word: string) => boolean): Use {
  let use: Use = 'none'
  // A program on the line can write or rename the file that a shell then runs.
  if (others.some((c) => SHELL_NAMES.has(c.name) && !readers.has(c) && programs() !== '' && !c.argv.slice(1).every((w, k) => (isFixed(c, k + 1) || NAME_IS_FIXED_RE.test(w)) && !mayWrite(programs(), baseName(w))))) return 'unknown'
  for (const c of others) {
    if (c.loopHeader || (isInstalledTool(c) && SHOWS_NO_TEXT.has(c.name))) continue
    if (isQuiet(c) || isChecker(c)) {
      // `cat x.txt > y.sh`: the same text under another name.
      if (writes.length > 0 && c.argv.some((w, k) => k > 0 && isWritten(w))) return 'unknown'
      continue
    }
    const runner = RUNNERS.has(c.name) || isPython(c.name)
    const program = c.argv.find((w, k) => k > 0 && !w.startsWith('-')) ?? ''
    // `bash check.sh $PWD`: a folder. `node $PWD` runs the program that lies in it.
    const files = fileWords(c).filter((w) => (/[*?[$]|__VELAR_SUBST/.test(baseName(w)) && (w === program || !/^\$(?:PWD|HOME)\/?$/.test(w))) || isWritten(w))
    // `python3 - <<EOF`: its own program is on the line and judged by itself.
    if (runner && readers.has(c) && files.length === 0) continue
    if (!runner || c.argsFromStdin || c.argv.length < 2) return 'unknown'
    // `bash -s < x.txt`, `python3 - < x.txt`: the program comes from somewhere the words do not show.
    if (SHELL_NAMES.has(c.name) || SCRIPT_RUNNERS.has(c.name) || isPython(c.name)) {
      const first = c.argv.slice(1).find((w) => w === '-' || !w.startsWith('-'))
      if (!first || first === '-' || first.startsWith('/dev/') || c.argv.includes('-s')) return 'unknown'
    }
    // `node probe.cjs cases.txt`: the program is on the line too, and it runs nothing of what it reads.
    if (files.length === 0 || (!isWritten(program) && (harmless.has(baseName(program)) || (JUDGING_SCRIPT_RE.test(baseName(program)) && !written.some((f) => baseName(f) === baseName(program)))) && !SHELL_NAMES.has(c.name))) continue
    if (SHELL_NAMES.has(c.name) || !files.every((w) => PROGRAM_FILE_RE.test(baseName(w)))) return 'unknown'
    use = 'program'
  }
  return use
}

export function languageOf(file: string): 'python' | 'node' | null {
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
  return interpreter !== null && !h.expands && programText(interpreter, h.body, true) !== null && inlineCodeRisks({ interpreter, code: h.body }).length === 0
}

const placeOf = (file: string, dir: string | null | undefined) => (dir && !file.startsWith('/') ? path.posix.join(dir, file) : file)

/** A program opens, reads or copies a file, or starts something that can. */
const OPENS_RE =
  /\b(?:open\w*|fdopen|createReadStream|readFile\w*|readlink\w*|readv?Sync|read_text|read_bytes|copy\w*|cp|cpSync|rename\w*|link\w*|symlink\w*|exec\w*|spawn\w*|fork|system|popen|Popen|check_\w+|run|require|import|Path|file|cat|source|load\w*)\s*\(/

/**
 * Pieces of source text that a line puts into a program file and then runs. A
 * path alone does nothing: a test may hold the name of a secret file as an example.
 */
function holdsRiskyCode(pieces: string[]): boolean {
  const risks = new Set(pieces.flatMap((code) => (['node', 'python'] as const).flatMap((interpreter) => inlineCodeRisks({ interpreter, code }))))
  return risks.size > (risks.has('sensitive-path') ? 1 : 0) || (risks.size > 0 && pieces.some((p) => OPENS_RE.test(p)))
}

/** The body as the text rules should see it; null = as it is. */
function bodyWithoutData(h: ReadHeredoc, line: Line): string | null {
  const c = h.command
  if (h.expands) return null
  if (readsMessage(c)) return h.piped ? null : 'DATA'
  let targets = h.targets
  let others = line.commands.filter((x) => x !== c)
  if (h.piped) {
    // `cat <<'EOF' | tee a.md`, `python3 - <<'EOF' | head`
    const o = line.own?.redirected ? undefined : line.own?.commands.find((x) => x.command === c)
    const printed = o ? printedTo(o, line.own!) : null
    if (!printed) return null
    const later = laterStages(o!)
    targets = printed
    others = others.filter((x) => !later.includes(x))
    line = { ...line, writes: line.writes.filter((f) => !printed.includes(f)) }
  }
  // `{ cat <<EOF … } > x.sh`, `exec > x.sh`: what is printed ends up in a file.
  const printsToFile = targets.length === 0 && line.writes.length > 0
  if (isPython(c.name)) {
    if (c.argv.slice(1).some((w) => w.startsWith('-') && !['-', '-I', '-u'].includes(w))) return null
    const text = programText('python', h.body)
    if (text === null || inlineCodeRisks({ interpreter: 'python', code: h.body }).length > 0) return null
    const printed = targets.map(baseName)
    if (targets.some((f) => isShellScript(f, '')) || (printsToFile && others.some((x) => SHELL_NAMES.has(x.name)))) return null
    const strings = programStrings('python', h.body)
    // The files it can open: named in it where a path is taken, or given to it as a word.
    const touches = (name: string) => {
      const opens = pythonPaths(h.body)?.concat(c.argv.slice(1)).map((f) => baseName(f.trim())).filter((f) => f.length > 1)
      return opens ? opens.some((f) => f.includes(name) || name.includes(f)) : h.body.includes(name)
    }
    const use = useBy(others, line, (w) => baseName(w).length > 2 && (printed.includes(baseName(w)) || touches(baseName(w))))
    if (use === 'unknown') return null
    if (strings.some((s) => /^\s*#!/.test(s)) || (namesPlainFiles('python', h.body) ? [] : (pythonPaths(h.body) ?? strings)).some((s) => /^[^\s"'`;|&<>=(){}]+\.\w+$/.test(s) && isShellScript(s, ''))) return null
    return use === 'program' && holdsRiskyCode(strings) ? null : text
  }
  if (c.name !== 'cat' && c.name !== 'tee') return null
  const named = c.argv.slice(1).filter((w) => !w.startsWith('-'))
  if (c.argv.slice(1).some((w) => w.startsWith('-') && w !== '-' && !(c.name === 'tee' && w === '-a')) || (c.name === 'cat' && named.length > 0)) return null
  if (printsToFile) return null
  const files = [...targets, ...named]
  if (files.some((f) => isRunByTools(f, c.dir, line.cwd) || /[$*?]|__VELAR_SUBST/.test(f) || (f !== '/dev/null' && isShellScript(f, h.body)))) return null
  // Only in the project or a temporary folder: `/etc/cron.d/x` is run without being named again.
  if (c.dir === null || files.some((f) => f !== '/dev/null' && pointsOutsideProject(f, c.dir ?? undefined, line.cwd))) return null
  const names = files.map(baseName).filter((n) => n !== 'null')
  if (takesNames(others, line.own, names)) return null
  // A program may itself write the file that a later command runs.
  const program = files.some((f) => languageOf(f) !== null)
  const use = useBy(others, line, (w) => names.some((n) => w.includes(n)) || (program && baseName(w).length > 2 && h.body.includes(baseName(w))))
  if (use === 'none') return 'DATA'
  if (use === 'unknown') return null
  // Written in two pieces: one of them does not show what the other does with its strings.
  if (files.some((f) => !line.programs.has(baseName(f)) && line.written.filter((x) => x === placeOf(f, c.dir)).length > 1) || line.writes.some((f) => names.includes(baseName(f)))) return null
  if (files.every((f) => isHarmlessProgram(f, h))) return 'DATA'
  // It starts other programs: what it starts stays, the examples it carries do not (spawn-text.ts).
  if (!files.every((f) => languageOf(f) === 'node')) return null
  // Another program written on this line could run what it is given. `node run.txt` runs a file of any name.
  if (line.written.some((f) => !files.some((x) => placeOf(x, c.dir) === f) && !line.silent.has(baseName(f)) && (PROGRAM_FILE_RE.test(baseName(f)) || isShellScript(f, '') || h.body.includes(baseName(f))))) return null
  // What it prints goes into a file that is no more than a text.
  if (!line.writes.every((f) => /\.(?:txt|log|out|md|csv)$/i.test(f))) return null
  const isOwn = (x: ShellCommand) => SCRIPT_RUNNERS.has(x.name) && !x.argsFromStdin && x.feed === undefined && isFixed(x, 1) && names.includes(baseName(x.argv[1] ?? ''))
  if (!others.every((x) => x.loopHeader || isQuiet(x) || isChecker(x) || (line.readers.has(x) ? ['cat', 'tee'].includes(x.name) : isOwn(x)))) return null
  return orUnread('spawn-text', () => spawnText().startsText(h.body), null)
}

/** Takes a word out once, where it stands in quotes, between spaces or on lines of its own. `parts` is the text around the heredocs. */
function cutWord(parts: string[], word: string): boolean {
  for (let p = 0; p < parts.length; p++) {
    const text = parts[p]
    for (let at = text.indexOf(word), n = 0; at >= 0 && n < 50; at = text.indexOf(word, at + 1), n++) {
      const before = text[at - 1] ?? ' '
      const after = text[at + word.length] ?? ' '
      if (/['"]/.test(before) ? after !== before : !(/[\s(]/.test(before) && /[\s;|)]/.test(after))) continue
      parts[p] = text.slice(0, at) + 'DATA' + text.slice(at + word.length)
      return true
    }
  }
  return false
}

/** `--body='…'`, `/c:"…"`, `+/DROP\ TABLE`: the quotes stand inside the word, or its blanks are escaped. */
function cutAnyForm(parts: string[], word: string): void {
  if (cutWord(parts, word)) return
  const value = /^(?:--?[\w-]+=|-a?m|\/[cC]:)([^]{2,})$/.exec(word)?.[1]
  if (value !== undefined && cutWord(parts, value)) return
  if (/\s/.test(word) && cutWord(parts, word.replace(/\s/g, '\\$&'))) return
  // `"['\"]a"`, `"\$HOME/a"`: written with a backslash between double quotes.
  if (/["$`]/.test(word)) cutWord(parts, word.replace(/["$`]/g, '\\$&'))
}

/** A heredoc of this line, or what it wrote, goes to a command through `<`. */
export const readsBack = (command: string) => /(?<!<)<(?![<(&])\s*[^\s<]/.test(command.replace(/<</g, '  '))

/** More than anyone writes: then nothing is left out, so a hostile line cannot make this slow. */
const MAX_HEREDOCS = 40
const MAX_WORDS = 200

/** A variable that decides which program runs is set on the line (`PATH=. ls`). */
export const setsProgramVariable = (command: string) => [...command.matchAll(/(?:^|[\s;&|(])([A-Za-z_]\w*)\+?=/g)].some((m) => setsProgram(m[1]))

/** The command in pieces, with the texts that are only data taken out: the text around the heredocs, and the heredocs between them. null = nothing can be taken out. */
export function piecesWithoutData(op: NormalizedOperation): { parts: string[]; bodies: string[] } | null {
  const command = op.command as string
  const a = shellAnalysisOf(op)
  if (!a || a.dynamic.some((d) => d.kind === 'unparseable')) return null
  if ((a.heredocs?.length ?? 0) > MAX_HEREDOCS || (a.data?.length ?? 0) > MAX_WORDS) return null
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
  // What a file or a Python program holds sets no variable for this line.
  const run = heredocs.map((h, k) => (h.command.name === 'cat' || h.command.name === 'tee' || isPython(h.command.name) ? '' : bodies[k]))
  if (a.heredocs && ![...parts, ...run].some(setsProgramVariable) && !parts.some(readsBack)) {
    const line = lineOf(op, a)
    heredocs.forEach((h, k) => {
      const body = bodyWithoutData(h, line)
      if (body !== null) bodies[k] = body + '\n'
    })
  }
  for (const w of a.data ?? []) if (w.length > 1) cutAnyForm(parts, w)
  return { parts, bodies }
}

export function lineOf(op: NormalizedOperation, a: ShellAnalysis): Line {
  const heredocs = a.heredocs ?? []
  const readers = new Set(heredocs.map((h) => h.command))
  const written = heredocs.flatMap((h) => h.targets.map((file) => ({ file: baseName(file), ok: isHarmlessProgram(file, h), silent: filesWritten(languageOf(file) ?? 'node', h.body)?.length === 0 })))
  const programs = new Set(written.filter((w) => written.every((x) => x.file !== w.file || x.ok)).map((w) => w.file))
  const silent = new Set([...programs].filter((n) => written.every((x) => x.file !== n || x.silent)))
  // Of a Python program, its code and the paths it takes: the text it puts into a file names many things.
  let texts: string | undefined
  const programTexts = () => (texts ??= heredocs
    .filter((h) => isPython(h.command.name) || SCRIPT_RUNNERS.has(h.command.name) || h.targets.some((file) => PROGRAM_FILE_RE.test(file)))
    .map((h) => (isPython(h.command.name) && pythonPaths(h.body) && programText('python', h.body)) || h.body)
    .join('\n'))
  const filesOf = (c: ShellCommand) => c.argv.slice(1).filter((w) => !w.startsWith('-'))
  const tees = a.commands.filter((c) => c.name === 'tee' && !readers.has(c)).flatMap(filesOf)
  const writes = [...(a.otherWrites ?? []), ...tees].filter((f) => !/^\/dev\/(?:null|stderr|stdout|tty)$/.test(f))
  const all = [...heredocs.flatMap((h) => [...h.targets, ...(h.command.name === 'tee' ? filesOf(h.command) : [])].map((f) => placeOf(f, h.command.dir))), ...writes]
  return { commands: a.commands, readers, programs, silent, programTexts, written: all, writes, own: a.own, cwd: op.cwd }
}

/**
 * The command without the texts that are only data. A command that really
 * runs cannot be hidden this way: it is also in the normalized view, where
 * words are taken out by position.
 */
export function commandWithoutData(op: NormalizedOperation): string {
  const a = shellAnalysisOf(op)
  const pieces = a?.data || a?.heredocs ? piecesWithoutData(op) : null
  return pieces ? pieces.parts.map((p, k) => p + (pieces.bodies[k] ?? '')).join('') : (op.command as string)
}
