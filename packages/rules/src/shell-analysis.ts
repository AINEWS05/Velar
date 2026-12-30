import { parse, type ParseEntry } from 'shell-quote'
import { pathAfter, pathInside, UNCLEAR_PATH, type PathState } from './path-value'
import { powerShellModule } from './powershell-lazy'
import { dataWords, listingOf, listingOrigin, type Listing } from './listing'

/**
 * Bash-aware command analysis — added 2026-12-01 against GuardFall (Adversa
 * AI, 2026-06-30): text rules see the raw string, bash runs a rewritten one.
 * Five classes: A quote removal (`r''m`), B `$IFS` (`rm$IFS-rf$IFS/`),
 * C command substitution (`$(echo rm) -rf /`), D base64 piped into a shell,
 * E other binaries/flags with the same destructive effect (`find -delete`).
 *
 * Tokenizing uses `shell-quote` (recommended in Adversa's GuardFall write-up,
 * "Step 1: Tokenize with shell-quote.", and a dependency of Continue's
 * core/package.json and packages/terminal-security/package.json — checked
 * 2026-12-01). It does quote removal and
 * operator splitting correctly, but it does NOT know backticks, `$(...)`,
 * process substitution, heredocs, line continuations, brace expansion or
 * bash's IFS field splitting. So a small quote-aware pre-scan (below) runs
 * first. Its only jobs are to find the constructs shell-quote would silently
 * mangle and either resolve them exactly (line continuation, a `$(cat <<'EOF'
 * … EOF)` literal, the default IFS) or record them as DYNAMIC.
 *
 * Two kinds of dynamic (2026-12-25). A substitution whose output is only a
 * VALUE (`echo "$(date)"`) is recorded as such (VALUE_ONLY_KINDS) and its
 * inner command is judged by every rule, nested ones included. Everything
 * else means "the command that will run cannot be known from the text", and
 * the `shell-unresolvable` rule always stops it. Where each argument came
 * from is kept in ShellCommand.origins, so a rule can also stop a dangerous
 * operation whose TARGET is not fixed text (dynamic-target.ts).
 *
 * The pre-scan is deliberately not a parser: when it is unsure (unterminated
 * quote, unbalanced parenthesis) it reports `unparseable`, which is treated
 * as dynamic. It never guesses in the permissive direction.
 */

export type DynamicKind =
  | 'command-substitution'
  | 'backtick'
  | 'process-substitution'
  | 'eval'
  | 'pipe-to-interpreter'
  | 'variable-command'
  | 'glob-command'
  | 'ifs-reassigned'
  | 'ansi-c-quote'
  | 'heredoc-expansion'
  | 'interpreter-string-dynamic'
  | 'encoded-command'
  | 'decoded-value'
  | 'method-call'
  | 'program-variable'
  | 'emptied-file'
  | 'unparseable'

/**
 * Findings that only say "a value comes from another command". The inner
 * command is in `commands` like any other. On their own they are recorded
 * (warn), not stopped; every other kind is stopped.
 */
export const VALUE_ONLY_KINDS: ReadonlySet<DynamicKind> = new Set<DynamicKind>(['command-substitution', 'backtick', 'process-substitution', 'heredoc-expansion'])

export interface DynamicFinding {
  kind: DynamicKind
}

/**
 * Where a word of argv comes from:
 *  - fixed: the text on this line (variables assigned a fixed value earlier
 *    on the line are resolved, so they count as fixed);
 *  - variable: a variable whose value is not on this line;
 *  - substitution: the output of `$(…)`, backticks, `<(…)`, `read`, or a
 *    variable that was assigned from one;
 *  - branch-name: the output of a git command that prints the current branch.
 *
 * The rest are outputs whose nature is known from the command that printed
 * them (2026-12-25). Every rule treats them like `substitution` unless it
 * says otherwise. The first four hold only for the word as a whole, and only
 * while the variable is set exactly once on the line:
 *  - temp-path: the new file or folder `mktemp` just made;
 *  - repo-root: `git rev-parse --show-toplevel`, in the folder the command started in;
 *  - project-files: names printed by find / git ls-files / git diff --name-only inside the project;
 *  - tool-prefix: `npm bin -g`, `npm prefix -g`, `brew --prefix`;
 *  - agent-env: `ssh-agent -s`, `fnm env`;
 *  - temp-child: a fixed path under a temp-path;
 *  - secret-files: names from a login folder, or picked for `.env`-type files (listing.ts);
 *  - home-files: what lies at the top of the home folder.
 */
export type WordOrigin = 'fixed' | 'number' | 'variable' | 'substitution' | 'branch-name' | 'temp-path' | 'temp-child' | 'repo-root' | 'project-files' | 'tool-prefix' | 'agent-env' | 'secret-files' | 'home-files'

/** The word holds another command's output, whatever is known about it. */
export const isOutputOrigin = (o: WordOrigin | undefined): boolean => o !== undefined && o !== 'fixed' && o !== 'variable'

export interface ShellCommand {
  /** Executable basename, lower-cased, `.exe` stripped — after unwrapping sudo/env/nohup/xargs/…. */
  name: string
  /** argv after quote removal, IFS splitting and wrapper unwrapping; argv[0] is the command as written. */
  argv: string[]
  /** 0-based position inside its pipeline (0 = first stage). */
  pipelineIndex: number
  /** Where each word of argv comes from (same indexes). Absent = all fixed. */
  origins?: WordOrigin[]
  /** Run by xargs: more arguments arrive from another command's output. */
  argsFromStdin?: boolean
  /** Run by xargs (with or without -I): what the earlier stages of the pipeline list. null = not known. */
  feed?: Listing | null
  /** PowerShell: which names a listing or `Where-Object` lets through, when it says so. */
  nameTest?: NameCondition
  /** Reads another command's output on stdin through a redirect (`nc host 80 < <(…)`, `<<< "$(…)"`). A pipe is not marked. */
  stdinFromOutput?: boolean
  /** The file it reads on stdin (`nc host 80 < file`), as written. */
  stdinFile?: string
  /** The folder a `cd` earlier on this line moved to: a path as written, or null when it is not fixed text. Absent = no `cd`. */
  dir?: string | null
  /** Started by `env -C` / `sudo -D`: the folder of the shell itself. `$PWD` on the line is this one, not `dir`. */
  shellDir?: { dir: string | null | undefined }
  /** Inside a substitution, when the line moves around: the folders it moved to. */
  maybeIn?: Array<string | null>
  /** Written as a PowerShell cmdlet (`Get-Content`); `name` is the program that does the same. */
  cmdlet?: true
  /** Inside `$(…)`, backticks or `<(…)`: the text in there. Its output is a word of another command, or the value of a variable. */
  captured?: string
  /** `for f in a b`: no command, only what the loop goes through. */
  loopHeader?: true
  /** PATH as this line sets it for the command (path-shadow.ts); more than one when a substitution could see several. Absent = not set. */
  paths?: PathState[]
  /** Variables of the line that say which database, cluster or environment the command works on (`PGHOST=x dropdb y`), or how an agent starts (AGENT_VARIABLE_RE). A value that is not known begins with `$`. Absent = none. */
  places?: Record<string, string>
  /** PowerShell: `-WhatIf`. It says what it would do, and does nothing (rehearsal.ts). */
  whatIf?: true
  /** PowerShell: `-Body`, `-Headers` and `-Form` of a web cmdlet, as written. `argv` is that of curl with the address alone. */
  sent?: string
  /** Which words of argv are wildcards that match nothing Velar could see: the folder is another one, or not known (env-wildcard.ts). Absent = none. */
  wild?: number[]
}

/** See ShellCommand.places. */
export const PLACE_VARIABLE_RE = /^(?:PGHOST|PGHOSTADDR|MYSQL_HOST|CQLSH_HOST|VALKEYCLI_HOST|PGDATABASE|DATABASE_URL|FIRESTORE_EMULATOR_HOST|CLOUDFLARE_ENV|HELM_NAMESPACE|HELM_KUBECONTEXT|KUBECONFIG|RAILS_ENV|RACK_ENV|AWS_PROFILE|AWS_DEFAULT_PROFILE|VAULT_ADDR|AWS_ENDPOINT_URL|DOCKER_HOST|DOCKER_CONTEXT|CONTAINER_HOST|CONTAINER_CONNECTION|COMPOSE_PROJECT_NAME|TF_WORKSPACE|PULUMI_STACK|FLY_APP|HEROKU_APP|CLOUDSDK_CORE_PROJECT)$/
/** They only say which environment is meant: a program that is started with them is still the program on the line. */
export const ENVIRONMENT_VARIABLE_RE = /^(?:RAILS_ENV|RACK_ENV|AWS_PROFILE|AWS_DEFAULT_PROFILE|CLOUDFLARE_ENV)$/
/** Only the table of tools (tool-table.ts) asks for these; to everything else a line with them is the same as without. */
export const TOOL_VARIABLE_RE = /^(?:NODE_ENV|APP_ENV|MIX_ENV|DJANGO_SETTINGS_MODULE|SST_STAGE|CONSUL_HTTP_ADDR|NOMAD_ADDR|ETCDCTL_ENDPOINTS|INFLUX_HOST|FLYWAY_URL|LIQUIBASE_COMMAND_URL)$/
/** Variables that can take the hook away from an agent that starts with them (hooks-off.ts). */
export const AGENT_VARIABLE_RE =
  /^(?:HOME|NODE_OPTIONS|BASH_ENV|LD_PRELOAD|DYLD_INSERT_LIBRARIES|CLAUDE_CODE_(?:SIMPLE|SAFE_MODE|SHELL_PREFIX)|CODEX_HOME|COPILOT_(?:HOME|BASH_PATH)|GROK_(?:HOME|CLAUDE_HOOKS_ENABLED)|VELAR_(?!LANG$)[A-Z_]+)$/
/**
 * Written by Velar itself in front of a command that it has taken out of
 * `ssh host …` and the like (far-place.ts). The letters are new for each start,
 * and spell no word. LIVES is one of the words for which rules.ts looks at a
 * line more closely: the name of the machine can hold one, and it is not to be
 * read in the value. It is not taken for the word "live" (production).
 */
export const PLACE_MARK = '__VELAR_LIVES_AT_' + Array.from({ length: 10 }, () => 'BDFGHJ'[Math.floor(Math.random() * 6)]).join('')
const isPlace = (name: string) => PLACE_VARIABLE_RE.test(name) || TOOL_VARIABLE_RE.test(name) || AGENT_VARIABLE_RE.test(name) || name === PLACE_MARK

/** The folder a word is read from: the shell puts its own in place of `$PWD` before `env -C` moves away. */
export const dirOfWord = (c: ShellCommand, word: string): string | null | undefined => (c.shellDir && /^\$PWD(?:[\\/]|$)/.test(word) ? c.shellDir.dir : c.dir)

/** `-Filter *.log`, `-match 'env'`. */
export type NameCondition = { like: string[] } | { match: string }

export interface InlineCode {
  interpreter: string
  code: string
  /** The command that runs it: the folder is the one that command is in. */
  by?: ShellCommand
}

export interface ReadHeredoc {
  command: ShellCommand
  /** Where the body stands in the text. */
  start: number
  end: number
  body: string
  /** Files the command writes with `>` / `>>`. */
  targets: string[]
  /** Another command reads what it prints. */
  piped: boolean
  /** The shell puts values into the body first. */
  expands: boolean
}

/** A command of the line itself, with where its output goes (see carried-text.ts). */
export interface OwnCommand {
  command: ShellCommand
  /** Files it writes with `>` / `>>`. */
  targets: string[]
  /** It writes to a descriptor other than 1 and 2 (`>&3`). */
  otherOutput: boolean
  /** Another command reads what it prints. */
  piped: boolean
  /** Every command of its pipeline, this one included. */
  stages: ShellCommand[]
  /** Its place in OwnText.parts, the words shown there, and which of them is each word of argv. */
  part: number
  shown: string[]
  at: number[]
}

export interface OwnText {
  commands: OwnCommand[]
  /** `normalized` of the line itself, without the words that are only data, in pieces; then the nested commands. */
  parts: string[]
  nested: string[]
  /** A group, a loop or `exec` sends what the commands print somewhere, or a function runs them later: where a text goes is not certain. */
  redirected: boolean
}

/** A command of the line or of a script nested in it (`bash -c`, `$(…)`), with what it is given and where its output goes (written-script.ts). */
export interface LineStep {
  command: ShellCommand
  /** Files it writes with `>` / `>>`. */
  targets: string[]
  /** Every command of its pipeline, this one included. */
  stages: ShellCommand[]
  /** What it reads on stdin, when that is on the line: a heredoc or a here-string. */
  input?: string
  /** It reads what a group prints: `{ echo a; echo b; } | x`, `(…) | x`, `for …; done | x`. */
  grouped?: true
}

export interface FileWrite {
  path: string
  dir?: string | null
  /** As in ShellCommand: inside a substitution, the folders the line moved to. */
  maybeIn?: Array<string | null>
}

export interface ShellAnalysis {
  commands: ShellCommand[]
  /** The command as bash would see it: quotes removed, IFS split, line continuations joined; nested `sh -c` strings and substitutions appended. */
  normalized: string
  /** `normalized` without the words that are only data (see dataWords()). Absent = there are none. */
  withoutData?: string
  /** Those words, as in argv. */
  data?: string[]
  /** Heredocs of the line itself (not of a nested command), each with the command that reads it. */
  heredocs?: ReadHeredoc[]
  dynamic: DynamicFinding[]
  /** `python -c` / `node -e` / `perl -e` / `ruby -e` program strings (static ones only). */
  inlineCode: InlineCode[]
  /** Targets of output redirections (`>`, `>>`, `&>`, …) — files the command line writes. */
  redirectWrites: string[]
  /** The same, each with the folder a `cd` before it moved to (see ShellCommand.dir). */
  fileWrites?: FileWrite[]
  /** Those written by something else than a command that reads a heredoc: perhaps by a group around it. Absent = none. */
  otherWrites?: string[]
  /** The commands of the line itself. Absent for a nested command and for PowerShell. */
  own?: OwnText
  /** Every command, nested ones included, in the order of the line. Absent for PowerShell. */
  steps?: LineStep[]
  /** Files that a group, a loop or `exec` writes (`{ …; } > x`). Absent = none. */
  groupWrites?: string[]
}

/**
 * Options that depend on where the hook runs (2026-12-01).
 *  - expandGlob: expands an unquoted wildcard word inside the working folder,
 *    the way bash will (`cat .e*` → `cat .env .env.example`). Returns null
 *    when the pattern is outside the folder or matches nothing (bash then
 *    keeps the word as written).
 *  - psTolerant: the shell is unknown (bash OR PowerShell, Cursor on
 *    Windows). PowerShell assignments (`$x = …`, `$env:X='1'`) are not
 *    reported as a bash variable-command.
 */
export interface AnalyzeOptions {
  expandGlob?: (pattern: string) => string[] | null
  psTolerant?: boolean
  /** Internal: nesting depth when called from the PowerShell analyzer. */
  depth?: number
}

/**
 * Environment variables whose value is run, or decides which program or
 * library is loaded: `GIT_SSH_COMMAND="$(…)" git fetch` runs that output
 * although it never stands where a command name does (2026-12-25).
 */
export const PROGRAM_VARIABLE_RE =
  /^(?:PATH|SHELL|BASH_ENV|PROMPT_COMMAND|PS[04]|LD_(?:PRELOAD|LIBRARY_PATH|AUDIT)|DYLD_\w+|GIT_(?:SSH|SSH_COMMAND|EDITOR|SEQUENCE_EDITOR|PAGER|EXTERNAL_DIFF|ASKPASS|PROXY_COMMAND|EXEC_PATH|TEMPLATE_DIR|CONFIG\w*)|EDITOR|VISUAL|PAGER|MANPAGER|LESSOPEN|LESSCLOSE|BROWSER|SSH_ASKPASS|SUDO_ASKPASS|NODE_OPTIONS|NODE_PATH|PYTHONPATH|PYTHONHOME|PYTHONSTARTUP|PERL5(?:LIB|OPT|DB)|RUBY(?:LIB|OPT)|_?JAVA_(?:TOOL_)?OPTIONS|JDK_JAVA_OPTIONS|RUSTC(?:_WRAPPER)?|CC|CXX|LD|PSMODULEPATH|npm_config_script_shell)$/i

/** In a shell of Linux and macOS `editor=…` is a variable of the line itself: only the names in capitals reach a program. */
export const setsProgram = (name: string): boolean => PROGRAM_VARIABLE_RE.test(name) && (name === name.toUpperCase() || /^npm_config/i.test(name))
/** Read by build tools only. */
const COMPILER_VARIABLE_RE = /^(?:CC|CXX|LD|RUSTC(?:_WRAPPER)?)$/
/** With one of these on the line, such a variable can reach a build. */
const MAY_BUILD_RE =
  /\b(?:export|declare|typeset|allexport|make|gmake|ninja|cmake|configure|cargo|rustc|rustup|npm|pnpm|yarn|bun|npx|pip\w*|uv|poetry|go|meson|bazel|node-gyp|gcc|g\+\+|clang|setup\.py|build\w*|source|(?:ba|z|da|k)?sh)\b|\bset\s+[-+]|(?:^|[\s;&])\.\s/

const VAR_MARK = '\u0001'
/** `cd dir && …`, with a folder that stands on the line. */
const BEGINS_WITH_CD_RE = /^\s*cd\s+(?:--\s+)?(?:'[^'\n]*'|"[^"\n$`\\]*"|(?!-)[^\s'"$`\\;&|<>(){}*?[~#]+)[ \t]*(?:;(?!;)|&&|\n)/
const SUBST_PLACEHOLDER = '__VELAR_SUBST__'
/** The placeholder of an output whose nature is known. `branch-name`: it can never be an option, a URL or a `+refspec`. */
const KNOWN_OUTPUT: ReadonlyArray<readonly [WordOrigin, string]> = [
  ['branch-name', '__VELAR_SUBST_BRANCH__'],
  ['number', '__VELAR_SUBST_NUMBER__'],
  ['temp-path', '__VELAR_SUBST_TEMP__'],
  ['temp-child', '__VELAR_SUBST_PACK__'],
  ['repo-root', '__VELAR_SUBST_ROOT__'],
  ['project-files', '__VELAR_SUBST_FILES__'],
  ['tool-prefix', '__VELAR_SUBST_PREFIX__'],
  ['agent-env', '__VELAR_SUBST_AGENT__'],
  ['secret-files', '__VELAR_SUBST_SECRET__'],
  ['home-files', '__VELAR_SUBST_HOME__'],
]
const PLACEHOLDER_OF = new Map(KNOWN_OUTPUT)
const ORIGIN_OF = new Map(KNOWN_OUTPUT.map(([o, p]) => [p, o] as const))
const SUBST_RE = /__VELAR_SUBST(?:_[A-Z]+)?__/
/** What prescan() writes until the inner command has been read: `@n` is its number in Prescan.nested. */
const NUMBERED_RE = /__VELAR_SUBST@(\d+)__/g
/** Where `cd "$(git rev-parse --show-toplevel)"` moves to: the root of the project. */
export const REPO_ROOT_DIR = '$VELAR_REPO_ROOT'
export const CURRENT_BRANCH_RE = /^\s*git\s+(?:branch\s+--show-current|rev-parse\s+--abbrev-ref\s+(?:HEAD|@)|symbolic-ref\s+(?:(?:-q|--quiet)\s+)?--short\s+(?:(?:-q|--quiet)\s+)?HEAD)\s*$/
/** Variables the shell itself sets to a number: they cannot carry a path or a command. */
const NUMERIC_VARS = new Set(['$', '!', '?', '#', 'RANDOM', 'SECONDS', 'LINENO', 'PPID', 'BASHPID', 'UID', 'EUID'])
/** Variables that name a known folder. Their text is kept; path rules spell them out. */
const FOLDER_VARS = new Set(['HOME', 'PWD'])
/** Stands in for a heredoc body as the target of a `<` redirect; the body itself is kept in Prescan.heredocs. */
const HEREDOC_PLACEHOLDER_RE = /^__VELAR_HEREDOC_(\d+)__$/
const MAX_DEPTH = 4
const MAX_LEN = 64 * 1024
/** Upper bound for judging loop bodies once per value; past it the loop variable counts as unknown. */
const MAX_LOOP_JUDGEMENTS = 512
const MAX_LOOP_VALUES = 24

export const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'mksh', 'ash', 'fish', 'busybox'])
export const STDIN_INTERPRETERS = new Set([...SHELLS, 'python', 'python2', 'python3', 'node', 'nodejs', 'deno', 'bun', 'perl', 'ruby', 'php', 'pwsh', 'powershell', 'lua', 'tclsh', 'osascript'])
const INLINE_FLAGS: Record<string, RegExp> = {
  python: /^-[A-Za-z]*c$/,
  node: /^(?:-[A-Za-z]*[ep]|--eval|--print)$/,
  // `-0777ne`. `-MStorable`, `-rpathname` load a module.
  perl: /^-(?![MmI])[A-Za-z0-9]*[eE]$/,
  ruby: /^-(?![rI])[A-Za-z0-9]*e$/,
}
/** `perl -e'…'`: the program in the same word. Only flags that take no value can stand before it. */
const JOINED_PROGRAM: Record<string, RegExp> = {
  python: /^-[bBdEhiIOPqsSuvVx]*c(?=[^])/,
  node: /^--(?:eval|print)=/,
  perl: /^-[acdflnpstuTUwWX0-9]*[eE](?=[^])/,
  ruby: /^-[acdlnpswW0-9]*e(?=[^])/,
}

/** Options that take the next word as their value. */
const TAKES_NEXT_WORD: Record<string, RegExp> = {
  python: /^(?:-[bBdEiIOPqsSuvx]*[WXQ]|--check-hash-based-pycs)$/,
  node: /^(?:-[rC]|--(?:require|import|loader|experimental-loader|conditions|input-type|env-file(?:-if-exists)?|title|openssl-config|unhandled-rejections|disable-warning|test-reporter(?:-destination)?|watch-path|localstorage-file|experimental-config-file|redirect-warnings|allow-fs-(?:read|write)|[a-z-]+-dir(?:ectory)?))$/,
  perl: /^-[^IMmeEFixCDV-]*I$/,
  ruby: /^(?:-[^IrECXeFixKT-]*[IrECX]|--(?:encoding|external-encoding|internal-encoding))$/,
}
/** Names a file with a program in it. */
const SCRIPT_FILE_RE = /\.(?:pyw?|pl|pm|t|rb|[cm]?[jt]sx?)$/i

/** Holds something the line does not say: a variable, the output of a command. */
const isUnknown = (word: string): boolean => hasVar(word) || SUBST_RE.test(word) || word.includes('$?')

/** The option names a program, and the next word is that program. `node -p -e …`: it is not. */
const programFollows = (family: string, argv: string[], k: number): boolean =>
  INLINE_FLAGS[family].test(argv[k]) && !(family === 'node' && /^-/.test(argv[k + 1] ?? ''))

/**
 * Where the interpreter's own options end: the script, `-`, `-m module`, or the
 * end. What follows belongs to the program. `perhaps`: only where that is
 * certain. A word after an option may be its value, `$FLAGS` may be options.
 */
function interpreterOptionsEnd(family: string, argv: string[], perhaps = false): number {
  for (let k = 0; k < argv.length; k++) {
    if (argv[k] === '-' || (family === 'python' && /^-[bBdEiIOPqsSuvx]*m/.test(argv[k]))) return k
    if (argv[k] === '--') return k + 1
    if (!argv[k].startsWith('-')) {
      // Of Python and Perl every option with a value is known.
      const maybeValue = (family === 'node' || family === 'ruby') && /^--[^=]+$/.test(argv[k - 1] ?? '')
      if (!perhaps || SCRIPT_FILE_RE.test(argv[k]) || !(maybeValue || isUnknown(argv[k]))) return k
    } else if (programFollows(family, argv, k)) k++
    // `-I -` takes the `-` too. A program flag after it is still looked at.
    else if (TAKES_NEXT_WORD[family].test(argv[k]) && !(perhaps && INLINE_FLAGS[family].test(argv[k + 1] ?? ''))) k++
  }
  return argv.length
}

/** `perl -c`, `perl -MO=Deparse`: the program is read and shown, and only these parts of it run. */
const onlyCompiles = (argv: string[], programs: string[]) =>
  argv.some((w) => /^-(?:w?c|MO=(?:Deparse|Concise)(?:,[\w-]+)*)$/.test(w)) && !argv.some((w) => /^-[mMI](?!O=)/.test(w)) && !programs.some((p) => hasVar(p) || SUBST_RE.test(p) || /\b(?:BEGIN|UNITCHECK|CHECK|INIT|END|use|no|require)\b/.test(p))

/** The programs an interpreter gets on its command line: the word, and where in it the program starts. Perl and Ruby run several `-e` as one. */
export function inlinePrograms(family: string, argv: string[]): Array<{ at: number; from: number }> {
  const found: Array<{ at: number; from: number }> = []
  const end = interpreterOptionsEnd(family, argv, true)
  for (let k = 0; k < end; k++) {
    const joined = JOINED_PROGRAM[family]?.exec(argv[k])
    if (programFollows(family, argv, k)) {
      if (++k < argv.length) found.push({ at: k, from: 0 })
    } else if (joined) found.push({ at: k, from: joined[0].length })
    if (found.length > 0 && (family === 'python' || family === 'node')) break
  }
  return found
}
export const SHELL_KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', 'for', 'in', 'case', 'esac', '{', '}', '!', '[[', ']]', 'function', 'select', 'coproc'])
/** Set variables for the rest of the line. */
const SETS_VARIABLES = new Set(['export', 'declare', 'typeset', 'local', 'readonly'])
const PATH_SETTING_RE = /^PATH(\+?)=([\s\S]*)$/
/** How many different values of PATH a substitution may see before the line is called unclear. */
const MAX_PATH_STATES = 20
/** Keywords that can stand before a whole command (`do x=1`, `while read f`). */
const LEADING_KEYWORDS = new Set(['do', 'then', 'else', 'elif', 'if', 'while', 'until', '{', '!'])
/** Words a `( … )` subshell may follow. */
const OPENS_BLOCK = new Set(['if', 'while', 'until', 'for', 'select', 'case'])
const CLOSES_BLOCK = new Set(['fi', 'done', 'esac'])
const BEFORE_SUBSHELL = new Set([...LEADING_KEYWORDS, 'time', 'in'])
const CONTROL_OPS = new Set(['|', '|&', '||', '&&', ';', ';;', '&', '(', ')', '\n'])
const WRITE_REDIRECTS = new Set(['>', '>>', '>|', '&>', '&>>', '<>', '>&'])
const REDIRECT_OPS = new Set(['>', '>>', '<', '>&', '<&', '<<', '<<<', '>|', '&>', '&>>', '<>'])

function interpreterFamily(name: string): string | null {
  if (/^python[0-9.]*$/.test(name)) return 'python'
  if (name === 'node' || name === 'nodejs') return 'node'
  if (name === 'perl' || name === 'ruby') return name
  return null
}

/** `… | python3 -`, `bash <<EOF`: the program comes from stdin, not from a file or an option. */
export function readsProgram(name: string, args: string[]): boolean {
  const family = interpreterFamily(name)
  const isStdin = (word: string | undefined) => word === '-' || word === '/dev/stdin'
  if (family) {
    let end = interpreterOptionsEnd(family, args)
    // `python3 $FLAGS -`
    while (end < args.length && isUnknown(args[end]) && isStdin(args[end + 1])) end++
    return inlinePrograms(family, args).length === 0 && (end === args.length || isStdin(args[end]))
  }
  if (name === 'pwsh' || name === 'powershell') {
    for (let k = 0; k < args.length; k++) {
      const option = args[k].toLowerCase()
      if (isStdin(option)) return true
      // `-Command -`, `-File -`
      if (/^-(?:c|co|com|comm\w*|f|fi|fil|file)$/.test(option)) return isStdin(args[k + 1])
      if (/^-(?:e|ec|en\w*)$/.test(option)) return false
      if (/^-(?:ex\w*|ep|w|wd|wo\w*|wi\w*|v|ve\w*|config\w*|settings\w*|custom\w*|if|in|inp\w*|of|o|ou\w*|psc\w*)$/.test(option)) k++
      else if (!option.startsWith('-')) return false
    }
    return true
  }
  // `deno run -A -`
  if ((name === 'deno' || name === 'bun') && args[0] === 'run') args = args.slice(1)
  const shell = SHELLS.has(name)
  // `bash -euo pipefail`: a name follows.
  const first = args.findIndex((a, k) => !/^[-+]./.test(a) && !(shell && /^(?:[-+][A-Za-z]*[oO]|--(?:rcfile|init-file))$/.test(args[k - 1] ?? '')))
  const options = first < 0 ? args : args.slice(0, first)
  if (options.some((a) => (shell ? /^-[A-Za-z]*c[A-Za-z]*$/ : /^(?:-[A-Za-z]*[ce]|--eval)$/).test(a))) return false
  return first < 0 || isStdin(args[first]) || (shell && options.some((a) => /^-[A-Za-z]*s[A-Za-z]*$/.test(a)))
}

const baseOf = (word: string): string => word.split(/[\\/]/).pop() ?? word

export function commandBasename(word: string): string {
  const base = word.split(/[\\/]/).pop() ?? word
  return base.toLowerCase().replace(/\.exe$/, '')
}

/** Index of the `)` that closes the `(` at `open`, honouring quotes and nesting; -1 if unbalanced. */
/** `<<EOF`, `<<-'EOF'`, `<<"EOF"`, `<<\EOF`: [1] the dash, [2]–[4] the word that ends the text. */
const HEREDOC_START_RE = /<<(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|\\?([A-Za-z_0-9.\-]+))/y

/** Behind the text of a heredoc that begins at `from`: after the line that ends it, or before the `)` in `EOF)`. -1 = it does not end. */
export function heredocEnd(src: string, from: number, delim: string, stripTabs: boolean): number {
  for (let at = from; at <= src.length; ) {
    let eol = src.indexOf('\n', at)
    if (eol < 0) eol = src.length
    const raw = src.slice(at, eol)
    const line = raw.replace(/\r$/, '')
    const tabs = stripTabs ? /^\t*/.exec(line)![0].length : 0
    if (line.slice(tabs) === delim) return at + line.length
    if (line.startsWith(delim + ')', tabs)) return at + tabs + delim.length
    if (eol === src.length) return -1
    at = eol + 1
  }
  return -1
}

/**
 * Index of the bracket that closes the one at `open`; -1 if there is none. The
 * text of a heredoc is skipped (2026-12-29): the quotes, brackets and backticks
 * in `$(cat <<'EOF' … EOF)` are plain characters, so one apostrophe in a
 * commit message does not hide where the substitution ends.
 */
const MAX_NESTED = 40
export function matchParen(src: string, open: number, nested = 0): number {
  if (nested > MAX_NESTED) return -1
  let depth = 0
  let quote = ''
  // `$((1 << 2))` shifts bits.
  const arithmetic = src[open + 1] === '('
  const waiting: Array<{ delim: string; stripTabs: boolean }> = []
  for (let i = open; i < src.length; i++) {
    if (quote === '' && !arithmetic) {
      // `$(echo $((1 << 2)))`
      if (i > open && src.startsWith('$((', i)) {
        i = matchParen(src, i + 1, nested + 1)
        if (i < 0) return -1
        continue
      }
      // `# don't` ends with its line.
      if (src[i] === '#' && /[\s;&|(]/.test(src[i - 1] ?? '')) {
        const end = src.indexOf('\n', i)
        if (end < 0) return -1
        i = end - 1
        continue
      }
      if (src.startsWith('<<<', i)) {
        i += 2
        continue
      }
      if (src.startsWith('<<', i)) {
        HEREDOC_START_RE.lastIndex = i
        const m = HEREDOC_START_RE.exec(src)
        if (m) {
          waiting.push({ delim: m[2] ?? m[3] ?? m[4], stripTabs: m[1] === '-' })
          i += m[0].length - 1
          continue
        }
      }
      if (src[i] === '\n' && waiting.length > 0) {
        for (const h of waiting.splice(0)) {
          const end = heredocEnd(src, i + 1, h.delim, h.stripTabs)
          if (end < 0) return -1
          i = src[end] === ')' ? end - 1 : end
        }
        continue
      }
    }
    const c = src[i]
    if (quote === "'") {
      if (c === "'") quote = ''
      continue
    }
    if (c === '\\') {
      i++
      continue
    }
    if (quote === '"') {
      if (c === '"') quote = ''
      // `"$(cat <<'EOF' … EOF)"`: the quotes in it are its own.
      else if (c === '$' && src[i + 1] === '(') {
        i = matchParen(src, i + 1, nested + 1)
        if (i < 0) return -1
      }
      continue
    }
    if (c === "'" || c === '"') quote = c
    else if (c === '(') depth++
    else if (c === ')') {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

/**
 * `cat <<'EOF' … EOF` and nothing else: the text it prints. The quotes around
 * the word mean that bash changes nothing in the text. null = something else.
 */
function staticHeredoc(inner: string): string | null {
  const m = /^\s*cat[ \t]*<<(-?)[ \t]*(?:'([\w.-]+)'|"([\w.-]+)"|\\([\w.-]+))[ \t]*\r?\n/.exec(inner)
  if (!m) return null
  const delim = m[2] ?? m[3] ?? m[4]
  const end = heredocEnd(inner, m[0].length, delim, m[1] === '-')
  // The text ends at the first such line; what comes after it runs.
  if (end < 0 || inner.slice(end).trim() !== '') return null
  const lines = inner.slice(m[0].length, end).replace(/\r\n/g, '\n').split('\n').slice(0, -1)
  return (m[1] === '-' ? lines.map((l) => l.replace(/^\t+/, '')) : lines).join('\n').replace(/\n+$/, '')
}


interface Nested {
  text: string
  /** A placeholder word in `cleaned` stands for its output. */
  numbered?: boolean
  /** `>(cmd)`: cmd reads this command's output on stdin, like a later pipeline stage. */
  piped?: boolean
}

interface HeredocBody {
  text: string
  /** The outer shell puts substitution output or variable values into the body before it is read. */
  expandsSubst: boolean
  expandsVar: boolean
  /** Where it stands in the source. */
  start: number
  end: number
}

interface Prescan {
  cleaned: string
  dynamic: DynamicFinding[]
  nested: Nested[]
  /** Heredoc bodies, by the number in their placeholder. Read by analyze() when the command reads its program from stdin (`bash <<EOF`). */
  heredocs: HeredocBody[]
}

/** Index of the closing backtick (a backslash-escaped one does not close); -1 if there is none. */
export function closingBacktick(src: string, start: number): number {
  for (let i = start; i < src.length; i++) {
    if (src[i] === '\\') i++
    else if (src[i] === '`') return i
  }
  return -1
}

/**
 * The substitutions inside an unquoted heredoc body. Quotes are ordinary
 * characters there; only `$(…)`, backticks, `$var` and backslash are special.
 * Returns null when one does not close.
 */
function heredocSubstitutions(body: string): { inner: string[]; hasVar: boolean } | null {
  const inner: string[] = []
  let hasVar = false
  for (let i = 0; i < body.length; i++) {
    const c = body[i]
    if (c === '\\') {
      i++
      continue
    }
    if (c === '`') {
      const end = closingBacktick(body, i + 1)
      if (end < 0) return null
      inner.push(unescapeBackticks(body.slice(i + 1, end)))
      i = end
      continue
    }
    if (c === '$' && body[i + 1] === '(') {
      const end = matchParen(body, i + 1)
      if (end < 0) return null
      const text = body.slice(i + 2, end)
      // Arithmetic runs nothing unless it nests a substitution.
      if (!text.startsWith('(') || /\$\(|`/.test(text)) inner.push(text)
      i = end
      continue
    }
    if (c === '$' && /[A-Za-z_{@*]/.test(body[i + 1] ?? '')) hasVar = true
  }
  return { inner, hasVar }
}

/** Inside backticks, `\``, `\\` and `\$` lose their backslash before the text runs — that is how backticks nest. */
function unescapeBackticks(s: string): string {
  return s.replace(/\\([`\\$])/g, '$1')
}

/**
 * `$(echo TEXT)` / `$(printf TEXT)` with fixed text: the output is known, so
 * the line is ALSO judged with the text put in place (`cat $(echo .e)nv` is
 * judged as `cat .env`). This can only add findings; the original stays.
 */
const LITERAL_BODY = String.raw`(?:echo(?:\s+-n)?|printf(?:\s+(?:'%s(?:\\n)?'|"%s(?:\\n)?"|%s))?)\s+(?:'([^'\\%]{0,256})'|"([^"\\$%` + '`' + String.raw`]{0,256})"|([\w@+=:,./~*-](?:[\w@+=:,./~* -]{0,256}[\w@+=:,./~*-])?))\s*`
const LITERAL_SUBST_RE = new RegExp('\\$\\(\\s*' + LITERAL_BODY + '\\)|`\\s*' + LITERAL_BODY + '`', 'g')

function inlineLiteralSubstitutions(command: string): string {
  return command.replace(LITERAL_SUBST_RE, (_m, ...g: Array<string | undefined>) => g.slice(0, 6).find((x) => typeof x === 'string') ?? '')
}

/**
 * Walks the raw text once with bash's quoting rules. Joins line
 * continuations, turns unquoted newlines into `;`, drops comments and heredoc
 * bodies, and replaces every substitution with a placeholder word — recording
 * the substitution's inner text in `nested` (to be analyzed recursively) and
 * a DYNAMIC finding, except for the one statically known shape
 * `$(cat <<'EOF' … EOF)` (a quoted-delimiter heredoc has no expansion, so its
 * output is exactly the literal body).
 */
function prescan(src: string): Prescan {
  const dynamic: DynamicFinding[] = []
  const nested: Nested[] = []
  let out = ''
  let quote = ''
  let i = 0
  const heredocs: Array<{ delim: string; expand: boolean; stripTabs: boolean; n: number }> = []
  const bodies: HeredocBody[] = []
  const atWordStart = () => out === '' || /[\s;&|()<>]$/.test(out)
  const redefined = REDEFINED_RE.test(src)
  /** The word that stands for a substitution's output. `$(pwd)` is `$PWD`. */
  const outputWord = (inner: string): string => {
    const isPwd = !redefined && /^[ \t]*pwd[ \t]*$/.test(inner)
    nested.push({ text: inner, numbered: !isPwd })
    return isPwd ? '$PWD' : `__VELAR_SUBST@${nested.length - 1}__`
  }

  while (i < src.length) {
    const c = src[i]
    if (quote === "'") {
      out += c === '{' ? BRACE_MARK : c
      if (c === "'") quote = ''
      i++
      continue
    }
    if (c === '\\') {
      const n = src[i + 1] === '{' ? BRACE_MARK : src[i + 1]
      if (n === '\n') {
        i += 2
        continue
      }
      if (n === '\r' && src[i + 2] === '\n') {
        i += 3
        continue
      }
      out += c + (n ?? '')
      i += 2
      continue
    }
    if (c === '`') {
      const end = closingBacktick(src, i + 1)
      if (end < 0) {
        dynamic.push({ kind: 'unparseable' })
        break
      }
      const inner = unescapeBackticks(src.slice(i + 1, end))
      dynamic.push({ kind: 'backtick' })
      out += outputWord(inner)
      i = end + 1
      continue
    }
    if (c === '$' && src[i + 1] === '(') {
      if (src[i + 2] === '(') {
        // Arithmetic $(( … )): no command runs unless it nests a substitution.
        const end = matchParen(src, i + 1)
        if (end < 0) {
          dynamic.push({ kind: 'unparseable' })
          break
        }
        const inner = src.slice(i + 3, end - 1)
        if (/\$\(|`/.test(inner)) {
          dynamic.push({ kind: 'command-substitution' })
          const subs = heredocSubstitutions(inner)
          if (subs) for (const text of subs.inner) nested.push({ text })
          else dynamic.push({ kind: 'unparseable' })
        }
        out += '0'
        i = end + 1
        continue
      }
      const end = matchParen(src, i + 1)
      if (end < 0) {
        dynamic.push({ kind: 'unparseable' })
        break
      }
      const inner = src.slice(i + 2, end)
      const lit = staticHeredoc(inner)
      if (lit !== null) {
        // In single quotes also inside "…" (which ends before it and goes on after it): the word reader keeps the backslash of an escaped backtick.
        const plain = `'${lit.replace(/'/g, `'\\''`)}'`
        out += markBraces(quote === '"' ? `"${plain}"` : plain)
      } else {
        dynamic.push({ kind: 'command-substitution' })
        out += outputWord(inner)
      }
      i = end + 1
      continue
    }
    if (quote === '"') {
      out += c === '{' && src[i - 1] !== '$' ? BRACE_MARK : c
      if (c === '"') quote = ''
      i++
      continue
    }
    // ── unquoted ──
    if (c === '$' && src[i + 1] === "'") {
      // ANSI-C quoting is fully static: decode it exactly (\x72 → r) and
      // re-emit as a plain single-quoted word.
      const dec = decodeAnsiC(src, i + 2)
      if (!dec) {
        dynamic.push({ kind: 'unparseable' })
        break
      }
      out += "'" + dec.text.replaceAll('{', BRACE_MARK).replace(/'/g, "'\\''") + "'"
      i = dec.end
      continue
    }
    if (c === "'" || c === '"') {
      quote = c
      out += c
      i++
      continue
    }
    if ((c === '<' || c === '>') && src[i + 1] === '(') {
      const end = matchParen(src, i + 1)
      if (end < 0) {
        dynamic.push({ kind: 'unparseable' })
        break
      }
      dynamic.push({ kind: 'process-substitution' })
      nested.push({ text: src.slice(i + 2, end), piped: c === '>' })
      out += ' ' + SUBST_PLACEHOLDER + ' '
      i = end + 1
      continue
    }
    // A here-string is no heredoc: without this, its last two signs start one that never ends.
    if (c === '<' && src.startsWith('<<<', i)) {
      out += ' <<< '
      i += 3
      continue
    }
    if (c === '<' && src[i + 1] === '<') {
      const m = /^<<(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|\\?([A-Za-z_0-9.\-]+))/.exec(src.slice(i))
      if (!m) {
        dynamic.push({ kind: 'unparseable' })
        break
      }
      const quoted = m[2] !== undefined || m[3] !== undefined || m[0].includes('\\')
      const n = bodies.length
      bodies.push({ text: '', expandsSubst: false, expandsVar: false, start: 0, end: 0 })
      heredocs.push({ delim: m[2] ?? m[3] ?? m[4], expand: !quoted, stripTabs: m[1] === '-', n })
      out += ` < __VELAR_HEREDOC_${n}__ `
      i += m[0].length
      continue
    }
    if (c === '#' && atWordStart()) {
      while (i < src.length && src[i] !== '\n') i++
      continue
    }
    if (c === '\n' || (c === '\r' && src[i + 1] === '\n')) {
      i += c === '\r' ? 2 : 1
      out += ' ; '
      // Consume heredoc bodies that start after this newline.
      while (heredocs.length > 0) {
        const h = heredocs.shift()!
        let found = false
        const start = i
        let end = i
        const lines: string[] = []
        while (i <= src.length) {
          let eol = src.indexOf('\n', i)
          if (eol < 0) eol = src.length
          let line = src.slice(i, eol).replace(/\r$/, '')
          if (h.stripTabs) line = line.replace(/^\t+/, '')
          end = i
          i = eol + 1
          if (line === h.delim) {
            found = true
            break
          }
          lines.push(line)
          if (eol >= src.length) break
        }
        if (!found) {
          dynamic.push({ kind: 'unparseable' })
          return { cleaned: out, dynamic, nested, heredocs: bodies }
        }
        const text = lines.join('\n')
        const subs = h.expand ? heredocSubstitutions(text) : { inner: [], hasVar: false }
        if (!subs) {
          dynamic.push({ kind: 'unparseable' })
          return { cleaned: out, dynamic, nested, heredocs: bodies }
        }
        if (subs.inner.length > 0) dynamic.push({ kind: 'heredoc-expansion' })
        for (const t of subs.inner) nested.push({ text: t })
        bodies[h.n] = { text, expandsSubst: subs.inner.length > 0, expandsVar: subs.hasVar, start, end }
      }
      continue
    }
    const trim = !quote && c === '$' ? TRIM_WITH_SPACE.exec(src.slice(i, i + 200)) : null
    if (trim) {
      out += trim[0].replace(/ /g, SPACE_MARK)
      i += trim[0].length
      continue
    }
    out += c
    i++
  }
  if (quote) dynamic.push({ kind: 'unparseable' })
  if (heredocs.length > 0) dynamic.push({ kind: 'unparseable' })
  return { cleaned: out, dynamic, nested, heredocs: bodies }
}

// ── outputs whose nature is known ───────────────────────────────────────────

/** `npm pack --silent name@version` prints the name of the archive it just made. Without a version the project's own scripts run and print too. */
const NPM_PACK_RE = /^[ \t]*npm[ \t]+pack[ \t]+(?:--silent|-s)[ \t]+(?:@[\w.-]+\/)?[\w.-]+@[\w.${}^~\"'\u0001-]+(?:[ \t]+2>[ \t]*\/dev\/null)?[ \t]*$/
/** `mktemp` with options and a template, nothing else. `-u` only prints a name, so it does not count. */
const MKTEMP_RE = /^[ \t]*mktemp(?:[ \t]+(?!-[A-Za-z]*u|--dry-run)[\w./${}:"'=@%+-]+)*(?:[ \t]+2>[ \t]*\/dev\/null)?[ \t]*$/
const REPO_ROOT_RE = /^[ \t]*git[ \t]+rev-parse[ \t]+--show-toplevel(?:[ \t]+2>[ \t]*\/dev\/null)?[ \t]*$/
const TOOL_PREFIX_RE = /^[ \t]*(?:npm[ \t]+(?:bin|prefix)[ \t]+(?:-g|--global)|brew[ \t]+--prefix)[ \t]*$/
const AGENT_ENV_RE = /^[ \t]*(?:ssh-agent[ \t]+-s|fnm[ \t]+env)[ \t]*$/
/** One of these commands may not be the real one here, or is told to look elsewhere. */
const REDEFINED_RE =
  /(?:^|[\s;&|(){}])(?:mktemp|git|pwd|find|ls|npm|brew|fnm|ssh-agent|[ef]?grep|head|tail|sort|uniq|wc|cut|date|id|nproc|command|builtin)[ \t]*\([ \t]*\)|\bfunction[ \t]+(?:mktemp|git|pwd|find|ls|npm|brew|fnm|ssh-agent|[ef]?grep|head|tail|sort|uniq|wc|cut|date|id|nproc)\b|(?:^|[\s;&|(){}])alias[ \t]|\bhash[ \t]+-p\b|\bGIT_(?:DIR|WORK_TREE|CONFIG\w*)\b|core\.worktree|\bnpm_config_|\bHOMEBREW_/i
/** These say that something may be trusted, so they are dropped when the command could be another one. */
export const WHOLE_WORD_ORIGINS: ReadonlySet<WordOrigin> = new Set<WordOrigin>(['number', 'temp-path', 'temp-child', 'repo-root', 'project-files', 'tool-prefix', 'agent-env'])

/** What a substitution's output is. `inner` is its own analysis, `around` the text it stands in. */
function outputOrigin(text: string, inner: ShellAnalysis, around: string): WordOrigin {
  if (CURRENT_BRANCH_RE.test(text)) return 'branch-name'
  const known = MKTEMP_RE.test(text) ? 'temp-path' : NPM_PACK_RE.test(text) ? 'temp-child' : REPO_ROOT_RE.test(text) ? 'repo-root' : TOOL_PREFIX_RE.test(text) ? 'tool-prefix' : AGENT_ENV_RE.test(text) ? 'agent-env' : listingOrigin(inner.commands)
  if (!known) return 'substitution'
  if (!WHOLE_WORD_ORIGINS.has(known)) return known
  if (REDEFINED_RE.test(around)) return 'substitution'
  // A list of names is only that when nothing else on the inside could print or change something.
  return (known === 'project-files' || known === 'number') && (inner.dynamic.length > 0 || inner.redirectWrites.length > 0) ? 'substitution' : known
}

/** `exec > x.sh`, `command exec 3> x`. Not `pnpm exec tsc` or `docker exec`, where the word belongs to the tool. */
function runsExec(body: string[]): boolean {
  const at = body.findIndex((w) => !ASSIGNMENT_RE.test(w))
  return body[at] === 'exec' || ((body[at] === 'command' || body[at] === 'builtin' || body[at] === 'eval' || SUBST_RE.test(body[at] ?? '') || (body[at] ?? '').includes(VAR_MARK)) && body.includes('exec'))
}

const FOR_WORDS_RE = /(?:^|[\s;&|({])for[ \t]+([A-Za-z_]\w*)[ \t]+in((?:[ \t]+[\w./@:-]+){1,12})[ \t]*[;\n]\s*do\b/g

/** The text of a `$(…)` with each value of the loop variable it uses, when the loop names plain words and nothing else sets the variable. */
function perLoopValue(text: string, around: string): string[] | null {
  for (const m of around.matchAll(FOR_WORDS_RE)) {
    const uses = new RegExp(String.raw`\$(?:${m[1]}\b|\{${m[1]}\})`, 'g')
    if (!uses.test(text)) continue
    const set = around.match(new RegExp(String.raw`(?<![\w$.{])${m[1]}(?=\+?=|\[)|\b(?:for|read|select|unset|printf[ \t]+-v|mapfile|readarray)\b[^;&|\n]*\b${m[1]}\b|\$\{${m[1]}[^}\w]`, 'g'))?.length ?? 0
    return set === 1 ? m[2].trim().split(/[ \t]+/).map((v) => text.replace(uses, v)) : null
  }
  return null
}

/** Same for the PowerShell analyzer: `$(…)` in a line that may just as well run in Git Bash. */
export function outputOriginOf(text: string, around: string, depth: number): WordOrigin {
  const origin = outputOrigin(text, analyze(text, depth + 1), around)
  return origin === 'number' ? 'substitution' : origin
}

const SETTER_RE = /\b(?:read|mapfile|readarray|getopts|for|select|coproc|printf[ \t]+-v|(?:declare|local|typeset)[ \t]+-[A-Za-z]*n[A-Za-z]*|wait[ \t]+-[A-Za-z]*p|(?:set|new|clear)-variable|sv|nv)\b([^;&|\n]{0,400})/gi
const ASSIGNS_RE = /(?<![\w$])([A-Za-z_]\w*)(?=(?:\[[^\]\n]{0,64}\])?[ \t]*(?:[-+*/%&|^:]|<<|>>)?=(?!=)|\+\+|--|\}[<>])/g
const SOURCED_RE = /(?:^|[;&|({\n]|\b(?:do|then|else)\b)[ \t]*(?:source|\.)[ \t]+[^\s;]/g

/** The names that a text sets more than once, in any way, anywhere (a function or a trap may run later). */
export function changedVariables(text: string): (name: string) => boolean {
  let counts: Map<string, number> | undefined
  let first: Map<string, number>
  let lastSource = -1
  return (name) => {
    if (!counts) {
      counts = new Map()
      first = new Map()
      const add = (n: string, at: number, by = 1) => {
        counts!.set(n, (counts!.get(n) ?? 0) + by)
        if (!first.has(n)) first.set(n, at)
      }
      for (const m of text.matchAll(ASSIGNS_RE)) {
        const n = m[1]
        // `echo "TMP=$TMP"` repeats the value; it does not change it.
        const after = text.slice(m.index + n.length, m.index + 2 * n.length + 8)
        const same = new RegExp(`^=["']?\\$\\{?${n}\\}?["']?(?=[\\s;&|)]|$)`).test(after)
        if (!same) add(n, m.index)
      }
      for (const m of text.matchAll(SETTER_RE)) for (const w of m[1].matchAll(/(?<![\w$])[A-Za-z_]\w*(?![\w=])/g)) add(w[0], m.index, 2)
      for (const m of text.matchAll(SOURCED_RE)) lastSource = m.index
    }
    return (counts.get(name) ?? 0) > 1 || lastSource > (first!.get(name) ?? -1)
  }
}

/** Decodes the body of `$'…'` starting at `start` (just after the opening quote). */
export function decodeAnsiC(src: string, start: number): { text: string; end: number } | null {
  let text = ''
  const simple: Record<string, string> = { a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '\\': '\\', "'": "'", '"': '"', '?': '?' }
  for (let i = start; i < src.length; i++) {
    const c = src[i]
    if (c === "'") return { text, end: i + 1 }
    if (c !== '\\') {
      text += c
      continue
    }
    const n = src[i + 1]
    if (n === undefined) return null
    if (n in simple) {
      text += simple[n]
      i++
      continue
    }
    let m: RegExpExecArray | null
    if ((m = /^x([0-9A-Fa-f]{1,2})/.exec(src.slice(i + 1)))) {
      text += String.fromCharCode(parseInt(m[1], 16))
      i += m[0].length
      continue
    }
    if ((m = /^([0-7]{1,3})/.exec(src.slice(i + 1)))) {
      text += String.fromCharCode(parseInt(m[1], 8))
      i += m[0].length
      continue
    }
    if ((m = /^u([0-9A-Fa-f]{1,4})/.exec(src.slice(i + 1))) || (m = /^U([0-9A-Fa-f]{1,8})/.exec(src.slice(i + 1)))) {
      text += String.fromCodePoint(parseInt(m[1], 16))
      i += m[0].length
      continue
    }
    if ((m = /^c(.)/.exec(src.slice(i + 1)))) {
      text += String.fromCharCode(m[1].charCodeAt(0) & 0x1f)
      i += 2
      continue
    }
    text += '\\' + n
    i++
  }
  return null
}

/** Bash brace expansion, single level, comma lists only: `{rm,-rf,/}` → `rm -rf /`, `a{b,c}d` → `abd acd`. */
export function expandBraces(word: string): string[] {
  const m = /^(.*?)\{([^{}]*,[^{}]*)\}(.*)$/.exec(word)
  if (!m) return [word]
  return m[2].split(',').flatMap((part) => expandBraces(m[1] + part + m[3]))
}

/**
 * `${1%% *}`, `${x#* }`, `${x// /}`: cutting a value at a space, or taking
 * its spaces out. The tokenizer splits at that space, so it is marked until
 * the name has been read. Only the forms that remove text (or put in one of
 * `_`, `.`, `-`): `${x:-a b}` puts new words on the line and stays unreadable
 * (stopped).
 */
const TRIM_WITH_SPACE = /^\$\{\w{1,64}(?:(?:##?|%%?)[^{}$`'"\\\n]{0,64}|\/\/?[^{}$`'"\\\n/]{1,64}\/[_.-]?)\}/
const SPACE_MARK = '\u0003'
/** A `{` in quotes: bash does not expand `'{print $1, $2}'` or `"x{2,3}"`. The tokenizer drops the quotes, so it is marked until the word has been read. */
const BRACE_MARK = '\u0006'
const markBraces = (quoted: string): string => quoted.replace(/(?<!\$)\{/g, BRACE_MARK)
const unmarkBraces = (word: string): string => (word.includes(BRACE_MARK) ? word.replaceAll(BRACE_MARK, '{') : word)

type Token = { word: string; glob?: boolean } | { op: string }

function tokenize(text: string, dynamic: DynamicFinding[]): Token[] {
  let entries: ParseEntry[]
  try {
    entries = parse(text, (key: string) => (key === 'IFS' ? ({ op: '\u0002IFS' } as unknown as string) : key === '' ? '$' : VAR_MARK + unmarkBraces(key.replaceAll(SPACE_MARK, ' ')) + VAR_MARK))
  } catch {
    dynamic.push({ kind: 'unparseable' })
    return []
  }
  const out: Token[] = []
  for (const e of entries) {
    if (typeof e === 'string') {
      // shell-quote only reports * and ? as globs; [..] classes are treated as
      // glob candidates too (expanding a quoted literal by mistake can only
      // make the verdict stricter).
      for (const w of expandBraces(e).map(unmarkBraces)) out.push({ word: w, glob: /\[[^\]]+\]/.test(w) && !w.includes(VAR_MARK) })
    } else if ('comment' in e) {
      continue
    } else if ('op' in e && e.op === 'glob') {
      out.push({ word: unmarkBraces((e as { pattern: string }).pattern), glob: true })
    } else if ('op' in e && (e.op as string) === '\u0002IFS') {
      // Default IFS (space/tab/newline) unquoted = a field separator.
      continue
    } else if ('op' in e) {
      out.push({ op: e.op })
    }
  }
  return out
}

const ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?\+?=/

/** What unwrap() took off that matters later. */
interface Wrappers {
  /** xargs */
  used: boolean
  replace?: string
  /** `env -C dir`, `sudo -D dir`: the folders to move to, in order. */
  folders?: string[]
}

/** Strips VAR=x prefixes, shell keywords and wrappers (sudo, env, nohup, xargs, …) to reach the real command. */
export function unwrap(words: string[], dynamic: DynamicFinding[], xargs: Wrappers): string[] {
  let w = [...words]
  for (let guard = 0; guard < 16 && w.length > 0; guard++) {
    if (ASSIGNMENT_RE.test(w[0])) {
      // `IFS=, read -r a b`: only for that `read`, which splits its input with it.
      if (/^IFS\+?=/.test(w[0]) && w[1] !== 'read') dynamic.push({ kind: 'ifs-reassigned' })
      w = w.slice(1)
      continue
    }
    // `case WORD in PATTERN` and `[[ … ]]` hold data, not a command name.
    if (w[0] === 'case') return []
    if (w[0] === '[[') return w
    if (SHELL_KEYWORDS.has(w[0])) {
      w = w.slice(1)
      continue
    }
    const name = commandBasename(w[0])
    const skipFlags = (start: number, withValue: Set<string>): number => {
      let k = start
      while (k < w.length && w[k].startsWith('-') && w[k] !== '-' ) {
        if (w[k] === '--') return k + 1
        if (withValue.has(w[k])) k++
        k++
      }
      return k
    }
    const moves = (options: string[], short: string) => {
      for (const [k, x] of options.entries()) {
        const m = x === short || x === '--chdir' ? [options[k + 1] ?? ''] : x.startsWith('--chdir=') ? [x.slice('--chdir='.length)] : x.startsWith(short) ? [x.slice(short.length)] : []
        if (m.length > 0) (xargs.folders ??= []).push(...m)
      }
    }
    if (name === 'sudo' || name === 'doas') {
      const k = skipFlags(1, new Set(['-u', '-g', '-U', '-C', '-p', '-r', '-t', '-h', '-D', '-T', '--chdir', '--user', '--group']))
      if (name === 'sudo') moves(w.slice(1, k), '-D')
      w = w.slice(k)
      continue
    }
    if (name === 'env') {
      if (w.some((x) => x === '-S' || x.startsWith('--split-string'))) dynamic.push({ kind: 'interpreter-string-dynamic' })
      let k = skipFlags(1, new Set(['-u', '-C', '--unset', '--chdir']))
      moves(w.slice(1, k), '-C')
      while (k < w.length && ASSIGNMENT_RE.test(w[k])) {
        if (/^IFS\+?=/.test(w[k])) dynamic.push({ kind: 'ifs-reassigned' })
        k++
      }
      w = w.slice(k)
      continue
    }
    if (['nohup', 'time', 'builtin', 'command', 'nice', 'ionice', 'stdbuf', 'setsid', 'chrt', 'taskset'].includes(name)) {
      if (name === 'command' && (w[1] === '-v' || w[1] === '-V')) return w
      w = w.slice(skipFlags(1, new Set(['-n', '-c', '-p', '-o', '-e', '-i'])))
      continue
    }
    if (name === 'exec') {
      w = w.slice(skipFlags(1, new Set(['-a'])))
      continue
    }
    if (name === 'timeout') {
      const k = skipFlags(1, new Set(['-s', '-k', '--signal', '--kill-after']))
      w = w.slice(k + 1)
      continue
    }
    if (name === 'flock') {
      // `flock file command …`, `flock file -c 'command'`, `flock 9` (no command)
      const k = skipFlags(1, new Set(['-w', '--wait', '--timeout', '-E', '--conflict-exit-code']))
      const rest = w.slice(k + 1)
      if (rest.length === 0) return w
      w = rest[0] === '-c' || rest[0] === '--command' ? ['sh', '-c', ...rest.slice(1)] : rest
      continue
    }
    if (name === 'xargs') {
      xargs.used = true
      const k = skipFlags(1, new Set(['-I', '-n', '-P', '-L', '-d', '-E', '-s', '-a', '--arg-file', '--delimiter', '--max-args', '--max-procs']))
      const ri = w.slice(0, k).findIndex((x) => /^-[Ii]/.test(x) || /^--replace(?:=|$)/.test(x))
      if (ri > 0) xargs.replace = w[ri] === '-I' ? w[ri + 1] : w[ri].replace(/^(?:-[Ii]|--replace=?)/, '') || '{}'
      w = w.slice(k)
      continue
    }
    return w
  }
  return w
}

function hasVar(word: string): boolean {
  return word.includes(VAR_MARK)
}

function showVars(word: string): string {
  return word.replace(/\u0001([^\u0001]*)\u0001/g, (_m, k: string) => '$' + k)
}

const cache = new Map<string, ShellAnalysis>()

/**
 * Analyzes one bash command line. Pure and cached; never throws. See the
 * module comment for what counts as dynamic.
 */
export function analyzeShellCommand(command: string): ShellAnalysis {
  return analyzeShellCommandWith(command, {})
}

/** Same as analyzeShellCommand, with hook-time options (glob expansion in the working folder). Not cached when a glob expander is given. */
export function analyzeShellCommandWith(command: string, opts: AnalyzeOptions, dir?: string | null): ShellAnalysis {
  const cacheable = !opts.expandGlob && !opts.depth && dir === undefined
  const key = (opts.psTolerant ? 'P' : 'B') + command
  if (cacheable) {
    const hit = cache.get(key)
    if (hit) return hit
  }
  const result = analyze(command, opts.depth ?? 0, opts, { dir })
  if (cacheable) {
    if (cache.size > 128) cache.clear()
    cache.set(key, result)
  }
  return result
}

/** Bash parameter expansion for the forms that are static once the variable is known. null = unknown. */
function expandParam(key: string, vars: Map<string, string | null>): string | null {
  const known = (n: string): string | null | undefined => (vars.has(n) ? vars.get(n) ?? null : undefined)
  let m: RegExpExecArray | null
  if ((m = /^#([A-Za-z_]\w*)$/.exec(key))) {
    const v = known(m[1])
    return typeof v === 'string' ? String(v.length) : null
  }
  if ((m = /^([A-Za-z_]\w*)$/.exec(key))) {
    const v = known(m[1])
    return typeof v === 'string' ? v : null
  }
  if ((m = /^([A-Za-z_]\w*):\s*(\(?\s*-?\d+\s*\)?)(?::\s*(\(?\s*-?\d+\s*\)?))?$/.exec(key))) {
    const v = known(m[1])
    if (typeof v !== 'string') return null
    const num = (x: string) => Number(x.replace(/[()\s]/g, ''))
    let off = num(m[2])
    if (off < 0) off = Math.max(0, v.length + off)
    if (m[3] === undefined) return v.slice(off)
    const len = num(m[3])
    return len < 0 ? v.slice(off, Math.max(off, v.length + len)) : v.slice(off, off + len)
  }
  if ((m = /^([A-Za-z_]\w*)(:?)([-=+?])(.*)$/.exec(key))) {
    const v = known(m[1])
    if (v === undefined || v === null) return null
    const set = m[2] === ':' ? v !== '' : true
    if (m[3] === '+') return set ? m[4] : ''
    return set ? v : m[3] === '?' ? null : m[4]
  }
  if ((m = /^([A-Za-z_]\w*)(\/\/?)([^/]*)\/?(.*)$/.exec(key))) {
    const v = known(m[1])
    if (typeof v !== 'string' || /[*?[]/.test(m[3])) return null
    return m[2] === '//' ? v.split(m[3]).join(m[4]) : v.replace(m[3], m[4])
  }
  return null
}

function resolveVars(word: string, vars: Map<string, string | null>): { word: string; substituted: boolean } {
  let substituted = false
  const out = word.replace(/\u0001([^\u0001]*)\u0001/g, (all, key: string) => {
    const v = expandParam(key, vars)
    if (v === null) return all
    substituted = true
    return v
  })
  return { word: out, substituted }
}

/** The variable a `${…}` expression reads (`X:0:2`, `X%/*`, `#X`, `X[@]` → X; `$`, `!` … as they are). */
function varName(key: string): string {
  return /^[#!]?([A-Za-z_]\w*)/.exec(key)?.[1] ?? key
}

/** A fixed path under a folder: no `..`, no wildcard, nothing else unknown. */
const PLAIN_CHILD_RE = /^(?:\/(?!\.{1,2}(?:\/|$))[\w@%+=:,.-]+)+$/

/** Where a word comes from, given what earlier assignments on the line were. */
function originOf(word: string, assigned: Map<string, WordOrigin>): WordOrigin {
  if (!word.includes('__VELAR_SUBST') && !word.includes(VAR_MARK)) return 'fixed'
  const found = new Set<WordOrigin>()
  let whole = false
  let rest = word
  for (const m of word.matchAll(/__VELAR_SUBST(?:_[A-Z]+)?__/g)) {
    found.add(ORIGIN_OF.get(m[0]) ?? 'substitution')
    whole ||= m[0] === word
    if (m.index === 0) rest = word.slice(m[0].length)
  }
  for (const m of word.matchAll(/\u0001([^\u0001]*)\u0001/g)) {
    const name = varName(m[1])
    const from = assigned.get(name)
    // `${T%/*}` is no longer what T held.
    if (from) found.add(m[1] === name || !WHOLE_WORD_ORIGINS.has(from) ? from : 'substitution')
    else if (!(m[1] === name && (NUMERIC_VARS.has(name) || FOLDER_VARS.has(name)))) found.add('variable')
    whole ||= m[0] === word
    if (m.index === 0) rest = word.slice(m[0].length)
  }
  // A number cannot be a path, an option or a command, whatever stands around it.
  found.delete('number')
  if (found.size === 0) return 'fixed'
  for (const o of ['secret-files', 'home-files', 'substitution', 'variable'] as const) if (found.has(o)) return o
  const [only] = found
  if (whole || (found.size === 1 && only === 'branch-name')) return only
  if (found.size === 1 && (only === 'temp-path' || only === 'temp-child') && PLAIN_CHILD_RE.test(rest)) return 'temp-child'
  return 'substitution'
}

/** `PATH="$(npm bin -g):$PATH"`: the only outputs in the value are folders of known tools. */
function addsToolFolders(value: string, assigned: Map<string, WordOrigin>): boolean {
  return value.split(':').every((part) => {
    const from = originOf(part, assigned)
    if (!isOutputOrigin(from) || from === 'tool-prefix') return true
    const [head, ...tail] = part.split('/')
    return originOf(head, assigned) === 'tool-prefix' && PLAIN_CHILD_RE.test('/' + tail.join('/'))
  })
}

/** `cd "$(git rev-parse --show-toplevel)"`, `cd "$ROOT/packages/cli"`: the project's root, or a fixed folder under it. null = not that. */
function rootFolder(target: string, assigned: Map<string, WordOrigin>): string | null {
  const [head, ...tail] = target.split('/')
  if (originOf(head, assigned) !== 'repo-root') return null
  if (tail.length === 0) return REPO_ROOT_DIR
  return PLAIN_CHILD_RE.test('/' + tail.join('/')) ? REPO_ROOT_DIR + '/' + tail.join('/') : null
}

/** The folder after `cd target`, as text. null = not known. */
export function joinDir(dir: string | null | undefined, target: string): string | null {
  // `cd "$(pwd)"` stays where the line is.
  if (dir !== undefined && /^\$PWD(?![\w])/.test(target)) return dir === null ? null : dir + target.slice(4)
  if (/^(?:[\\/~]|[A-Za-z]:|\$(?:HOME|PWD|VELAR_REPO_ROOT)\b)/.test(target)) return target
  if (dir === null) return null
  return (dir ?? '.') + '/' + target
}

/** The folder `inner` of a substitution, seen from a line that is in `dir`. The root of the repository is this project's only from inside it. */
const inFolder = (dir: string | null | undefined, inner: string): string | null =>
  inner === REPO_ROOT_DIR || inner.startsWith(REPO_ROOT_DIR + '/') ? (insideProject(dir) ? inner : null) : joinDir(dir, inner)

const DECODE_FLAG_RE = /^(?:-[A-Za-z]*[dD]|--decode)$/
/** Escapes that spell a printable character (`\x72`, `\162`). Control characters (`\033[31m`) are formatting. */
const ESCAPED_BYTES_RE = /\\(?:x[2-7][0-9A-Fa-f]|0?(?:0[4-7]|1[0-7])[0-7]|u00[2-7][0-9A-Fa-f])/

/** A command whose output is a decoded form of its input: inside `$(…)`, the value is hidden on purpose or a secret. */
function decodes(c: ShellCommand): boolean {
  const a = c.argv.slice(1)
  if (['base64', 'base32', 'basenc'].includes(c.name)) return a.some((x) => DECODE_FLAG_RE.test(x))
  if (c.name === 'openssl') return a.includes('-d')
  if (c.name === 'xxd') return a.some((x) => /^-[A-Za-z]*r/.test(x))
  if (c.name === 'uudecode' || c.name === 'rev') return true
  if (c.name === 'printf' || c.name === 'echo') return a.some((x) => ESCAPED_BYTES_RE.test(x))
  return false
}

function quoteForPs(a: string): string {
  return /^-[A-Za-z]/.test(a) ? a : "'" + a.replace(/'/g, "''") + "'"
}

/** What a nested piece of the same line inherits from the text around it. */
interface Inherited {
  /** What the line around it set PATH to for it. */
  path?: PathState
  /** Its first command reads another command's output on stdin. */
  piped?: boolean
  dir?: string | null
  vars?: Map<string, string | null>
  assigned?: Map<string, WordOrigin>
  /** ShellCommand.places of the command that starts it. */
  places?: Record<string, string>
}

/** `git rev-parse --show-toplevel` prints the root of this project: no `cd` before it, or one that stayed inside. */
export const insideProject = (dir: string | null | undefined): boolean =>
  dir === undefined || (typeof dir === 'string' && (dir === REPO_ROOT_DIR || dir.startsWith(REPO_ROOT_DIR + '/') || !/^(?:[\\/~$]|[A-Za-z]:)/.test(dir)) && !/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(dir))

type SegItem = { kind: 'word'; word: string; glob: boolean } | { kind: 'redirect'; op: string; target?: string }
interface Segment {
  items: SegItem[]
  endOp: string
  /** One value of a loop variable put in place: the pipeline position to restore. */
  at?: number
  /** Not the first of those values: the words that open a block have been counted. */
  again?: boolean
}

/** `function f { …` read as `f() { …`. */
function functionAsWritten(seg: Segment): Segment[] {
  const [first, name, open] = seg.items
  if (first?.kind !== 'word' || first.word !== 'function' || name?.kind !== 'word' || (open === undefined ? seg.endOp !== ';' : open.kind !== 'word' || open.word !== '{')) return [seg]
  return [{ ...seg, items: [name], endOp: '(' }, { ...seg, items: [], endOp: ')' }, { ...seg, items: seg.items.slice(2) }]
}

function analyze(command: string, depth: number, opts: AnalyzeOptions = {}, inherited: Inherited = {}): ShellAnalysis {
  const dynamic: DynamicFinding[] = []
  const commands: ShellCommand[] = []
  const inlineCode: InlineCode[] = []
  const extraNormalized: string[] = []
  const extraWithoutData: string[] = []
  let hasData = false
  const data: string[] = []
  const heredocs: ReadHeredoc[] = []
  const redirectWrites: string[] = []
  const otherWrites: string[] = []
  const own: OwnCommand[] = []
  const steps: LineStep[] = []
  const groupWrites: string[] = []
  let redirected = false
  if (command.length > MAX_LEN || depth > MAX_DEPTH) {
    return { commands, normalized: command, dynamic: [{ kind: 'unparseable' }], inlineCode, redirectWrites: [] }
  }

  const pre = prescan(command)
  dynamic.push(...pre.dynamic)
  const fileWrites: FileWrite[] = []
  // PATH as the line has set it so far, and every value it had.
  let pathState = inherited.path
  const pathStates: PathState[] = pathState ? [pathState] : []
  const merge = (inner: ShellAnalysis, sameLine = false) => {
    commands.push(...inner.commands)
    dynamic.push(...inner.dynamic)
    inlineCode.push(...inner.inlineCode)
    extraNormalized.push(inner.normalized)
    extraWithoutData.push(inner.withoutData ?? inner.normalized)
    if (inner.withoutData !== undefined) hasData = true
    if (inner.data) data.push(...inner.data)
    if (inner.steps) steps.push(...inner.steps)
    if (inner.groupWrites) groupWrites.push(...inner.groupWrites)
    redirectWrites.push(...inner.redirectWrites)
    fileWrites.push(...(inner.fileWrites ?? []))
    otherWrites.push(...((sameLine ? inner.otherWrites : inner.redirectWrites) ?? []))
  }
  let decoded = false
  const outputs: WordOrigin[] = []
  for (const n of pre.nested) {
    let inner = analyze(n.text, depth + 1, opts, { piped: n.piped })
    if (inner.dynamic.length > 0 && inner.dynamic.every((d) => d.kind === 'interpreter-string-dynamic')) {
      // `for p in a b; do echo "$(node -p "require('./$p/package.json').name")"; done`: read it once for each value.
      const each = perLoopValue(n.text, command)?.map((text) => analyze(text, depth + 1, opts, { piped: n.piped }))
      if (each?.every((x) => x.dynamic.length === 0)) {
        for (const x of each.slice(1)) merge(x)
        inner = each[0]
      }
    }
    if (inner.commands.some(decodes)) decoded = true
    for (const c of inner.commands) c.captured ??= n.text
    outputs.push(n.numbered ? outputOrigin(n.text, inner, command) : 'substitution')
    merge(inner)
  }
  const changed = changedVariables(command)
  if (decoded) dynamic.push({ kind: 'decoded-value' })
  const nestedCount = commands.length
  const nestedWrites = fileWrites.length
  const literal = inlineLiteralSubstitutions(command)
  if (literal !== command) merge(analyze(literal, depth + 1, opts, inherited), true)

  const cleaned = pre.cleaned.replace(NUMBERED_RE, (_m, n: string) => PLACEHOLDER_OF.get(outputs[Number(n)]) ?? SUBST_PLACEHOLDER)
  const tokens = tokenize(cleaned, dynamic)

  // Split into simple commands; remember the operator that ended each one.
  // `words` = argv (redirections removed); `display` keeps them for the
  // normalized text, so text rules that look at `>> .gitignore` etc. still see them.
  const segments: Segment[] = []
  let cur: SegItem[] = []
  for (let t = 0; t < tokens.length; t++) {
    const tok = tokens[t]
    if ('op' in tok) {
      if (REDIRECT_OPS.has(tok.op)) {
        const target = tokens[t + 1]
        cur.push({ kind: 'redirect', op: tok.op, target: target && 'word' in target ? target.word : undefined })
        t++ // the redirect target is not an argument
        continue
      }
      // `name (` is a bash syntax error (nothing runs) — except `a=(…)`, `f()` and a subshell after a keyword (`do (…)`, `time (…)`).
      if (tok.op === '(' && cur.some((x) => x.kind === 'word')) {
        const last = [...cur].reverse().find((x) => x.kind === 'word') as { word: string } | undefined
        const nx = tokens[t + 1]
        if (last && !last.word.endsWith('=') && !BEFORE_SUBSHELL.has(last.word) && !(nx && 'op' in nx && nx.op === ')')) dynamic.push({ kind: 'unparseable' })
      }
      segments.push({ items: cur, endOp: tok.op })
      cur = []
      continue
    }
    // A file-descriptor number right before a redirect (`2>&1`) is not an argument.
    const next = tokens[t + 1]
    if (/^\d+$/.test(tok.word) && next && 'op' in next && REDIRECT_OPS.has(next.op)) continue
    cur.push({ kind: 'word', word: tok.word, glob: !!tok.glob })
  }
  segments.push({ items: cur, endOp: '' })

  // `if` / `while` / `for` without `then` / `do` is a bash syntax error.
  const firstWords = segments.map((sg) => (sg.items.find((x) => x.kind === 'word') as { word: string } | undefined)?.word)
  const lastOf: Record<string, number> = {}
  segments.forEach((sg, k) => {
    for (const x of sg.items) if (x.kind === 'word' && (x.word === 'then' || x.word === 'do')) lastOf[x.word] = k
  })
  for (let k = 0; k < firstWords.length; k++) {
    const w = firstWords[k]
    const need = w === 'if' || w === 'elif' ? 'then' : w === 'while' || w === 'until' || w === 'for' || w === 'select' ? 'do' : null
    if (need && (lastOf[need] ?? -1) < k) {
      if (!/\n/.test(command)) dynamic.push({ kind: 'unparseable' })
    }
  }

  // Variables assigned earlier in this same command line (`a=.en; cat ${a}v`).
  // null = assigned, but to something not statically known.
  const vars = new Map<string, string | null>(inherited.vars)
  // For the unknown ones: did the value come from another command's output?
  const assigned = new Map<string, WordOrigin>(inherited.assigned)
  // `for d in dist build`: every value the loop variable takes, when all are on the line.
  const loopValues = new Map<string, string[]>()
  const assign = (name: string, value: string | null, origin: WordOrigin) => {
    vars.set(name, value)
    loopValues.delete(name)
    // What is trusted about the value holds only while nothing else on the line sets the variable.
    if (WHOLE_WORD_ORIGINS.has(origin) && (changed(name) || (origin === 'repo-root' && !insideProject(dir)))) origin = 'substitution'
    if (value === null && origin !== 'fixed') assigned.set(name, origin)
    else assigned.delete(name)
  }
  // After `cd`/`pushd` the working folder is no longer the one we can list: stop expanding.
  let cwdChanged = false
  let dir = inherited.dir
  let moves = 0
  /** The line has just written `f(` / `f()`. */
  let opened = false
  let defines = false
  /** What traps and functions run, and how often the line had moved when they were written. */
  const later: Array<{ commands: ShellCommand[]; moves: number }> = []
  const movedTo: Array<string | null> = inherited.dir === undefined ? [] : [inherited.dir]
  const dirStack: Array<string | null | undefined> = []
  // `( … )` and `{ …; }`: every command inside reads the group's stdin, and a `cd` inside `( )` ends with it.
  const groups: Array<{ dir: string | null | undefined; path: PathState | undefined; stdin: number; brace: boolean; body?: { from: number; moves: number }; blocks?: number }> = []
  // `… | while true; do sh; done`: every command of the block reads what comes through the pipe.
  const blocks: number[] = []
  let afterGroup = false
  const groupStdin = () => {
    const group = groups[groups.length - 1]
    if (blocks.length > (group?.blocks ?? 0)) return blocks[blocks.length - 1]
    return group ? group.stdin : inherited.piped ? 1 : 0
  }
  // Inside `[[ … ]]`, `&&` and `||` join conditions, not commands.
  let inCondition = false
  // The variable of an array literal being read (`a=(…)`): its words are data.
  let arrayName: string | undefined
  // Between `case x in` / `;;` and `)` stands a pattern, not a command.
  let casePattern = false

  const normalizedParts: string[] = []
  const partsWithoutData: string[] = []
  // The commands of the pipeline being read, for the command that is fed by it.
  let stages: ShellCommand[] = []
  let pipelineIndex = inherited.piped ? 1 : 0
  let loopJudgements = 0
  // Taken from the end: shift() on a long array makes a 60 KB line take seconds.
  const queue = segments.flatMap(functionAsWritten).reverse()
  while (queue.length > 0) {
    const seg = queue.pop()!
    if (seg.at !== undefined) pipelineIndex = seg.at
    // A loop variable whose values are all on the line: judge the command once per value.
    const loopVar = [...loopValues.keys()].find((v) => {
      const mark = VAR_MARK + v + VAR_MARK
      return seg.items.some((it) => (it.kind === 'word' ? it.word : it.target ?? '').includes(mark))
    })
    const onlyAssigns = seg.items.every((it) => it.kind === 'word' && (ASSIGNMENT_RE.test(it.word) || SHELL_KEYWORDS.has(it.word)))
    if (loopVar !== undefined && !onlyAssigns && loopJudgements < MAX_LOOP_JUDGEMENTS) {
      const mark = VAR_MARK + loopVar + VAR_MARK
      const values = loopValues.get(loopVar)!
      loopJudgements += values.length
      queue.push(
        ...values.map((v, n): Segment => ({
          items: seg.items.map((it) => (it.kind === 'word' ? { ...it, word: it.word.split(mark).join(v), glob: it.glob || (it.word.includes(mark) && /[*?[]/.test(v)) } : { ...it, target: it.target?.split(mark).join(v) })),
          endOp: n === values.length - 1 ? seg.endOp : ';',
          at: pipelineIndex,
          again: n > 0,
        })).reverse(),
      )
      continue
    }
    // Resolve variables, split substituted values, expand globs.
    if (pipelineIndex === 0) stages = []
    const words: string[] = []
    // The words that are wildcards and were not replaced by names of the folder.
    const wildWords = new Set<number>()
    /** Where a value that became several words begins, and the value: in double quotes it is one word. */
    const wholeWords = new Map<number, string>()
    const display: string[] = []
    // display[wordAt[k]] shows words[k].
    const wordAt: number[] = []
    let emptyingRedirect = false
    // What the command reads on stdin when it is written right here: a heredoc body or a here-string.
    let stdinText: string | undefined
    // That text is not fixed: another command's output or an unknown variable is put into it first.
    let stdinDynamic = false
    let stdinFromOutput = false
    let stdinFile: string | undefined
    let heredoc: HeredocBody | undefined
    const targets: string[] = []
    let otherOutput = false
    let redirects = false
    for (const it of seg.items) {
      if (it.kind === 'redirect' && it.op === '<' && it.target !== undefined && HEREDOC_PLACEHOLDER_RE.test(it.target)) {
        const body = pre.heredocs[Number(HEREDOC_PLACEHOLDER_RE.exec(it.target)![1])]
        stdinText = body?.text ?? ''
        heredoc = body
        stdinDynamic = !body || body.expandsSubst || body.expandsVar
        continue
      }
      if (it.kind === 'redirect' && it.op === '<<<' && it.target !== undefined) {
        const w = resolveVars(it.target, vars).word
        stdinText = showVars(w)
        stdinDynamic = originOf(w, assigned) !== 'fixed'
        stdinFromOutput = SUBST_RE.test(it.target)
      }
      // `bash < <(…)`, `bash < "$(…)"`: the program is another command's output.
      if (it.kind === 'redirect' && it.op === '<' && it.target !== undefined && SUBST_RE.test(it.target)) {
        stdinText = ''
        stdinDynamic = true
        stdinFromOutput = true
      }
      if (it.kind === 'redirect') {
        const tgt = it.target === undefined ? undefined : showVars(resolveVars(it.target, vars).word)
        if (WRITE_REDIRECTS.has(it.op)) {
          redirects = true
          if (tgt === undefined || it.op === '<>' || (it.op === '>&' && /^(?:\d+-?|-)$/.test(tgt) && !/^[12-]$/.test(tgt))) otherOutput = true
        }
        if (it.op === '<' && !stdinFromOutput) stdinFile = tgt
        if (tgt !== undefined && WRITE_REDIRECTS.has(it.op) && !/^(?:\d+-?|-)$/.test(tgt)) {
          redirectWrites.push(tgt)
          fileWrites.push({ path: tgt, dir })
          targets.push(tgt)
        }
        if (it.target !== undefined && (it.op === '>' || it.op === '>|')) {
          const from = originOf(resolveVars(it.target, vars).word, assigned)
          emptyingRedirect = isOutputOrigin(from) && from !== 'temp-path' && from !== 'temp-child'
        }
        display.push(it.op + (tgt !== undefined ? ' ' + tgt : ''))
        continue
      }
      const res = resolveVars(it.word, vars)
      // `"DROP DATABASE $DB"`: a blank in the word itself means that it stood in quotes, and stays one word.
      const parts = res.substituted && /\s/.test(res.word) && !/\s/.test(it.word) && !ASSIGNMENT_RE.test(it.word) ? res.word.split(/\s+/).filter(Boolean) : [res.word]
      if (parts.length > 1) wholeWords.set(words.length, res.word)
      for (const part of parts) {
        const isGlob = (it.glob || (res.substituted && /[*?]/.test(part))) && !hasVar(part)
        // The pattern itself is kept next to its matches (`rm -rf *` must still look like `rm -rf *`).
        const expanded = isGlob && words.length > 0 && opts.expandGlob && !cwdChanged ? opts.expandGlob(part) : null
        // `$dir/.e*`: the name is a wildcard, whatever the folder is.
        if (/[*?[]/.test(part) && !expanded?.length && (it.glob || res.substituted || /\[[^\]]+\]/.test(baseOf(part))) && !hasVar(baseOf(part))) wildWords.add(words.length)
        for (const w of expanded && expanded.length > 0 ? [part, ...expanded.filter((x) => x !== part)] : [part]) {
          words.push(w)
          wordAt.push(display.length)
          display.push(showVars(w))
        }
      }
    }
    if (!heredoc) otherWrites.push(...targets)
    // `PATH="$(…)"`, `export LD_PRELOAD=$(…)`, `env GIT_SSH_COMMAND="$(…)" git fetch`: see PROGRAM_VARIABLE_RE.
    for (const w of words) {
      const m = /^([A-Za-z_]\w*)\+?=([\s\S]*)$/.exec(w)
      if (!m || !setsProgram(m[1])) continue
      if (COMPILER_VARIABLE_RE.test(m[1]) && words.every((x) => ASSIGNMENT_RE.test(x) || LEADING_KEYWORDS.has(x)) && !MAY_BUILD_RE.test(command)) continue
      if (isOutputOrigin(originOf(m[2], assigned)) && !(m[1] === 'PATH' && addsToolFolders(m[2], assigned))) dynamic.push({ kind: 'program-variable' })
    }
    // A segment made only of assignments sets shell variables for later segments.
    const lead = words.findIndex((w) => !LEADING_KEYWORDS.has(w))
    const body = lead < 0 ? [] : words.slice(lead)
    // `PATH=…` and `export PATH=…` hold for the rest of the line; `PATH=… command` for that command (below).
    const first = body.findIndex((w, k) => !ASSIGNMENT_RE.test(w) && !['command', 'builtin', 'time'].includes(w) && !(/^-(?:p|-)$/.test(w) && k > 0))
    if (first < 0 || SETS_VARIABLES.has(body[first])) {
      for (const w of body) {
        const m = PATH_SETTING_RE.exec(w)
        if (m) pathStates.push((pathState = pathAfter(m[2], m[1] !== '', pathState, dir)))
      }
    } else if ((body[first] === 'for' && body[first + 1] === 'PATH') || (body[first] === 'read' && body.includes('PATH', first)) || (body[first] === 'printf' && body[first + 1] === '-v' && body[first + 2] === 'PATH')) {
      pathStates.push((pathState = UNCLEAR_PATH))
    }
    if (body.length > 0 && body.every((w) => ASSIGNMENT_RE.test(w))) {
      for (const w of body) {
        const m = /^([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]]*\])?(\+?)=([\s\S]*)$/.exec(w)
        if (!m) continue
        const val = m[3]
        const known = !hasVar(val) && !SUBST_RE.test(val)
        const prev = vars.get(m[1])
        const from = originOf(val, assigned)
        const earlier = m[2] === '+' ? assigned.get(m[1]) : undefined
        const before = earlier && WHOLE_WORD_ORIGINS.has(earlier) ? 'substitution' : earlier
        assign(m[1], known ? (m[2] === '+' ? (typeof prev === 'string' ? prev + val : null) : val) : null, before ?? (from === 'fixed' && !known ? 'variable' : from))
      }
    } else if (body.length > 1 && SETS_VARIABLES.has(body[0])) {
      for (const w of body.slice(1)) {
        const m = /^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/.exec(w)
        if (m) assign(m[1], !hasVar(m[2]) && !SUBST_RE.test(m[2]) ? m[2] : null, originOf(m[2], assigned))
      }
    } else if (body.includes('read') || body[0] === 'mapfile' || body[0] === 'readarray') {
      // `IFS= read -r x` too.
      const list = pipelineIndex > 0 ? listingOf(stages) : null
      const from: WordOrigin = list?.secret ? 'secret-files' : list?.homeEntries ? 'home-files' : 'substitution'
      for (const w of body.slice(body.includes('read') ? body.indexOf('read') + 1 : 1)) if (/^[A-Za-z_]\w*$/.test(w)) assign(w, null, from)
    } else if (body[0] === 'for' && body[2] === 'in' && /^[A-Za-z_]\w*$/.test(body[1] ?? '')) {
      const items = body.slice(3)
      const from = items.map((w) => originOf(w, assigned)).find((o) => o !== 'fixed')
      assign(body[1], null, from ?? 'variable')
      if (!from && items.length > 0 && items.length <= MAX_LOOP_VALUES && !items.some(hasVar)) loopValues.set(body[1], items)
    }
    if (targets.length > 0 && ((afterGroup && words.length === 0) || body[0] === 'exec' || /^(?:\}|done|fi|esac)$/.test(words[0] ?? ''))) groupWrites.push(...targets)
    const functionBody = defines ? { from: commands.length, moves } : undefined
    if (functionBody || runsExec(body) || words.includes('coproc') || ((redirects || seg.endOp === '|' || seg.endOp === '|&') && ((afterGroup && words.length === 0) || /^(?:\}|done|fi|esac)$/.test(words[0] ?? '')))) redirected = true
    for (const w of words) {
      if (OPENS_BLOCK.has(w) && !seg.again) blocks.push(pipelineIndex)
      if (!LEADING_KEYWORDS.has(w) && w !== 'time') break
    }
    if (words[0] === '{') groups.push({ dir, path: pathState, stdin: pipelineIndex, brace: true, body: functionBody, blocks: blocks.length })
    // `f()`: the body comes next, also on the next line.
    defines = seg.endOp === ')' ? words.length === 0 && opened : defines && words.length === 0 && seg.endOp === ';'
    opened = seg.endOp === '(' && words.length === (words[0] === 'function' ? 2 : 1)
    if (display.length > 0) normalizedParts.push(display.join(' '))
    partsWithoutData.push(display.join(' '))
    // `> "$(…)"`, `: > "$f"`, `cat /dev/null > "$f"`: empties a file that the text does not name.
    // `( … ) > "$f"`, `{ …; } > "$f"`, `done > "$f"` write what the group prints.
    if (emptyingRedirect && !afterGroup && !/^(?:\}|done|fi|esac)$/.test(words[0] ?? '')) {
      const run = body.filter((w) => !LEADING_KEYWORDS.has(w))
      if (run.length === 0 || (run.length === 1 && (run[0] === ':' || run[0] === 'true')) || (run.length === 2 && run[0] === 'cat' && run[1] === '/dev/null')) dynamic.push({ kind: 'emptied-file' })
    }
    const conditionOnly = inCondition && !words.includes(']]')
    if (inCondition && words.includes(']]')) {
      words.splice(0, words.indexOf(']]') + 1)
      inCondition = false
    }
    const isPattern = casePattern && words.length > 0 && (seg.endOp === ')' || seg.endOp === '|')
    if (words.length > 0 && !(isPattern && seg.endOp === '|')) casePattern = false
    if (seg.endOp === ';;' || (body[0] === 'case' && (seg.endOp === '|' || body[body.length - 1] === 'in'))) casePattern = true
    if (isPattern) {
      // nothing runs here
    } else if (arrayName !== undefined) {
      // Elements of `a=( … )`: never run, but a value from a command stays marked as one.
      const from = words.map((w) => originOf(w, assigned)).find((o) => o !== 'fixed')
      assign(arrayName, null, from ?? 'variable')
    } else if (words.length > 0 && !conditionOnly) {
      const xargs: Wrappers = { used: false }
      const argv = unwrap(words, dynamic, xargs)
      if (argv[0] === '[[' && !argv.includes(']]')) inCondition = true
      const here = dir
      if (argv.length > 0) {
        const head = argv[0]
        const origins = argv.map((w) => originOf(w, assigned))
        const dirName = commandBasename(head)
        if (dirName === 'cd' || dirName === 'pushd' || dirName === 'popd') {
          cwdChanged = true
          const k = argv.findIndex((a, n) => n > 0 && (!a.startsWith('-') || a === '-'))
          if (dirName === 'pushd') dirStack.push(dir)
          if (dirName === 'popd') dir = dirStack.length > 0 ? dirStack.pop() : null
          else if (k < 0) dir = dirName === 'cd' ? '~' : null
          else if (argv[k] === '-') dir = null
          else if (origins[k] === 'fixed') dir = joinDir(dir, showVars(argv[k]))
          else dir = insideProject(dir) ? rootFolder(argv[k], assigned) : null
          moves++
          if (dir !== undefined && movedTo.length <= MAX_PATH_STATES) movedTo.push(movedTo.length < MAX_PATH_STATES ? dir : null)
        }
        const psAssignmentShape = opts.psTolerant && (argv[1] === '=' || argv[1] === '+=' || /^\u0001[^\u0001]+\u0001(?::\w+)?\+?=/.test(head))
        if ((hasVar(head) || SUBST_RE.test(head)) && !psAssignmentShape) dynamic.push({ kind: 'variable-command' })
        // `[` and `[[` are the test commands, not wildcards.
        else if (/[*?[]/.test(head) && head !== '[' && head !== '[[') dynamic.push({ kind: 'glob-command' })
        const name = commandBasename(showVars(head))
        const shown = argv.map(showVars)
        // `$env:CLOUDFLARE_ENV = "staging"; wrangler deploy`
        const setting = psAssignmentShape && shown.length === 3 && shown[1] === '=' ? /^\$env:(\w+)$/i.exec(shown[0])?.[1].toUpperCase() : undefined
        if (setting !== undefined && ENVIRONMENT_VARIABLE_RE.test(setting)) vars.set(setting, shown[2])
        const cmd: ShellCommand = { name, argv: shown, pipelineIndex }
        if (origins.some((o) => o !== 'fixed')) cmd.origins = origins
        if (xargs.used && xargs.replace === undefined) cmd.argsFromStdin = true
        if (body[0] === 'for' && body[2] === 'in' && argv[0] === body[1]) cmd.loopHeader = true
        if (xargs.used) cmd.feed = listingOf(stages)
        const runsIn = (xargs.folders ?? []).reduce<string | null | undefined>((d, f) => (originOf(f, assigned) === 'fixed' ? joinDir(/^\$PWD(?!\w)/.test(showVars(f)) ? here : d, showVars(f)) : null), here)
        if (runsIn !== undefined) cmd.dir = runsIn
        if (xargs.folders?.length) cmd.shellDir = { dir: here }
        // The words before the command: `PATH=x PATH=y:$PATH git` one after the other; the values in `env PATH=x:$PATH git` are put in before env starts.
        let ownPath = pathState
        let isArgument = false
        for (const w of words.slice(0, words.length - argv.length)) {
          const m = PATH_SETTING_RE.exec(w)
          if (m) ownPath = pathAfter(m[2], m[1] !== '', isArgument ? pathState : ownPath, here)
          else if (!ASSIGNMENT_RE.test(w) && !SHELL_KEYWORDS.has(w) && w !== 'time') isArgument = true
        }
        if (ownPath) cmd.paths = [ownPath]
        if (inherited.places) cmd.places = { ...inherited.places }
        for (const [k, v] of vars) if (isPlace(k)) (cmd.places ??= {})[k] = v ?? '$' + k
        for (const w of words.slice(0, words.length - argv.length)) {
          const m = /^([A-Z_]+)=([\s\S]*)$/.exec(w)
          if (m && isPlace(m[1])) (cmd.places ??= {})[m[1]] = showVars(m[2])
        }
        if (wildWords.size > 0) {
          const wild = argv.flatMap((_, k) => (k > 0 && wildWords.has(k + words.length - argv.length) ? [k] : []))
          if (wild.length > 0) cmd.wild = wild
        }
        if (stdinFromOutput) cmd.stdinFromOutput = true
        if (stdinFile !== undefined) cmd.stdinFile = stdinFile
        commands.push(cmd)
        stages.push(cmd)
        steps.push({ command: cmd, targets, stages, ...(stdinText !== undefined ? { input: stdinText } : pipelineIndex > 0 && stages.length === 1 ? { grouped: true } : {}) })
        if (heredoc && depth === 0) heredocs.push({ command: cmd, start: heredoc.start, end: heredoc.end, body: heredoc.text, targets, piped: seg.endOp === '|' || seg.endOp === '|&', expands: heredoc.expandsSubst || heredoc.expandsVar })
        const isData = dataWords({ ...cmd, argv, origins })
        // unwrap() only takes words off the front.
        const offset = words.length - argv.length
        if (depth === 0) own.push({ command: cmd, targets, otherOutput, piped: seg.endOp === '|' || seg.endOp === '|&', stages, part: partsWithoutData.length - 1, shown: display, at: wordAt.slice(offset) })
        if (isData.length > 0) {
          for (const n of isData) {
            if (words[offset + n] !== argv[n]) continue
            display[wordAt[offset + n]] = 'DATA'
            data.push(shown[n])
          }
          partsWithoutData[partsWithoutData.length - 1] = display.join(' ')
          hasData = true
        }
        // xargs puts another command's output where the command name, or the whole `sh -c` program, is.
        if (xargs.used) {
          const slots = xargs.replace ? argv.filter((a, k) => (k === 0 || /^-[A-Za-z]*c$/.test(argv[k - 1])) && a.trim().startsWith(xargs.replace!)) : []
          const endsWithProgramFlag = SHELLS.has(name) && xargs.replace === undefined && /^-[A-Za-z]*c$/.test(argv[argv.length - 1])
          if (slots.length > 0 || endsWithProgramFlag) dynamic.push({ kind: 'variable-command' })
          else if (xargs.replace) {
            const fed: WordOrigin = cmd.feed?.secret ? 'secret-files' : cmd.feed?.homeEntries ? 'home-files' : 'substitution'
            cmd.origins = argv.map((a, k) => (a.includes(xargs.replace!) ? fed : origins[k]))
          }
        }

        // A program file named by another command's output: `bash <(curl …)`, `source <(…)`, `node "$(…)/x.js"`.
        if (name === 'source' || name === '.' || STDIN_INTERPRETERS.has(name) || interpreterFamily(name)) {
          const k = argv.findIndex((a, n) => n > 0 && !a.startsWith('-') && !a.startsWith('+'))
          // `node --test $(git ls-files '*.test.js')` runs the project's own tests, as `node --test a.test.js` does.
          const ownTests = origins[k] === 'project-files' && (name === 'node' || name === 'nodejs') && argv.slice(1, k).includes('--test') && insideProject(here)
          if (k > 0 && isOutputOrigin(origins[k]) && !ownTests) dynamic.push({ kind: 'interpreter-string-dynamic' })
        }
        // `docker exec c sh -c "$X"`, `ssh host bash -c "$X"`: the shell is further along the line.
        for (let k = 1; k + 2 < argv.length; k++) {
          if (SHELLS.has(commandBasename(argv[k])) && /^-[A-Za-z]*c[A-Za-z]*$/.test(argv[k + 1]) && origins[k + 2] !== 'fixed') dynamic.push({ kind: 'interpreter-string-dynamic' })
        }
        // `trap 'code' EXIT`: the code runs in this shell.
        if (name === 'trap' && argv.length > 2) {
          const k = argv[1] === '--' ? 2 : 1
          if (argv[k] !== undefined && !/^-[lp]?$/.test(argv[k])) {
            if (origins[k] !== 'fixed') dynamic.push({ kind: 'interpreter-string-dynamic' })
            else {
              const from = commands.length
              merge(analyze(argv[k], depth + 1, opts, { dir, vars, assigned, path: ownPath, places: cmd.places }))
              later.push({ commands: commands.slice(from), moves })
            }
          }
        }

        if (name === 'eval' && !(argv.length === 2 && origins[1] === 'agent-env')) dynamic.push({ kind: 'eval' })
        // In a block after a pipe (`… | while read f; do …; done`) a command may well have its own input or script.
        const inBlock = blocks.length > (groups[groups.length - 1]?.blocks ?? 0)
        const ownScript = inBlock && here === undefined && origins[1] === 'fixed' && !/^(?:-|\/(?:dev|proc)\/.*)$/.test(argv[1] ?? '-')
        if ((name === 'source' || name === '.') && pipelineIndex > 0 && !ownScript) dynamic.push({ kind: 'pipe-to-interpreter' })
        const ownInput = inBlock && (stdinText !== undefined || (stdinFile !== undefined && !/[$*?]|^\/(?:dev|proc)\//.test(stdinFile)))

        // Program read from stdin of a later pipeline stage (`… | sh`, `… | python3 -`).
        if (pipelineIndex > 0 && !ownInput && (STDIN_INTERPRETERS.has(name) || /^python[0-9.]+$/.test(name))) {
          if (readsProgram(name, argv.slice(1))) {
            dynamic.push({ kind: 'pipe-to-interpreter' })
          }
        }

        const mergePowerShell = (text: string) => {
          const inner = powerShellModule().analyzePowerShellNested(text, depth + 1, opts, runsIn)
          // A cmdlet is no program of PATH.
          if (ownPath) for (const c of inner.commands) if (!c.cmdlet) c.paths ??= [ownPath]
          merge(inner)
        }

        // `bash <<EOF … EOF` / `bash <<< '…'` / `python3 <<EOF`: the program is the heredoc or here-string (2026-12-20).
        if (stdinText !== undefined) {
          const readsStdin = readsProgram(name, argv.slice(1))
          const fam0 = interpreterFamily(name)
          if (SHELLS.has(name) && readsStdin) {
            if (stdinDynamic) dynamic.push({ kind: 'interpreter-string-dynamic' })
            merge(analyze(stdinText, depth + 1, opts, { dir: runsIn, path: ownPath, places: cmd.places }))
          } else if (readsStdin && (fam0 || STDIN_INTERPRETERS.has(name))) {
            if (stdinDynamic) dynamic.push({ kind: 'interpreter-string-dynamic' })
            if (fam0) inlineCode.push({ interpreter: fam0, code: stdinText, by: cmd })
            else if (name === 'pwsh' || name === 'powershell') mergePowerShell(stdinText)
          }
        }

        // `sh -c '<static string>'`: analyze the string as a command line.
        if (SHELLS.has(name)) {
          const ci = argv.findIndex((a, k) => k > 0 && /^-[A-Za-z]*c[A-Za-z]*$/.test(a))
          if (ci > 0 && ci + 1 < argv.length) {
            const script = argv[ci + 1]
            // `C='npm publish'; bash -c "$C"`: the whole value is the program.
            const whole = wholeWords.get(ci + 1 + words.length - argv.length)
            if (whole !== undefined && !hasVar(whole) && !SUBST_RE.test(whole)) merge(analyze(whole, depth + 1, opts, { dir: runsIn, path: ownPath, places: cmd.places }))
            else if (hasVar(script) || SUBST_RE.test(script)) dynamic.push({ kind: 'interpreter-string-dynamic' })
            else merge(analyze(script, depth + 1, opts, { dir: runsIn, path: ownPath, places: cmd.places }))
          }
        }

        // `git -c alias.p='!cmd' p`: git runs the text after `!` in a shell.
        if (name === 'git') {
          let gitDir = runsIn
          for (const [k, a] of argv.entries()) {
            if (argv[k - 1] === '-C') gitDir = origins[k] === 'fixed' ? joinDir(gitDir, showVars(a)) : null
            const script = argv[k - 1] === '-c' ? /^alias\.[^=]+=!([\s\S]*)$/i.exec(a)?.[1] : undefined
            if (script === undefined) continue
            if (hasVar(script) || SUBST_RE.test(script)) dynamic.push({ kind: 'interpreter-string-dynamic' })
            else merge(analyze(script, depth + 1, opts, { dir: gitDir, path: ownPath, places: cmd.places }))
          }
        }

        // PowerShell / cmd reached from bash (Git Bash, WSL interop): analyze with the PowerShell analyzer.
        if (name === 'powershell' || name === 'pwsh' || name === 'cmd') {
          const rest = argv.slice(1)
          if (rest.some((a) => hasVar(a) || SUBST_RE.test(a))) dynamic.push({ kind: 'interpreter-string-dynamic' })
          if (rest.length === 0 && pipelineIndex > 0) dynamic.push({ kind: 'pipe-to-interpreter' })
          else {
            mergePowerShell(name + ' ' + rest.map((a) => quoteForPs(name === 'cmd' && /^\/\/[a-zA-Z]$/.test(a) ? a.slice(1) : a)).join(' '))
          }
        }

        const fam = interpreterFamily(name)
        if (fam) {
          const programs = inlinePrograms(fam, argv.slice(1)).map(({ at, from }) => argv[at + 1].slice(from))
          for (const code of programs) {
            // `$PWD` is a path, not code.
            if (hasVar(assigned.has('PWD') ? code : code.split(VAR_MARK + 'PWD' + VAR_MARK).join('')) || SUBST_RE.test(code)) dynamic.push({ kind: 'interpreter-string-dynamic' })
          }
          if (programs.length > 0 && !(fam === 'perl' && onlyCompiles(argv, programs))) inlineCode.push({ interpreter: fam, code: programs.map(showVars).join('\n'), by: cmd })
        }
      }
    }
    if (CLOSES_BLOCK.has(words[0])) blocks.pop()
    if (words[0] === '}' && groups.length > 0 && groups[groups.length - 1].brace) {
      const { body: own, blocks: outer } = groups.pop()!
      blocks.length = Math.min(blocks.length, outer ?? 0)
      if (own) later.push({ commands: commands.slice(own.from), moves: own.moves })
    }
    if (seg.endOp) {
      normalizedParts.push(seg.endOp === '\n' ? ';' : seg.endOp)
      partsWithoutData.push(seg.endOp === '\n' ? ';' : seg.endOp)
    }
    if (inCondition && !['&&', '||', '(', ')'].includes(seg.endOp)) inCondition = false
    if (arrayName !== undefined) {
      if (seg.endOp === ')') arrayName = undefined
    } else if (seg.endOp === '(') {
      const last = words[words.length - 1]
      const array = last !== undefined && /^([A-Za-z_]\w*)\+?=$/.exec(last)
      if (array) arrayName = array[1]
      else groups.push({ dir, path: pathState, stdin: body.every((w) => w === 'time') ? pipelineIndex : groupStdin(), brace: false, body: functionBody, blocks: blocks.length })
    } else if (seg.endOp === ')' && !isPattern && body[0] !== 'case' && groups.length > 0 && !groups[groups.length - 1].brace) {
      const group = groups.pop()!
      blocks.length = Math.min(blocks.length, group.blocks ?? 0)
      if (group.body) later.push({ commands: commands.slice(group.body.from), moves: group.body.moves })
      dir = group.dir
      pathState = group.path
    }
    afterGroup = seg.endOp === ')'
    pipelineIndex = seg.endOp === '|' || seg.endOp === '|&' ? pipelineIndex + 1 : groupStdin()
  }
  // A trap or a function runs later, where the line is then.
  for (const l of later) {
    if (moves <= l.moves) continue
    for (const c of l.commands) {
      c.dir = null
      if (c.shellDir) c.shellDir = { dir: null }
    }
  }
  // A substitution runs in the folder the line has moved to by then; its own order against `cd` is not tracked,
  // but when the line begins with its only `cd`, every substitution comes behind it.
  if (cwdChanged) {
    const only = moves === 1 && BEGINS_WITH_CD_RE.test(cleaned) ? movedTo[movedTo.length - 1] : undefined
    if (typeof only === 'string') movedTo.splice(0, movedTo.length, only)
    // Its own `cd sub` starts from there too.
    const seenFrom = (c: { dir?: string | null; maybeIn?: Array<string | null> }) => {
      const own = [c.dir === undefined ? '' : c.dir, ...(c.maybeIn ?? [])]
      return movedTo.flatMap((d) => own.map((o) => (o === '' ? d : o === null ? null : inFolder(d, o))))
    }
    for (const c of commands.slice(0, nestedCount)) {
      const from = seenFrom(c)
      const inner = c.dir
      if (typeof only === 'string' && inner !== null) c.dir = inner === undefined ? only : inFolder(only, inner)
      else if (typeof inner !== 'string' || movedTo.some((d) => inFolder(d, inner) !== inner)) c.dir = null
      if (c.shellDir) c.shellDir = { dir: null }
      c.maybeIn = [...new Set([...from, ...(c.maybeIn ?? [])])].slice(0, MAX_PATH_STATES)
    }
    for (const w of fileWrites.slice(0, nestedWrites)) {
      w.maybeIn = [...new Set([...seenFrom(w), ...(w.maybeIn ?? [])])].slice(0, MAX_PATH_STATES)
      if (w.dir === undefined) w.dir = null
    }
  } else if (inherited.dir !== undefined) {
    // It never moved: the folder it was given.
    const from = (d: string | null | undefined) => (d === undefined ? inherited.dir : d === null ? null : inFolder(inherited.dir, d))
    for (const c of commands.slice(0, nestedCount)) {
      c.dir = from(c.dir)
      if (c.shellDir) c.shellDir = { dir: from(c.shellDir.dir) }
      c.maybeIn = [inherited.dir, ...(c.maybeIn ?? []).map((d) => from(d) ?? null)]
    }
    for (const w of fileWrites.slice(0, nestedWrites)) {
      w.dir = from(w.dir)
      if (w.maybeIn) w.maybeIn = w.maybeIn.map((d) => from(d) ?? null)
    }
  }
  // The same for the variables an agent starts with.
  for (const [k, v] of vars) {
    if (!AGENT_VARIABLE_RE.test(k)) continue
    for (const c of commands.slice(0, nestedCount)) if (c.places?.[k] === undefined) c.places = { ...c.places, [k]: v ?? '$' + k }
  }
  // The same for PATH: it sees one of the values the line gave it.
  if (pathStates.length > 0) {
    const around = pathStates.length > MAX_PATH_STATES ? [UNCLEAR_PATH] : pathStates
    for (const c of commands.slice(0, nestedCount)) {
      if (c.cmdlet) continue
      const seen = (c.paths ?? [undefined]).flatMap((own) => around.map((p) => pathInside(own, p)))
      c.paths = seen.length > MAX_PATH_STATES ? [UNCLEAR_PATH] : seen
    }
  }

  const normalized = [normalizedParts.join(' ').trim(), ...extraNormalized].filter(Boolean).join(' ; ')
  const result: ShellAnalysis = { commands, normalized, dynamic, inlineCode, redirectWrites }
  if (fileWrites.length > 0) result.fileWrites = fileWrites
  if (data.length > 0) result.data = data
  if (heredocs.length > 0) result.heredocs = heredocs
  if (otherWrites.length > 0) result.otherWrites = otherWrites
  if (steps.length > 0) result.steps = steps
  if (groupWrites.length > 0) result.groupWrites = groupWrites
  if (own.length > 0) result.own = { commands: own, parts: partsWithoutData, nested: extraWithoutData, redirected }
  if (hasData) result.withoutData = [partsWithoutData.filter(Boolean).join(' ').trim(), ...extraWithoutData].filter(Boolean).join(' ; ')
  return result
}
