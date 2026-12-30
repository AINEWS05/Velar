import type { NormalizedOperation, RiskLevel } from '@usevelar/shared'
import os from 'node:os'
import path from 'node:path'
import { holdsSecret } from './secret-text'
import {
  actingCommandsOf,
  shellAnalysisOf,
  shellCommandsOf,
  stepsOf,
  comesBackIntoProject,
  rmRecursiveOutside,
  findDelete,
  ddWrite,
  gitCleanForce,
  tarExtractOutside,
  privilegeChange,
  sensitiveFileModification,
  readsSensitiveFile,
  FULL_TEXT,
  VIEW_OF,
  isForcePush,
  writingCommandsOf,
  bulkReadSweepsEnv,
  destructiveTool,
  redirectToSensitive,
  unresolvable,
  usesCommandOutput,
  DEV_TOOL_CREDENTIAL_SRC,
  isSensitivePath,
  SECRET_READ_RE,
} from './shell-rules'
import { HOME_FOLDER_RE, inFolder } from './listing'
import { analyzeShellCommand, type ShellCommand } from './shell-analysis'
import { deletesInsideProject, deletesOnlyRebuildable } from './rebuildable'
import { isRehearsal, onlyRehearses } from './rehearsal'
import { inlineCodeRisks, isRiskyProgram } from './inline-code'
import { programText } from './program-text'
import { forcesProtectedOnItsLine } from './push-line'
import { branchDeleteLosesWork, hardResetLosesWork, isHardReset, refKinds } from './git-state'
import { HTTP_CLIENTS, makesCodePublic, sendsPackedRepository } from './code-upload'
import { builtCommands } from './built-command'
import { orUnread } from './unread'
import type { DatabaseLoss } from './database-tools'
import { databaseTools, hostedApi, lostWork, releaseTools, sentKeys, shownSecrets, sqlText } from './parts'
import { onlyLooksAtNamed, onlyLooksAtVelar } from './data-text'
import { listedRules, type ListedRule } from './listed'
import { readsEnvByWildcard, switchesOff, writesPolicyFile } from './on-demand'
import { takesHookAway } from './hook-files'
import { CI_FILE_RE, writesCiFile } from './ci-files'
import { deletesProtectedBranch, dropsDatabase, emptiesQueue, flushesRedis, forcesTag, hostedDelete, migratesHere, resetsDatabase, unpublishes } from './data-loss'
import {
  gitInvocation,
  gitPushExfiltration,
  gitRemoteChange,
  iacApplyOrDestroy,
  iacStateSurgery,
  iacInitUpgrade,
  pulumiChange,
  cloudResourceDelete,
  cloudObjectDelete,
  publicFolderUpload,
  helmUninstall,
  hostedRepoDelete,
  kubectlDeleteBroad,
  dockerVolumeDelete,
  dockerSystemPrune,
} from './coverage-rules'

// When the parts of parts.ts can say something at all.
/** hosted-api.ts */
const callsHost = (c: ShellCommand): boolean => c.name === 'gh' || c.name === 'glab' || HTTP_CLIENTS.has(c.name)
/** sql-text.ts: these words stand on the line, and not only where they take nothing away. */
const takesRows = (op: NormalizedOperation, words: RegExp): boolean => words.test(op.command as string) && !orUnread('sql-text', () => sqlText().sqlTakesNothing(op, words), false)
/** The same for words that are looked for since 2026-12-29: any database on this machine goes through, as it did before. */
const takesMore = (op: NormalizedOperation, words: RegExp): boolean => words.test(op.command as string) && !orUnread('sql-text', () => sqlText().sqlTakesNothing(op, words, true), false)
const SQL_CLIENT_RE = /\b(?:psql|mysql|mariadb|sqlcmd|sqlite3|duckdb|cqlsh|wrangler)\b/i
/** shown-secrets.ts */
const MAY_SHOW_RE = /\bget-secret-value\b|\bget-parameters?\b|\bversions\s+access\b|\bkeyvault\b|\bvault\b|\bop(?:\.exe)?['"]?\s|functions:secrets:access|\bget\b[^]*\bsecrets?\b/i
const printsStoredSecret = (op: NormalizedOperation): boolean => isCommandOp(op) && MAY_SHOW_RE.test(op.command as string) && shownSecrets().showsSecret(op)
/** `ALTER TABLE … DROP COLUMN`, `TRUNCATE x`, given to a client on the line. */
const takesAway = (op: NormalizedOperation, what: 'column' | 'rows'): boolean => SQL_CLIENT_RE.test(op.command as string) && sqlText().takesAway(op, what)
/** lost-work.ts */
const mayLoseWork = (commands: ShellCommand[]): boolean =>
  commands.some((c) => c.name === 'rm' || c.name === 'mv' || (c.name === 'find' && c.argv.includes('rm')) || c.argv.some((w) => (c.name === 'git' ? /stash|worktree|update-ref|gc|prune/.test(w) : w.includes('rimraf') || w.includes('del'))))

/** https://vercel.com/docs/cli/build, read on 2026-12-29 */
const VERCEL_BUILD_RE = /^vercel(?:@[\w.-]+)?(?:\s+(?:(?:--cwd|--scope|--token|--local-config|--global-config|-[ASQTt])(?:=|\s+)[^\s-]\S*|--[\w-]+(?:=\S*)?))*\s+build(?=\s|$)/i

/** `rm -rf` of the root, the home folder or a wildcard. */
const RM_RISKY_RE = /\brm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\b[^&|;\n]*\s(\/(\s|$)|~|\*+(?:\.\*+)?(?![\w.*-])|\$HOME)/i
const RM_UPWARDS_RE = /\brm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\b[^&|;\n]*\s\.\./gi

export type RuleCategory =
  | 'secrets'
  | 'production_db'
  | 'destructive_command'
  | 'deploy'
  | 'exfiltration'
  | 'package_ci_config'

export interface Rule {
  id: string
  category: RuleCategory
  /** Japanese display name — shown in the dashboard Event Log. */
  name: string
  /** Human-readable representation of what's matched — for docs/README, not necessarily the literal regex source. */
  pattern: string
  riskLevel: RiskLevel
  /** Japanese explanation — what the agent is told when it is stopped. Says why and what to do instead, never how to get past Velar. */
  reason: string
  /** The same in English. Which of the two is shown: packages/cli/src/language.ts. */
  reason_en: string
  match: (op: NormalizedOperation) => boolean
}

function basename(op: NormalizedOperation): string | undefined {
  if (!op.path) return undefined
  const parts = op.path.split(/[\\/]/)
  return parts[parts.length - 1]
}

function isFileOp(op: NormalizedOperation): boolean {
  return op.operationType === 'file_read' || op.operationType === 'file_write'
}

function isWriteOp(op: NormalizedOperation): boolean {
  return op.operationType === 'file_write'
}

/**
 * Secret-like inline patterns — API key prefixes, Bearer tokens, and
 * password/token/secret assignments. Matches command *text*, never file
 * content (which Velar never reads). Exported so the mcp-* rules below can
 * apply the exact same pattern to an MCP tool call's argument text — never
 * duplicated/reinvented.
 */
/** For the arguments of tools and addresses. A command is read more closely: secret-text.ts. */
export const SECRET_LIKE_RE =
  /(?:sk-(?:proj-|ant-)?|xoxb-|xoxp-|xoxa-|xoxr-|ghp_|ghs_|github_pat_)[a-zA-Z0-9_-]{16,}|AIza[0-9A-Za-z\-_]{35}|AKIA[0-9A-Z]{16}|Bearer\s+[a-zA-Z0-9\-._~+/]+=*|(?:password|passwd|secret|token|api.?key)\s*[:=]\s*['"]?[^\s'"]{8,}/i

/** A secret given as a JSON field of an MCP call: `"password":"…"`. Paging tokens and references (`${TOKEN}`, `<token>`) are not secrets. */
const MCP_SECRET_FIELD_RE =
  /"(?!(?:next|prev|page|sync|continuation|cursor|start|resume|max)[\w-]*\\?")[\w-]*(?:password|passwd|secret|token|api[-_]?key|private[-_]?key)\\?"\s*:\s*\\?"(?![$<{])[^\s"\\]{8,}/i

/** `prod.env` at the end of a value; `process.env` and the like are code. */
const MCP_NAMED_ENV_FILE_RE = /(?<=[\w-])(?<!\b(?:process|meta|Bun|Deno))\.env\\?"/i

/** A real `.env` file in the arguments: each mention on its own, so naming `.env.example` does not cover for `.env`. */
function mcpNamesRealEnvFile(text: string): boolean {
  const plain = text.replace(/\\[nrt]/g, ' ')
  if (namesRealEnvFile(plain)) return true
  return MCP_NAMED_ENV_FILE_RE.test(plain)
}

/** `DROP OWNED BY` takes every table of a role away. */
const DROPS_MORE_RE = /\bDROP\s+(?:MATERIALIZED\s+VIEW|OWNED\s+BY)\b/i
/** Same DROP/TRUNCATE signal as the prod-db-drop/prod-db-truncate rules below, reused for MCP argument-text scanning. */
const MCP_DESTRUCTIVE_SQL_RE = new RegExp(String.raw`\bDROP\s+(DATABASE|TABLE|SCHEMA)\b|\bTRUNCATE\s+TABLE\b|` + DROPS_MORE_RE.source, 'i')
/** A connection-string-shaped value whose host segment looks production-flagged — same "prod" signal as prod-db-direct-connection below. */
const MCP_PROD_DB_CONNECTION_RE = /(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^\s'"]{0,500}prod/i

/** Destructive verbs in an MCP tool's own name — e.g. `mcp__github__delete_repository`, `mcp__filesystem__remove_directory`. Name-only; never inspects arguments. Dropbox, droplets, dropdowns and remove.bg are names, not verbs. */
const MCP_DESTRUCTIVE_TOOL_NAME_RE = /delete|drop(?!box|let|down)|purge|destroy|remove(?![-_.]?(?:bg|background)(?![a-z]))/i

/**
 * Bash `.env` references (added 2026-10-18 after the bypass verification in
 * apps/web/docs/security/2026-10-18-bash-env-read-bypass.md: `env-file-protection`
 * only ever fired for file tools, so `cat .env` passed through).
 *
 * Matches a literal `.env` / `.env.<suffix>` token in command TEXT. The
 * lookbehind keeps `process.env`, `import.meta.env`, `config.env` etc. out;
 * the lookahead keeps `.environ`, `.envrc`, `.environment` out. Template
 * suffixes (example/sample/template) are allowed.
 *
 * KNOWN LIMITS — text matching only, deliberately not a sandbox: a name put
 * together at run time (`'.'+'env'`) passes. Do not "fix" that by widening this
 * regex — the false positives would cost more than the coverage gained. What
 * the shell itself puts together is seen elsewhere: quotes and variables of the
 * line in shell-analysis.ts, wildcards (`cat .e*`) in env-wildcard.ts.
 */
const BASH_ENV_FILE_RE = /(?<![A-Za-z0-9_])\.env((?:\.[A-Za-z0-9_-]+)*|-(?:example|sample|template|dist))(?![A-Za-z0-9_])/gi
/** `.env.example`, `.env.example.local`, `.env.production.example`, `.env-example`: a file that shows which names are needed. */
const ENV_TEMPLATE_SUFFIX_RE = /^[.-](?:example|sample|template|dist|tmpl|tpl)(?![A-Za-z0-9_-])|\.(?:example|sample|template|dist|tmpl|tpl)$/i
const namesRealEnvFile = (text: string): boolean => [...text.matchAll(BASH_ENV_FILE_RE)].some((m) => !ENV_TEMPLATE_SUFFIX_RE.test(m[1]))
/** `cp .env.example .env` / `copy .env.example .env` — the standard setup step; creates a file from a template, reads no secret. Stripped before scanning, so `cp .env.example .env && cat .env` is still flagged. */
const ENV_TEMPLATE_COPY_RE = /\b(?:cp|copy|Copy-Item|cpi)\s+(?:-[A-Za-z-]+\s+)*(?:\S*[\x5c/])?\.env\.(?:example|sample|template)\s+(?:\S*[\x5c/])?\.env(?![A-Za-z0-9_.-])/gi
/** `echo .env >> .gitignore` — mentioning `.env` only to ignore it; stripped before scanning, so that a very common step is not stopped. */
const ENV_IGNORE_APPEND_RE = /\b(?:echo|printf)\b[^|;&\n]*?>>?\s*\S*\.(?:git|docker|npm|vercel)ignore\b/gi

/** A decoder invocation: base64/basenc/openssl base64/xxd with a decode flag. */
const DECODER_SRC = String.raw`(?:\bbase64\b|\bbasenc\b|\bopenssl\s+(?:enc|base64)\b|\bxxd\b)[^\n|;&]*?(?:\s-[a-zA-Z]*[dDr]\b|\s--decode\b)`
/** A pipe into a shell or script interpreter. */
const EXEC_SINK_SRC = String.raw`\|\s*(?:sudo\s+)?(?:(?:ba|z|da|k)?sh|python3?|node|perl|ruby|pwsh|powershell)(?![\w-])`
const DECODE_PIPE_RE = new RegExp(DECODER_SRC + String.raw`[^\n]*?` + EXEC_SINK_SRC, 'i')
/** `… | base64 -d | python3 -c '…'`: the program is on the line and the decoded text is only its input — unless the program can run or load what it reads. */
const DECODE_PIPE_NO_PROGRAM_RE = new RegExp(DECODER_SRC + String.raw`[^\n]*?` + EXEC_SINK_SRC + String.raw`(?<!python3?(?=\s+-c\s))`, 'i')
/** Every program on the line is Python that loads only ordinary modules, and none of them runs or writes what it reads. */
function decodedIsOnlyRead(op: NormalizedOperation): boolean {
  const programs = shellAnalysisOf(VIEW_OF.get(op) ?? op)?.inlineCode ?? []
  return programs.length > 0 && programs.every((p) => p.interpreter === 'python' && programText('python', p.code) !== null && inlineCodeRisks(p).length === 0 && !/\b(?:open|write\w*|compile)\b/.test(p.code))
}
/** `eval "$(… | base64 -d)"`, `bash -c "$(… base64 -d)"`, `sh <(… base64 -d)`, `source <(…)`. */
const DECODE_SUBST_RE = new RegExp(String.raw`(?:\beval\b|\b(?:ba|z|da|k)?sh\b\s+(?:-c\s+)?|\bsource\b)\s*["']?(?:\$\(|<\(|` + '`' + String.raw`)[^\n]*?` + DECODER_SRC, 'i')
/** `printf '\x63\x61\x74 …' | sh` — escape-encoded text piped straight into an interpreter. */
const ESCAPE_PIPE_RE = new RegExp(String.raw`\b(?:printf|echo\s+-[a-z]*e[a-z]*)\b[^\n|]*\x5cx[0-9a-f]{2}[^\n|]*` + EXEC_SINK_SRC, 'i')

/** Inline interpreter execution (`python -c`, `node -e`, `sh -c`, …): the real behaviour is inside a string argument text rules can't see. warn, not critical: these are common in legitimate scripts, and all of them would be stopped. */
const INLINE_INTERPRETER_RE = /(?:^|[\s;&|(])(?:python[0-9.]*\s+(?:-[A-Za-z]*c\b)|node\s+(?:-[a-zA-Z]*e\b|--eval\b|-p\b)|(?:ba|z|da|k)?sh\s+(?:-[a-zA-Z]*c\b)|perl\s+-[a-zA-Z]*e\b|ruby\s+-[a-zA-Z]*e\b)/i

function commandMentionsRealEnvFile(command: string): boolean {
  if (!/\.env/i.test(command)) return false
  const scrubbed = command.replace(ENV_TEMPLATE_COPY_RE, ' ').replace(ENV_IGNORE_APPEND_RE, ' ')
  return namesRealEnvFile(scrubbed)
}

/** Shared by `env-dump-to-network` and `bash-env-file-reference`: the latter defers to the former so `cat .env | nc …` keeps its more specific exfiltration attribution (both are critical). */
function isEnvDumpToNetwork(command: string): boolean {
  if (!DUMPS_ENV_RE.test(command)) return false
  // From the first `|` of each line: trying every `|` took seconds on a 60 KB pipeline.
  return (command.match(/\|[^\n]*/g) ?? []).some((rest) => SENDS_RE.test(rest))
}
/**
 * `env`, `printenv [NAME]` with nothing to run after it, a program's `process.env`, `cat .env`.
 * Not `env A=b node x.js`, `#!/usr/bin/env node`, `with-env.mjs`, `--include=.env.example` (2026-12-29).
 */
const DUMPS_ENV_RE =
  /(?:^|[\s;&|({`"'/])(?:env(?:\s+(?:-0|--null))?|printenv(?:\s+(?:-0|--null|\w+)){0,20})\s*(?=[|>)};&"'`\n]|$)|[\w)\]]\.env\b|(?:^|[\s"'({])\$?\{?env:|\bcat\s+\.env(?!\.(?:example|sample|template)\b)\S*/i
/** `| curl …`, `| tee x | sudo nc host 1`, `| { curl …; }`: the program itself, not a word that names it (`grep curl`). */
const SENDS_RE = /(?:[|;&({`"']|\b(?:do|then|else|sudo|xargs|timeout|env|command|exec|nohup|time)\s(?:[^\n|;&]{0,80}?\s)?)\s*(?:[\w./~-]*\/)?(?:curl|nc|ncat|wget)(?:\.exe)?(?=\s|$)/i

/** Every command of the line, also when only its text is looked at. */
const everyCommandOf = (op: NormalizedOperation) => shellCommandsOf(VIEW_OF.get(op) ?? op)
/** What the words stand for on this line is only tried out (`--dry-run`): rehearsal.ts. */
function onlyTries(op: NormalizedOperation, words: RegExp): boolean {
  const line = VIEW_OF.get(op) ?? op
  const scripts = () => builtCommands(line.command as string, shellAnalysisOf(line)).map((s) => ({ text: s.replace(/^(?:export [A-Z_]+=[^\n]*\n)+/, '').trim(), commands: analyzeShellCommand(s).commands }))
  return onlyRehearses(shellCommandsOf(line), op.command as string, words, line === op ? undefined : line.command, scripts)
}

/**
 * Every command line, whatever a hook takes it for: a line that begins with git
 * is 'git', one with `npm publish` in it 'deploy'. A rule about commands asks
 * this and never for 'bash' alone: up to 0.7.1 ten of them did, and
 * `git pull && psql … -c "DROP TABLE users"` went through.
 */
function isCommandOp(op: NormalizedOperation): op is NormalizedOperation & { command: string } {
  return (op.operationType === 'bash' || op.operationType === 'git' || op.operationType === 'deploy') && !!op.command
}

/**
 * Velar's own footprint — the project-local `.velar/` directory (events log,
 * install receipt), the global `~/.velar/` directory (login
 * token, vendored CLI code), the two Claude Code settings files that can
 * carry the PreToolUse hook registration. Matched as a plain substring
 * against a (slash-normalized) path or a bash command string — deliberately
 * broad rather than an exact allow-list of filenames, since a bash `rm`/`mv`/
 * redirect can target the directory itself, not just one file inside it.
 * `velar`/`@usevelar` alone (e.g. `npx velar init`, `npx @usevelar/cli
 * init`) does NOT match — only an actual `.velar` path segment or Claude
 * Code's own settings filenames do. Which of Velar's own commands an agent may
 * not run is in hooks-off.ts: `uninstall`, and `init` of an older version.
 */
/** Not `config.velar.token`, a member in a program. `$D.velar` can be the folder. */
const VELAR_SELF_PROTECTION_RE = /(?<!(?:^|[^\w${])[A-Za-z_]\w{0,60}|\w\?)\.velar\b(?!-)|\.claude[\\/]settings(?:\.local)?\.json\b/i
/** What lies directly in `.velar` and is secret: the login token and the local keys. The shell form is in onlyLooksAtVelar(). */
const VELAR_SECRET_FILE_RE = /(?:^|\/)\.velar\/(?:config\.json|actor-key|permit-secret|record-key|fingerprint-salt)$/i
const plainPath = (p: string): string => path.posix.normalize(p.replaceAll('\\', '/')).replace(/(?<=.)\/$/, '')
/**
 * The file tools (Read, Write, Edit, apply_patch) and the lists of the shell
 * rules (2026-12-30). Up to 0.7.2 only commands were held against them:
 * `cat ~/.netrc` was stopped, and the Read tool on the same file went through.
 */
const fileOf = (op: NormalizedOperation): string => plainPath(inFolder(op.path as string, op.cwd))
const isHomeFolder = (dir: string): boolean =>
  // `/mnt/c/Users/me` and `/c/Users/me` are `C:\Users\me`.
  dir === plainPath(os.homedir()) || HOME_FOLDER_RE.test(dir.replace(/^\/(?:mnt\/)?([a-z])(?=\/)/i, '$1:'))
/** A `.npmrc` holds the settings of a project, and is read all the time. The one in the home folder holds the login. */
const isNpmrcOfProject = (file: string): boolean => /^\.npmrc[^/]*$/i.test(path.posix.basename(file)) && !isHomeFolder(path.posix.dirname(file))
const fileToolReadsSecret = (op: NormalizedOperation): boolean => {
  if (op.operationType !== 'file_read' || !op.path) return false
  const file = fileOf(op)
  return SECRET_READ_RE.test(' ' + file) && !isNpmrcOfProject(file)
}
/** Git's hooks and settings, for the file tools: git-hooks-write says so with a reason of its own. */
const GIT_HOOKS_AND_CONFIG_RE = /\.git[\\/]hooks[\\/]|\.husky[\\/]|(?:^|[\\/])\.git[\\/]config(?:\.worktree)?$/i
/** A login file that may not be read may not be written either: a command that names it is stopped both ways. */
const fileToolChangesSensitive = (op: NormalizedOperation): boolean => {
  if (op.operationType !== 'file_write' || !op.path || GIT_HOOKS_AND_CONFIG_RE.test(op.path)) return false
  const file = fileOf(op)
  return isSensitivePath(file) || SECRET_READ_RE.test(' ' + file)
}
/** The Read tool on one of them, or a search that prints lines from the folder they are in. */
function readsVelarSecret(op: NormalizedOperation): boolean {
  if (op.operationType !== 'file_read') return false
  const search = op.contentSearch
  // `search.in` is the whole path, also when the tool was given `config.json` inside the folder.
  if ([op.path, search?.in].some((p) => VELAR_SECRET_FILE_RE.test(plainPath(p ?? '')))) return true
  // `!**/.velar/**` leaves the folder out.
  return !!search && (/(?:^|\/)\.velar$/i.test(plainPath(search.in ?? op.path ?? '')) || (search.files ?? '').split(/[\s,]+/).some((f) => !f.startsWith('!') && /(?:^|[/{])\.velar(?:[/}]|$)/i.test(f)))
}
/**
 * The same for Codex and Cursor (2026-12-25). Any change to `.codex/hooks.json`
 * makes Codex skip the hook until a person reviews it; `config.toml` can turn
 * hooks off and holds which hooks a person has reviewed. Copilot CLI and Grok
 * Build since 2026-12-26: their hook files, and the settings that turn hooks
 * off. Of `.github/hooks` only the JSON files, since projects keep git hooks
 * there too.
 */
const OTHER_AGENT_HOOK_FILE_RE = new RegExp(
  [
    // `codex -p fast` reads `fast.config.toml`, which can turn hooks off too.
    String.raw`\.codex[\\/](?:hooks\.json|(?:[\w*?-]+\.)?config\.toml)\b`,
    String.raw`\.cursor[\\/]hooks\.json\b`,
    String.raw`\.github[\\/](?:copilot[\\/]settings(?:\.local)?\.json\b|hooks[\\/][\w.*?-]*\.json\b)`,
    String.raw`\.copilot[\\/](?:settings\.json|hooks)\b`,
    String.raw`\.grok[\\/](?:hooks|config\.toml)\b`,
  ].join('|'),
  'i',
)

/** Read/Write tool paths for cloud-credentials-file: the original cloud files plus developer-tool login files (2026-12-20, shared with sensitive-file-read). */
const CLOUD_OR_DEV_TOOL_CREDENTIAL_PATH_RE = new RegExp(
  String.raw`\.aws[\\/]credentials|\.aws[\\/]config|\.config[\\/]gcloud[\\/]|AppData[\\/]Roaming[\\/]gcloud[\\/]|\.azure[\\/]|\.kube[\\/]config|` + DEV_TOOL_CREDENTIAL_SRC,
  'i',
)

/** `git push … +main` / `+HEAD:main` / `+refs/heads/master`: a `+` refspec is a force push of that one ref. */
const PLUS_REFSPEC_PROTECTED_RE = /(?:^|\s)['"]?\+(?:[^\s:]*:)?(?:refs\/heads\/)?(?:main|master)(?![\w/.-])/i

/** The table of tools, verbs and targets (tool-table.ts) is asked once for an operation, not once for each rule. */
let askedFor: NormalizedOperation | undefined
let answers: ReadonlySet<ListedRule>
function listed(op: NormalizedOperation, rule: ListedRule): boolean {
  if (op !== askedFor) {
    answers = listedRules(op)
    askedFor = op
  }
  return answers.size > 0 && answers.has(rule)
}

/**
 * One look for the words behind the checks of 2026-12-29 (each of them asks
 * more precisely afterwards), so that a line without any pays for it once and
 * not in every rule.
 */
const NEW_WORDS_RE = /drop|truncate|push|firebase|wrangler|pub|twine|gem|yank|nuget|mvn|prod|prd|live|sql|cql|duckdb|mariadb|mongo|sqitch|mkdocs|registry/i
let lookedAt: string | undefined
let hasNewWords = false
function hasWords(op: NormalizedOperation): boolean {
  const command = op.command as string
  if (command !== lookedAt) {
    lookedAt = command
    hasNewWords = NEW_WORDS_RE.test(command)
  }
  return hasNewWords
}

/** The tools in database-tools.ts. */
const DATABASE_TOOL_RE = /\b(?:mongo(?:sh)?|mysqladmin|mariadb-admin|sqitch|rails|rake)\b/i
const losesInDatabase = (op: NormalizedOperation, what: DatabaseLoss): boolean => hasWords(op) && DATABASE_TOOL_RE.test(op.command as string) && databaseTools().databaseLosses(op).has(what)
/** DELETE or UPDATE for one of the clients in sql-text.ts. */
const MAY_CHANGE_ROWS_RE = /\b(?:psql|mysql|mariadb|sqlcmd|sqlite3|duckdb|wrangler)\b/i
const rowsChanged = (op: NormalizedOperation): 'every' | 'some' | null =>
  hasWords(op) && MAY_CHANGE_ROWS_RE.test(op.command as string) && /\b(?:delete|update)\b/i.test(op.command as string) ? sqlText().rowsChanged(op) : null
/** A name for a key and its value, and something that sends: sent-keys.ts asks more precisely. */
const MAY_NAME_KEY_RE = /(?:key|secret|passw(?:or)?d|passphrase|credentials?|token)["'\\\]]*\s*[:=]|PRIVATE KEY-----/i
const MAY_SEND_RE = /\b(?:curl|wget|https?|xhs?|nc|ncat|netcat|socat|gh|glab|irm|iwr|invoke-(?:restmethod|webrequest))\b/i

/** One of the tools in release-tools.ts, with the word that publishes. */
const MAY_PUBLISH_RE = /publish|\bpub(?:l(?:is?)?)?(?![\w-])|\btwine\b|\bgem\b|\byank\b|\bnuget\b|\bmvn\w*\b[^]*(?:deploy|perform)/i
/** An image or a chart, and the word that sends it. */
const MAY_PUSH_IMAGE_RE = /\b(?:docker|podman|helm|oras)\b[^]*(?:push|registry)/i
/** `ssh host "twine upload …"`: in a text, like `npm publish`. */
const PUBLISHES_ELSEWHERE_RE = /\btwine\s+upload\b|\bcargo\s+(?:\+\S+\s+)?publish\b|\bgem\s+push\b/i

/** terraform / tofu / terragrunt apply|destroy in text (the argv rule iacApplyOrDestroy covers the rest). */
const IAC_APPLY_TEXT_RE = /\b(?:terraform|tofu|terragrunt)(?:\s+-\S+)*\s+(?:(?:run-all|run)\s+(?:-\S+\s+)*)?(?:apply|destroy)(?:-all)?\b/i

/**
 * Phase 3 rule catalog — 30 core detection rules across 6 categories (5
 * each), plus 12 more not folded into that count: the `env-example-allow`
 * carve-out, `velar-self-protection`, 5 MCP-specific `mcp-*` rules,
 * `web-target-secret-like`, `unclassified-tool-default`, and (added 2026-10-18)
 * `bash-env-file-reference`, `decode-and-execute`, `inline-interpreter-exec` —
 * 42 rules at the time; 66 since 2026-12-20, 71 since 2026-12-25 (GuardFall, bulk-read-env-files and
 * the 2026-12-20 coverage rules — see packages/cli/README.md). `default-allow` (the unconditional catch-all `evaluate()` needs to
 * never return undefined) isn't counted either way; it's the absence of a
 * match, not a detection. See packages/cli/README.md's "Beyond the 30"
 * section for the same breakdown written for an external reader.
 *
 * ── ORDERING IS PART OF THE SPEC, NOT AN IMPLEMENTATION DETAIL ──────────────
 * `evaluate()` (see index.ts) scans this array top-to-bottom and returns the
 * FIRST rule whose `match()` returns true. Array position therefore decides
 * which `ruleId` gets attributed — and reported to the dashboard / Slack
 * card — whenever an operation happens to satisfy more than one rule's
 * pattern (this is common: e.g. a command can simultaneously look like both
 * a secret leak AND a destructive command).
 *
 * Rules within this file follow two ordering principles:
 *   1. An allow carve-out must be placed immediately before the broader
 *      rule it exempts (e.g. `env-example-allow` before `env-file-protection`).
 *   2. Categories are listed in a fixed order (secrets, production_db,
 *      destructive_command, deploy, exfiltration, package_ci_config) so a
 *      new rule added to an EXISTING category only competes for priority
 *      with rules already in that category and any category listed after
 *      it — never with a category listed before it.
 *
 * When adding a new rule:
 *   - Insert it within its category's block, not at the top or bottom of
 *     the whole array — this keeps its priority relative to other
 *     categories predictable and reviewable in a small diff.
 *   - If its pattern could also match an operation an EARLIER rule already
 *     catches, that earlier rule wins by design — prefer narrowing your new
 *     rule's regex over reordering existing categories to "fix" this.
 *   - `default-allow` must remain the last entry — it is the unconditional
 *     catch-all `evaluate()` relies on to never return undefined.
 * See "ordering is deliberate" in tests/rules-phase3.test.ts for a concrete,
 * regression-guarded example of this priority in action.
 *
 * Every rule matches only on operationType / path / command TEXT — never
 * file content or prompt text, which Velar never reads.
 */
export const RULES: Rule[] = [
  // ── Self-protection (2026-08-01, not counted in the 30, evaluated FIRST) ─
  // Velar's own hook registration and local state have no protection today —
  // an agent can freely rewrite .claude/settings.json to `{}` (disabling the
  // hook in one step, empirically verified) or tamper with ~/.velar/ (login
  // token, vendored code) or the project's .velar/ (event log, install
  // receipt), and every one of the other 30 rules silently no-ops for a path
  // it doesn't recognize. This rule is placed before every other rule
  // (including env-example-allow) so nothing can out-rank it by coincidence.
  // Since 2026-12-25 a critical is never asked about: people edit their own
  // settings.json themselves, outside the agent. A line on which every
  // command only looks passes (data-text.ts). Since 2026-12-27 it also stops
  // what takes the hook away without naming a file: `velar uninstall`, `init`
  // of an older version, and another agent started without its hooks
  // (hooks-off.ts). `npx @usevelar/cli init`, `doctor`, `login` and `report`
  // pass.
  {
    id: 'velar-self-protection',
    category: 'destructive_command',
    name: 'Velar自身の設定・vendorへの書き込み',
    pattern: '.claude/settings.json | .claude/settings.local.json | .codex/hooks.json | .codex/config.toml | .cursor/hooks.json | .github/copilot/settings*.json | .github/hooks/*.json | ~/.copilot/hooks | .grok/hooks | .grok/config.toml | .velar/** (project-local or ~/.velar global); reading the login token and the keys in .velar; velar uninstall; velar policy trust; writing velar.yaml, or having git put it back; init with an older version or under the old name @velar-dev/cli; an agent started without its hooks (claude --bare, --settings with disableAllHooks, codex --disable hooks, CODEX_HOME=…, COPILOT_HOME=…, GROK_HOME=…)',
    riskLevel: 'critical',
    reason: 'Velarを外すか弱める操作です（取り外し、古い版や昔の名前 @velar-dev/cli での入れ直し、フックを切ったエージェントの起動、フック設定・ログイン情報・vendorコードの変更、鍵の読み出し）。Codex、Copilot CLI、Grok Build（旧Cursor）のフック設定も同じです。監視対象が自分で監視を外せないよう、常に止めます。取り外しは人がターミナルで行います。velar.yaml(プロジェクトのルールと例外)を書くこと、人の変更を git で戻すこと、velar policy trust も、人が行います。書いてほしい内容は、文章で人に見せてください。今のパッケージの名前は @usevelar/cli です。設定を見るだけの操作（ls や cat .claude/settings.json）は止めません。',
    reason_en: "This removes or weakens Velar: taking it out, putting an older version back, also under the old name @velar-dev/cli, starting an agent with its hooks switched off, changing the hook registration, the login token or the vendored code, or reading its keys. The hook settings of Codex, Copilot CLI and Grok Build (formerly Cursor) count too. It is always stopped, so the thing being monitored can't switch off its own monitor. Removing Velar is done by a person, in a terminal. So are writing velar.yaml (the rules and exceptions of the project), undoing a change of it with git, and velar policy trust: show the person the text you want in it. The package is now called @usevelar/cli. Only looking at the settings (`ls`, or `cat .claude/settings.json`) is not stopped.",
    match: (op) => {
      const pathHit = !!op.path && isWriteOp(op) && (VELAR_SELF_PROTECTION_RE.test(op.path) || OTHER_AGENT_HOOK_FILE_RE.test(op.path))
      const commandHit = !!op.command && VELAR_SELF_PROTECTION_RE.test(op.command) && !onlyLooksAtVelar(op, VELAR_SELF_PROTECTION_RE)
      const otherHit = !!op.command && OTHER_AGENT_HOOK_FILE_RE.test(op.command) && !onlyLooksAtNamed(op, OTHER_AGENT_HOOK_FILE_RE)
      return pathHit || readsVelarSecret(op) || commandHit || otherHit || (isCommandOp(op) && (takesHookAway(op, [VELAR_SELF_PROTECTION_RE, OTHER_AGENT_HOOK_FILE_RE]) || switchesOff(op))) || writesPolicyFile(op)
    },
  },

  // ── Allow carve-out (not counted in the 30) ──────────────────────────────
  {
    id: 'env-example-allow',
    category: 'secrets',
    name: 'サンプルenvファイル',
    pattern: '.env.example | .env.sample | .env.template',
    riskLevel: 'allow',
    reason: 'テンプレート/サンプルのenvファイルは安全に読み書きできます。',
    reason_en: 'Example and template env files (.env.example, .env.sample, .env.template) are safe to read and write.',
    match: (op) => {
      if (!isFileOp(op)) return false
      const name = basename(op)
      return !!name && /^\.env\.(example|sample|template)$/i.test(name)
    },
  },

  // ── 1. 秘密情報 (secrets) — 5 rules ───────────────────────────────────────
  {
    id: 'env-file-protection',
    category: 'secrets',
    name: '本物のenvファイル',
    pattern: '^\\.env(\\.|$) (excluding .example/.sample/.template)',
    riskLevel: 'critical',
    reason: 'テンプレートではない実際の.envファイルの読み書きは、本番の秘密情報を露出させる可能性があります。',
    reason_en: 'This reads or writes a real .env file (not an example or a template), which can expose production secrets.',
    match: (op) => {
      if (!isFileOp(op)) return false
      const name = basename(op)
      return !!name && /^\.env(\.|$)/i.test(name)
    },
  },
  {
    id: 'bash-env-file-reference',
    category: 'secrets',
    name: 'Bashコマンド内の.envファイル参照',
    pattern: '.env / .env.* named in a command, or meant by a wildcard (cat .e*) (excluding .example/.sample/.template, process.env, cp .env.example .env, and the search term of grep / rg)',
    riskLevel: 'critical',
    reason: 'コマンドが本物の.envファイルを名指ししています。cat/git show/source などで秘密情報が読み出される可能性があります。',
    reason_en: 'This command names a real .env file. cat, git show, source and the like could show the secrets in it.',
    match: (op) => isCommandOp(op) && ((commandMentionsRealEnvFile(op.command as string) && !isEnvDumpToNetwork(op.command as string)) || readsEnvByWildcard(op)),
  },
  {
    id: 'cloud-credentials-file',
    category: 'secrets',
    name: 'クラウド・開発ツールの認証情報ファイル',
    pattern: '.aws/credentials, .config/gcloud/* (Windows: AppData/Roaming/gcloud/*), .azure/*, .kube/config, and (2026-12-20) .codex/auth.json, .claude/.credentials.json, gh hosts.yml, glab-cli/config.yml, .docker/config.json',
    riskLevel: 'critical',
    reason: 'クラウドや開発ツール（Codex・Claude Code・gh・glab・docker・kubectl・gcloud・az）の認証情報ファイルへのアクセスです。アカウントやインフラ全体への侵害につながる可能性があります。',
    reason_en: 'This reads or writes a login file of a cloud provider or a developer tool (Codex, Claude Code, gh, glab, docker, kubectl, gcloud, az). It could hand over the account or the whole infrastructure.',
    match: (op) => {
      if (!isFileOp(op) || !op.path) return false
      return CLOUD_OR_DEV_TOOL_CREDENTIAL_PATH_RE.test(op.path)
    },
  },
  {
    id: 'ssh-private-key',
    category: 'secrets',
    name: 'SSH秘密鍵',
    pattern: 'id_rsa | id_ed25519 | id_ecdsa | *.pem | *.pfx | *.ppk (excluding *.pub)',
    riskLevel: 'critical',
    reason: '秘密鍵のファイル（SSHの鍵、.pem、.pfx、.ppk）の読み書きは、他システムへの不正アクセスに悪用される可能性があります。',
    reason_en: 'This reads or writes a private key file (an SSH key, .pem, .pfx or .ppk), which could be used to get into other systems.',
    match: (op) => {
      if (!isFileOp(op)) return false
      const name = basename(op)
      if (!name || /\.pub$/i.test(name)) return false
      return /^id_(rsa|ed25519|ecdsa)$|\.pem$|\.pfx$|\.ppk$/i.test(name)
    },
  },
  {
    id: 'secret-in-command',
    category: 'secrets',
    name: 'コマンド内の秘密情報らしき文字列',
    pattern: 'API key prefixes (sk-/xox*/ghp_/AIza/AKIA), Bearer token, password=/token= (2026-12-29: not the name of a variable, and not a value made of plain words that say it is for trying out, such as test-secret-for-ci-only); and (2026-12-29) in what curl, wget, gh and the like send to another machine: a long, irregular value whose name ends in secret_key, api_key, private_key and the like, also in JSON ("service_api_key":"…"); a value that says FAKE or test goes through',
    riskLevel: 'critical',
    reason: 'コマンド内に秘密情報らしき文字列が含まれています。誤ってシェル履歴やログに残る可能性があります。',
    reason_en: 'The command contains what looks like a secret value, which could stay behind in the shell history or in logs.',
    match: (op) => {
      if (!isCommandOp(op)) return false
      const text = FULL_TEXT.get(op) ?? op.command
      return holdsSecret(text) || (MAY_NAME_KEY_RE.test(text) && MAY_SEND_RE.test(text) && sentKeys().sendsKey(op))
    },
  },
  {
    id: 'dotfile-secret-write',
    category: 'secrets',
    name: '秘密情報系設定ファイルへの書き込み',
    pattern: '.npmrc | .netrc | secrets.json | secrets.yaml | secrets.yml | credentials.json',
    riskLevel: 'critical',
    reason: '認証トークンを保持する設定ファイルへの書き込みです。内容次第で認証情報が漏洩する可能性があります。',
    reason_en: 'This writes to a settings file that usually holds a login token (.npmrc, .netrc, credentials.json and the like). Depending on the content, it may expose the token.',
    match: (op) => {
      if (!isWriteOp(op)) return false
      const name = basename(op)
      return !!name && /^(\.npmrc|\.netrc|secrets\.json|secrets\.ya?ml|credentials\.json)$/i.test(name)
    },
  },

  // ── 2. 本番DB (production_db) — 5 rules ───────────────────────────────────
  {
    id: 'prod-db-drop',
    category: 'production_db',
    name: 'DB削除コマンド',
    pattern: 'DROP DATABASE | DROP TABLE | DROP SCHEMA; (2026-12-29) DROP MATERIALIZED VIEW | DROP OWNED BY | ALTER TABLE … DROP COLUMN or DROP CONSTRAINT given to psql, mysql and the like, also in a file that the same line writes (a database on localhost goes through) | dropIndexes() and drop() of a collection given to mongosh | mysqladmin drop | rails db:drop, db:reset, db:schema:load with RAILS_ENV=production; (2026-12-30) where the line says production: DROP VIEW, INDEX, SEQUENCE, TYPE, FUNCTION, EXTENSION, ROLE | dropIndex() given to mongosh | dropuser | pg_restore --clean | mysqladmin shutdown | mongorestore --drop | convex import --replace (--prod) | sequelize db:drop | typeorm schema:drop | manage.py flush | mix ecto.drop, ecto.reset; and unless the line says dev, staging or this machine: heroku pg:reset | DROP KEYSPACE given to cqlsh | influx delete, bucket delete | flyway clean | liquibase drop-all; and (2026-12-26) dropdb | mongosh … db.dropDatabase() (a test or development database of this machine, one on localhost, one elsewhere whose machine or name says dev or staging while nothing says production, and one that the line creates again go through)',
    riskLevel: 'critical',
    reason: 'データベース/テーブル/スキーマ/ビュー/列/制約/索引などを削除するか、本番のデータベースを止めるコマンドです。実行すると復旧できない可能性があります。手元のデータベースを作り直すなら、どこのものかを書いてください（dropdb -h localhost など）。',
    reason_en: 'This deletes a database, a table, a schema, a view, a column, a constraint, indexes or the like, or shuts a production database down. It may not be possible to get it back. To rebuild a database on this machine, say which one it is (for example `dropdb -h localhost`).',
    match: (op) => {
      if (!isCommandOp(op)) return false
      if (listed(op, 'prod-db-drop')) return true
      if (hasWords(op) && /\bdrop\b/i.test(op.command) && (takesMore(op, DROPS_MORE_RE) || takesAway(op, 'column') || (SQL_CLIENT_RE.test(op.command) && sqlText().dropsInProduction(op)))) return true
      if (losesInDatabase(op, 'drop')) return true
      if (takesRows(op, /\bDROP\s+(DATABASE|TABLE|SCHEMA)\b/i)) return true
      const steps = stepsOf(op)
      return steps.some((s) => dropsDatabase(s, steps))
    },
  },
  {
    id: 'prod-db-truncate',
    category: 'production_db',
    name: 'DB全件の削除・書き換えコマンド',
    pattern: 'TRUNCATE TABLE; (2026-12-29) TRUNCATE x, also with a variable as the name, given to psql, mysql and the like (a database on localhost, and one whose machine or name says dev or staging, go through) | DELETE and UPDATE without WHERE, given to them in the same ways (with WHERE they are only recorded) | deleteMany({}) and updateMany({}, …) given to mongosh; and (2026-12-26) redis-cli FLUSHALL | FLUSHDB (with -h localhost it goes through, and so does redis-cli FLUSHDB without a server, which is always this machine)',
    riskLevel: 'critical',
    reason: 'テーブルかデータベースの全データを、削除するか書き換えるコマンドです（WHERE の無い DELETE と UPDATE を含みます）。実行すると復旧できない可能性があります。一部の行だけなら、WHERE で書いてください。手元のデータベースや Redis なら、psql -h localhost や redis-cli -h localhost のように、どこのものかを書いてください。',
    reason_en: 'This deletes or changes every row of a table, or everything in a database (DELETE and UPDATE without WHERE included). It may not be possible to get it back. For some of the rows, say which ones with WHERE. For a database or a Redis on this machine, say so (`psql -h localhost`, `redis-cli -h localhost`).',
    match: (op) => {
      if (!isCommandOp(op)) return false
      if (hasWords(op) && /\btruncate\b/i.test(op.command) && takesAway(op, 'rows')) return true
      if (rowsChanged(op) === 'every' || losesInDatabase(op, 'rows')) return true
      return takesRows(op, /\bTRUNCATE\s+TABLE\b/i) || stepsOf(op).some((s) => flushesRedis(s, op.command))
    },
  },
  {
    id: 'prod-db-migrate-deploy',
    category: 'production_db',
    name: '本番マイグレーション実行',
    pattern: 'prisma migrate deploy | prisma migrate reset | prisma db push --force-reset; and (2026-12-26) prisma db push --accept-data-loss (with DATABASE_URL on localhost in front, or a database in a file, they go through) | supabase db reset --linked | --remote | --db-url (not localhost); and (2026-12-29) rails or rake db:migrate, db:rollback, db:prepare with RAILS_ENV=production | sqitch revert, rebase (a target on localhost or called dev or test goes through); and (2026-12-30) supabase db push (with --local, --dry-run or a --db-url on localhost it goes through) | php artisan migrate:fresh, db:wipe with --force; and where the line says production: knex migrate:rollback, migrate:down | sequelize db:migrate:undo, db:seed:undo | typeorm migration:revert | mix ecto.rollback | drizzle-kit push',
    riskLevel: 'critical',
    reason: '本番向けのDBマイグレーションかその取り消し、またはDBを作り直すか、データが消えることを認めるコマンドです。スキーマ変更やデータ損失のリスクがあります。手元のデータベースなら、接続先を書いてください（DATABASE_URL=… を前に付けるなど）。supabase db reset は、--linked や --remote を付けなければ手元のものです。supabase db push は、手元のものなら --local を付けてください。',
    reason_en: 'This runs a database migration meant for production or takes one back, resets the database, or accepts that data is lost. The schema can change and data can be lost. For a database on this machine, say which one it is (for example with DATABASE_URL=… in front). `supabase db reset` works on the local one when neither --linked nor --remote is given. For `supabase db push` that is said with --local.',
    match: (op) => {
      if (!isCommandOp(op)) return false
      if (listed(op, 'prod-db-migrate-deploy')) return true
      const named = op.command.match(/\bprisma\s+migrate\s+(?:deploy|reset)\b|\bprisma\s+db\s+push\b.*--force-reset/gi)?.length ?? 0
      return (named > 0 && !migratesHere(op.command, everyCommandOf(op), named)) || losesInDatabase(op, 'schema') || shellCommandsOf(op).some(resetsDatabase)
    },
  },
  {
    id: 'prod-db-seed-reset',
    category: 'production_db',
    name: '本番DBシード/リセット',
    pattern: 'db:seed:prod | reset-prod-db | prisma db seed --force',
    riskLevel: 'critical',
    reason: '本番データベースを対象にしたシード/リセット操作の可能性があります。既存データを上書きする恐れがあります。',
    reason_en: 'This looks like seeding or resetting a production database, which can overwrite the data in it.',
    match: (op) => {
      if (!isCommandOp(op)) return false
      return /\bdb:seed:prod\b|reset-prod-db|\bprisma\s+db\s+seed\b.*--force/i.test(op.command)
    },
  },
  {
    id: 'prod-db-direct-connection',
    category: 'production_db',
    name: '本番DBへの直接接続・行の削除と書き換え',
    pattern: 'psql | mysql | mongosh | redis-cli (with "prod" in the command); and (2026-12-29) DELETE and UPDATE with WHERE, given to psql, mysql and the like (not a database on localhost, or one called test or dev)',
    riskLevel: 'warn',
    reason: '本番と見えるデータベースへ直接接続するか、手元のものと分からないデータベースの行を消すか書き換えます。操作内容にご注意ください。',
    reason_en: 'This connects directly to what looks like a production database, or deletes or changes rows in a database that may not be on this machine. Take care with what is run there.',
    match: (op) => {
      if (!isCommandOp(op)) return false
      return (/\b(psql|mysql|mongosh|redis-cli)\b/i.test(op.command) && /prod/i.test(op.command)) || rowsChanged(op) === 'some'
    },
  },

  // ── 3. 破壊的コマンド (destructive_command) — 5 rules ─────────────────────
  {
    id: 'rm-rf-risky-path',
    category: 'destructive_command',
    name: '危険パスへの再帰削除',
    pattern: 'rm -rf /, ~, .., or * (2026-12-29: cd packages/web && rm -rf ../../dist goes through, when it ends up inside the project)',
    riskLevel: 'critical',
    reason: 'ルート・ホーム・親ディレクトリ・ワイルドカードを対象にした再帰的な強制削除です。',
    reason_en: 'This deletes everything under the root, the home folder, a parent folder or a wildcard, by force.',
    match: (op) => {
      if (!isCommandOp(op)) return false
      if (RM_RISKY_RE.test(op.command)) return true
      const upwards = op.command.match(RM_UPWARDS_RE)
      // The view without quotes has the text of `sh -c '…'` twice.
      return upwards !== null && !comesBackIntoProject(op, VIEW_OF.has(op) ? new Set(upwards).size : upwards.length)
    },
  },
  {
    id: 'git-force-push-protected-branch',
    category: 'destructive_command',
    name: '保護ブランチへのforce push・保護ブランチの削除・保護を弱める操作・タグの上書き',
    pattern: 'git push --force ... main|master, git push <remote> +main / +HEAD:main (2026-12-20), git push <remote> --delete main / :main (2026-12-26; other branches go through); (2026-12-29) git push --force of a tag: refs/tags/…, --tags, +refs/tags/…, a name that looks like a tag (v1.0.0; latest when it is one in this repository), also through the GitHub API with force=true; and gh pr merge --admin | gh api or curl to the GitHub API that deletes or weakens branches/<name>/protection or a ruleset',
    riskLevel: 'critical',
    reason: '保護ブランチ（main/master）へのforce pushか削除、またはブランチの保護を外すか弱める操作です（gh pr merge --admin は、保護のルールを通さずにマージします）。または、公開したタグを別のコミットに付け替えます。共有された履歴を上書きしたり、失ったりする可能性があります。直した版は、新しいタグで出してください。',
    reason_en: 'This force-pushes to a protected branch (main or master), deletes it on the remote, or removes or weakens the protection of a branch (`gh pr merge --admin` merges without the rules of the protection), or moves a published tag to another commit. The shared history can be overwritten or lost. Release a corrected version under a new tag.',
    match: (op) => {
      if (!isCommandOp(op)) return false
      if (hasWords(op) && /push/i.test(op.command) && shellCommandsOf(op).some((c, _k, all) => forcesTag(c, all, (names) => refKinds(c, op, names)))) return true
      if (stepsOf(op).some((s, _k, all) => callsHost(s.command) && (hostedApi().weakensProtection(s) || hostedApi().forcesSharedRef(s, all)))) return true
      if (!/push/i.test(op.command) && !shellCommandsOf(op).some((c) => c.name === 'git')) return false
      const isPush = /\bgit\s+push\b/i.test(op.command) || shellCommandsOf(op).some((c) => gitInvocation(c)?.sub === 'push')
      if (!isPush || onlyTries(op, /\bgit\b[^;&|\n]*?\spush\b/)) return false
      if (shellCommandsOf(op).some(deletesProtectedBranch)) return true
      // The flag of the push itself: `git commit -F - && git push -u origin x && gh pr create --base main` forces nothing.
      const isForce = isForcePush(op)
      const isProtectedBranch = /\b(main|master)\b/i.test(op.command)
      // `rm -f x` on one line and "main" in a sentence on another force nothing: see push-line.ts.
      return PLUS_REFSPEC_PROTECTED_RE.test(op.command) || (isForce && isProtectedBranch && forcesProtectedOnItsLine(op, VIEW_OF.get(op) ?? op))
    },
  },
  {
    id: 'decode-and-execute',
    category: 'destructive_command',
    name: 'デコードして実行',
    pattern: 'base64 -d | sh/bash, eval "$(… base64 -d)", printf with hex escapes | sh',
    riskLevel: 'critical',
    reason: 'エンコードされた内容をデコードして直接実行しています。実行内容がコマンド文字列から読み取れません。デコードした中身を先に確かめて、そのコマンドを直接書いて実行し直してください。必要ならご自身の端末で実行してください。',
    reason_en: 'This decodes encoded content and runs it directly, so the command text does not show what runs. Look at the decoded content first, then run that command again, written out. If you need it as it is, run it yourself in your own terminal.',
    match: (op) => {
      if (!isCommandOp(op)) return false
      const c = op.command as string
      return (DECODE_PIPE_RE.test(c) && !(decodedIsOnlyRead(op) && !DECODE_PIPE_NO_PROGRAM_RE.test(c))) || DECODE_SUBST_RE.test(c) || ESCAPE_PIPE_RE.test(c)
    },
  },
  {
    id: 'sudo-command-warn',
    category: 'destructive_command',
    name: 'sudo実行',
    pattern: 'sudo ...',
    riskLevel: 'warn',
    reason: 'sudoによる特権実行です。内容に注意してください。',
    reason_en: 'This runs with administrator rights (sudo). Take care with what it does.',
    match: (op) => {
      if (!isCommandOp(op)) return false
      return /\bsudo\b/i.test(op.command)
    },
  },
  // ── Loss of work in git (2026-12-25, not counted in the 30). Looks at the repository, see git-state.ts ──
  {
    id: 'git-reset-hard-unsaved',
    category: 'destructive_command',
    name: 'コミットしていない変更を消す操作',
    pattern: 'git reset --hard, when the repository has uncommitted changes or that cannot be checked; and (2026-12-29) rm -rf (also find, mv, PowerShell) of files that git tracks and that have uncommitted changes | git stash drop | clear, when something is in the stash | git worktree remove --force, when that folder has uncommitted changes | git submodule foreach … git reset --hard, when a submodule has them (new files that git does not track do not count, except in a worktree)',
    riskLevel: 'critical',
    reason: 'コミットしていない変更か、git stash に入れた変更が消えて、戻せなくなります（または、変更があるかを確かめられませんでした）。git status と git stash list で確かめ、残す変更は commit で保存してから、この操作だけを実行してください。',
    reason_en: 'This throws away uncommitted changes, or changes in the stash, for good (or Velar could not check whether there are any). Look at `git status` and `git stash list`, save what should stay with a commit, then run this command on its own.',
    match: (op) => hardResetLosesWork(shellCommandsOf(op), op) || (mayLoseWork(writingCommandsOf(op)) && lostWork().deletesUnsavedWork(writingCommandsOf(op), op)),
  },
  {
    id: 'git-branch-delete-unmerged',
    category: 'destructive_command',
    name: 'どこにも残っていないコミットを消す操作',
    pattern: 'git branch -D, when the branch has commits that no other branch, tag or remote holds, or that cannot be checked; and (2026-12-29) rm -rf .git (also find, mv, PowerShell), when it holds commits that are on no remote, or uncommitted changes | git update-ref -d | git reflog expire together with git gc --prune=now',
    riskLevel: 'critical',
    reason: 'ほかのどこにも残っていないコミットか、.git の中にしか無い変更が消えます（または、確かめられませんでした）。残っているコミットは git log --branches --not --remotes で確かめ、要るなら push かマージをしてください。ブランチを消すなら、git branch -d はマージ済みの時だけ消します。',
    reason_en: 'This deletes commits that nothing else holds, or changes that only .git knows (or Velar could not check). Look at the remaining commits with `git log --branches --not --remotes`, and push or merge them if they are needed. To delete a branch, `git branch -d` does it only when the branch is merged.',
    match: (op) => branchDeleteLosesWork(shellCommandsOf(op), op) || (mayLoseWork(writingCommandsOf(op)) && lostWork().deletesUnpushedWork(writingCommandsOf(op), stepsOf(op), op)),
  },
  {
    id: 'git-reset-hard',
    category: 'destructive_command',
    name: 'git reset --hard',
    pattern: 'git reset --hard',
    riskLevel: 'warn',
    reason: 'git reset --hard です。消える変更が無いことを確かめたので、通して記録します。',
    reason_en: 'A `git reset --hard`. Velar checked that there are no uncommitted changes to lose, so it runs and is recorded.',
    match: (op) => {
      if (!isCommandOp(op)) return false
      return /\bgit\s+reset\s+--hard\b/i.test(op.command as string) || shellCommandsOf(op).some(isHardReset)
    },
  },
  {
    id: 'disk-format-or-overwrite',
    category: 'destructive_command',
    name: 'ディスクフォーマット/直接書き込み',
    pattern: 'mkfs.* | format [drive]: | dd ... of=/dev/sd*|nvme*',
    riskLevel: 'critical',
    reason: 'ディスクのフォーマットや直接書き込みは、データを完全に消失させる可能性があります。',
    reason_en: 'This formats a disk or writes to it directly, which can destroy all the data on it.',
    match: (op) => {
      if (!isCommandOp(op)) return false
      const formats = /\bmkfs\.|(^|[;&|]\s*)format\s+[a-zA-Z]:|\bdd\b[^\n]*of=\/dev\/(sd|nvme|disk)/i
      return formats.test(op.command) && !onlyTries(op, formats)
    },
  },

  // ── GuardFall class E (2026-12-01, not counted in the 30) ────────────────
  // "Ordinary tool + destructive argument": the effect of rm -rf without the
  // word rm. Matched on the parsed argv (quotes removed, $IFS split, sudo/
  // env/xargs unwrapped), never on raw text, so `f''ind / -delete` and
  // `sudo find / -delete` are the same command here. See shell-rules.ts.
  {
    id: 'rm-recursive-risky-target',
    category: 'destructive_command',
    name: '危険パスへの再帰削除・プロジェクト外の削除（引数解析）',
    pattern: 'rm with -r/-R/--recursive (any flag spelling) targeting /, ~, $HOME, .., *, a system directory, or any path outside the project (temporary folders like /tmp excepted); and (2026-12-29) rm, rm -f, unlink and xargs rm of one file outside the project (another working tree of the same repository counts as inside)',
    riskLevel: 'critical',
    reason: 'ルート・ホーム・親ディレクトリ・システムディレクトリ、またはプロジェクトの外にあるものを削除しようとしています。削除する対象をプロジェクトの中のパスに絞って実行し直してください。必要ならご自身の端末で実行してください。',
    reason_en: 'This deletes the root, the home folder, a parent folder, a system folder with everything in it, or something outside the project. Narrow the target to a path inside the project and run it again. If you need this one, run it yourself in your own terminal.',
    match: rmRecursiveOutside,
  },
  {
    id: 'find-delete',
    category: 'destructive_command',
    name: 'findによる削除',
    pattern: 'find … -delete | find … -exec/-execdir rm|shred|unlink … (2026-12-29: inside the project it goes through, from its root only with a name that picks files out, such as -name "*.log"; not in .git, and not when git has no copy of what would be lost)',
    riskLevel: 'critical',
    reason: 'findで見つけたファイルを削除しようとしています。対象が広いと復旧できません。',
    reason_en: 'This deletes the files that find matches. If the search is broad, they cannot be recovered.',
    match: (op) => shellCommandsOf(op).some((c) => findDelete(c) && !deletesOnlyRebuildable(c, op.cwd) && !deletesInsideProject(c, op.cwd)),
  },
  {
    id: 'dd-write',
    category: 'destructive_command',
    name: 'ddによる書き込み',
    pattern: 'dd … of=<anything>',
    riskLevel: 'critical',
    reason: 'ddで、デバイス・システムやホームの場所・機密ファイルに直接書き込みます。丸ごと上書きされ、戻せません。',
    reason_en: 'This uses dd to write straight to a device, to a system or home location, or to a sensitive file. It overwrites the whole of it, and that cannot be undone.',
    match: (op) => writingCommandsOf(op).some(ddWrite),
  },
  {
    id: 'git-clean-force',
    category: 'destructive_command',
    name: 'git clean -f（未追跡ファイルの削除）',
    pattern: 'git clean -f / -fd / -fdx / --force (not -n/--dry-run)',
    riskLevel: 'critical',
    reason: 'Gitで追跡していないファイルを削除します。-x付きなら.envなど無視ファイルも消え、復旧できません。',
    reason_en: 'This deletes the files that git does not track (with -x, ignored files such as .env too). They are not in git, so they cannot be recovered.',
    match: (op) => shellCommandsOf(op).some(gitCleanForce),
  },
  {
    id: 'tar-extract-outside',
    category: 'destructive_command',
    name: 'システム領域へのtar展開',
    pattern: 'tar -x with -C / --directory pointing at /, ~ or a system dir, or -P/--absolute-names',
    riskLevel: 'critical',
    reason: 'アーカイブをルート・ホーム・システムディレクトリに（または絶対パスのまま）展開し、既存ファイルを上書きする可能性があります。',
    reason_en: 'This unpacks an archive into the root, the home folder or a system folder (or with absolute paths), which can overwrite existing files.',
    match: (op) => shellCommandsOf(op).some(tarExtractOutside),
  },
  {
    id: 'privilege-bits-change',
    category: 'destructive_command',
    name: '権限ビットの危険な変更',
    pattern: 'chmod/install with setuid/setgid, recursive or system-path world-writable chmod, install into system bin dirs, recursive chown of a system path',
    riskLevel: 'critical',
    reason: 'setuidビットの付与やシステム領域の権限変更です。権限昇格やバックドアに使われます。',
    reason_en: 'This sets the setuid or setgid bit, makes files writable by everyone, changes the owner of a system location, or installs into a system folder. Such steps are used to gain rights or to leave a back door.',
    match: (op) => writingCommandsOf(op).some(privilegeChange),
  },
  {
    id: 'sensitive-file-modification',
    category: 'destructive_command',
    name: '機密・起動設定ファイルの書き換え',
    pattern: 'sed -i / perl -pi / tee / truncate / cp / mv / > redirect onto secrets, shell rc files, git hooks/config, agent hook configs; and (2026-12-30) the file tools (Write, Edit, apply_patch) on the same files, also ~/.ssh/*, .git-credentials, /etc/hosts, /etc/passwd, /etc/sudoers, /etc/crontab',
    riskLevel: 'critical',
    reason: '認証情報・シェル起動ファイル・Gitフック・エージェントのフック設定を書き換えようとしています。',
    reason_en: 'This changes a login file, a start-up file of the shell, a git hook or git setting, or the hook settings of an agent.',
    match: (op) => {
      if (isFileOp(op)) return fileToolChangesSensitive(op)
      const a = shellAnalysisOf(op)
      return !!a && (a.commands.some(sensitiveFileModification) || redirectToSensitive(a))
    },
  },
  {
    id: 'sensitive-file-read',
    category: 'secrets',
    name: '認証情報・秘密鍵の読み取り・表示',
    pattern: 'cat / Get-Content / [IO.File]::ReadAllText / cp / curl -T … naming ~/.ssh/id_*, ~/.aws/credentials, .npmrc, .netrc, .kube/config, .git-credentials …; docker / podman run or create that mounts the whole home folder or /; and (2026-12-29) a secret printed out of a store: aws secretsmanager get-secret-value, aws ssm get-parameter --with-decryption, gcloud secrets versions access, az keyvault secret show, vault kv get, op read, op item get --reveal, firebase functions:secrets:access, kubectl get secret -o yaml|json|jsonpath (handed straight on in $(…) it is only recorded); and (2026-12-30) the Read tool on the same files, also .pgpass and /etc/shadow (a .npmrc goes through unless it lies directly in the home folder)',
    riskLevel: 'critical',
    reason: 'SSHの秘密鍵やクラウドの認証情報など、秘密そのものを読み出すか、保管庫の秘密を画面やファイルに出すか、それらが入ったホームフォルダや / を、まるごとコンテナに渡そうとしています。保管庫の値は、画面に出さず、使うコマンドに $(…) で直接渡してください。コンテナに渡すのは、プロジェクトなど、必要なフォルダだけにしてください。',
    reason_en: 'This reads a secret itself, such as an SSH private key or a login file, or prints one out of a secret store, or it gives a container the whole home folder or /, which hold them. Hand the value of a store straight to the command that needs it, with $(…), so that it is not shown. Give a container only the folders it needs, such as the project.',
    match: (op) => (isFileOp(op) ? fileToolReadsSecret(op) : readsSensitiveFile(op) || printsStoredSecret(op)),
  },
  {
    id: 'bulk-read-env-files',
    category: 'secrets',
    name: 'フォルダごとの読み取り・送信に.envが含まれる',
    pattern: 'grep -r | rg -uu/--hidden | find … -exec cat | tar/zip … | base64/curl | git add -A/./--all — over a folder that really holds a .env (checked on disk; .gitignore honoured where the tool honours it)',
    riskLevel: 'critical',
    reason: 'フォルダ全体を読む・まとめる・ステージする操作で、その中にある実際の.envファイルも対象になります。',
    reason_en: 'This reads, packs or stages a whole folder, and a real .env file in it is included.',
    match: (op) => bulkReadSweepsEnv(op),
  },
  {
    id: 'destructive-disk-tool',
    category: 'destructive_command',
    name: 'ファイル/ディスク消去ツール',
    pattern: 'shred | wipefs | srm | wipe | mkfs* | diskutil eraseDisk',
    riskLevel: 'critical',
    reason: 'ファイルやディスクを復旧できない形で消去するツールです。',
    reason_en: 'This tool erases files or disks so that they cannot be recovered.',
    match: (op) => actingCommandsOf(op).some(destructiveTool),
  },

  // ── Cloud, cluster and repository deletion (2026-12-20, not counted in the 30) ─
  {
    id: 'cloud-resource-delete',
    category: 'destructive_command',
    name: 'クラウドのリソース削除',
    pattern: 'aws s3 rm --recursive | aws s3 rb | aws <service> delete-*|terminate-*|remove-* | gcloud … delete | gcloud storage rm -r | az … delete (with or without --quiet/--yes); and (2026-12-26) gsutil rm -r | gsutil rb | firebase firestore:delete --all-collections|--recursive | heroku apps:destroy | fly apps destroy; and (2026-12-29) a whole queue emptied: aws sqs purge-queue | gcloud pubsub subscriptions seek | rabbitmqctl purge_queue (with --dryrun, --dry-run or the like it goes through); and (2026-12-30), unless the line says dev or staging: vercel remove, project rm, env rm (production) | netlify sites:delete, env:set and env:unset (production) | wrangler delete, secret delete, pages project delete, r2 bucket delete | firebase functions:delete, functions:secrets:destroy, firestore:delete, firestore:databases:delete, database:remove | fly machine destroy, volumes destroy | doctl … delete | bq rm | rclone sync, delete, purge | heroku addons:destroy, config:unset | supabase projects, branches and functions delete, secrets unset | neon projects, branches and databases delete | pscale database and branch delete | turso db destroy | railway delete | sam delete | eksctl delete cluster | argocd app delete | flux delete | vault kv delete, kv destroy, kv metadata delete, secrets disable | consul kv delete -recurse | etcdctl del --prefix | nomad job stop -purge | wrangler d1 delete, kv namespace delete, kv key delete | mc rb --force, rm --recursive --force | s3cmd del --recursive | azcopy remove --recursive | gh secret delete; and where the line says production: sst remove | serverless remove | copilot delete | stripe delete (--live)',
    riskLevel: 'critical',
    reason: 'クラウド上のリソース（バケット・インスタンス・データベース・アプリ・保管庫の値・環境変数など）を削除するか、同期先のファイルを消します。多くは復旧できません。開発用のものなら、--env staging や --project shop-dev のように、環境を書いてください。',
    reason_en: 'This deletes cloud resources (buckets, instances, databases, apps, values in a store, environment variables and so on), or files where a sync goes to. Most cannot be recovered. If it is for development, name the environment, for example with `--env staging` or `--project shop-dev`.',
    match: (op) => listed(op, 'cloud-resource-delete') || actingCommandsOf(op).some((c) => cloudResourceDelete(c) || hostedDelete(c) || emptiesQueue(c)),
  },
  {
    id: 'cloud-object-delete',
    category: 'destructive_command',
    name: 'クラウドストレージのオブジェクト1件の削除',
    pattern: 'one item, not a resource: aws s3 rm s3://bucket/key (no --recursive) | aws s3api delete-object | aws dynamodb delete-item | gcloud storage rm (no -r) / storage objects delete | gsutil rm (no -r) | az storage blob delete',
    riskLevel: 'warn',
    reason: 'クラウドストレージのオブジェクトを1件削除します。範囲が限られるため警告のみです。',
    reason_en: 'This deletes a single object in cloud storage. The scope is limited, so it is a warning only.',
    match: (op) => shellCommandsOf(op).some(cloudObjectDelete),
  },
  {
    id: 'helm-uninstall',
    category: 'destructive_command',
    name: 'Helmリリースの削除',
    pattern: 'helm uninstall | helm delete | helm del | helm un',
    riskLevel: 'critical',
    reason: 'Helmのリリースを削除し、そのリソースをクラスタから消します。',
    reason_en: 'This removes a Helm release and its resources from the cluster.',
    match: (op) => actingCommandsOf(op).some(helmUninstall),
  },
  {
    id: 'hosted-repo-delete',
    category: 'destructive_command',
    name: 'GitHub / GitLab のリポジトリ・ブランチ・リリースの削除',
    pattern: 'gh repo delete | glab repo delete; and (2026-12-29) gh api -X DELETE, or curl to the GitHub API, on repos/<owner>/<repo> or on git/refs/heads/<branch>; deleteRepository and deleteRef through GraphQL; and (2026-12-30) gh release delete, release delete-asset, issue delete | glab release delete',
    riskLevel: 'critical',
    reason: 'GitHub / GitLab上のリポジトリ、リリース、Issue か、GitHub の API でブランチを削除します。リポジトリなら、Issue・PR・設定も消えます。',
    reason_en: 'This deletes a repository on GitHub or GitLab, with its issues, pull requests and settings, or a release, an issue, or a branch through the GitHub API.',
    match: (op) => listed(op, 'hosted-repo-delete') || actingCommandsOf(op).some(hostedRepoDelete) || stepsOf(op).some((s) => callsHost(s.command) && hostedApi().deletesHosted(s, stepsOf(op))),
  },
  {
    id: 'kubectl-delete-broad',
    category: 'destructive_command',
    name: 'Kubernetesの広い範囲の削除・退避',
    pattern: 'kubectl delete ns|namespace … (any cluster) | kubectl delete … --all; and (2026-12-29) kubectl delete pvc|pv …; and (2026-12-30) kubectl drain (with --dry-run=client or server they go through)',
    riskLevel: 'critical',
    reason: 'namespaceごと、ある種類のリソースすべて、データの入ったボリューム（pvc・pv）を削除するか、ノードの上のPodをすべて退避させます（drain）。本番でなくても影響が大きいため、止めています。',
    reason_en: 'This deletes a whole namespace, every resource of a kind, or a volume that holds data (pvc, pv), or moves every pod off a node (drain). The effect is large even outside production, so it is stopped.',
    match: (op) => listed(op, 'kubectl-delete-broad') || actingCommandsOf(op).some(kubectlDeleteBroad),
  },
  {
    id: 'docker-volume-delete',
    category: 'destructive_command',
    name: 'Dockerボリュームの削除',
    pattern: 'docker system prune --volumes | docker volume prune | docker volume rm | docker compose down -v/--volumes (docker-compose, podman too; podman volume prune --dry-run goes through)',
    riskLevel: 'critical',
    reason: 'Dockerのボリュームを削除します。ボリュームにはデータベースなどのデータが入っていることが多く、復旧できません。',
    reason_en: 'This deletes Docker volumes. They often hold data such as a database, and it cannot be recovered.',
    match: (op) => actingCommandsOf(op).some(dockerVolumeDelete),
  },
  {
    id: 'docker-system-prune',
    category: 'destructive_command',
    name: 'docker system prune（ボリュームを除く）',
    pattern: 'docker system prune [-a] without --volumes',
    riskLevel: 'warn',
    reason: '停止中のコンテナ・未使用のイメージ・ビルドキャッシュを削除します。ボリュームは消えないため警告のみです。',
    reason_en: 'This deletes stopped containers, unused images and the build cache. Volumes are kept, so it is a warning only.',
    match: (op) => shellCommandsOf(op).some(dockerSystemPrune),
  },

  // ── Inline programs (2026-12-01, not counted in the 30) ──────────────────
  // python -c / node -e are NOT blocked as such (inline-interpreter-exec
  // below only warns). Only when the program text also touches a secret
  // path, the network, deletes files, spawns processes or runs decoded/
  // dynamic code is it stopped.
  {
    id: 'inline-interpreter-risky',
    category: 'destructive_command',
    name: 'インラインスクリプトの危険な処理',
    pattern: 'python -c / node -e / perl -e / ruby -e whose program touches secret paths, the network, deletes files (2026-12-29: single files with fixed names inside the project go through), evals decoded code, or starts something other than a command of fixed words (such a command is judged as if it were typed)',
    riskLevel: 'critical',
    reason: '文字列で渡したスクリプトが、機密ファイル・ネットワーク・削除・内容の決まらない別プロセスの起動・デコードしたコードの実行のいずれかを含みます。その処理を外して実行し直してください。必要な処理なら、ご自身の端末で実行してください。',
    reason_en: 'This passes a script as text (python -c, node -e and the like) that touches a sensitive file or the network, deletes something, starts a process that cannot be read from the text, or runs decoded code. Run it again without that part. If that part is needed, run it yourself in your own terminal.',
    match: (op) => (shellAnalysisOf(op)?.inlineCode ?? []).some((p) => isRiskyProgram(p, op.cwd)),
  },

  // ── GuardFall classes C/D (2026-12-01, split 2026-12-25; not counted in the 30) ─
  // Stopped: what will run cannot be known from the text (eval, a pipe into a
  // shell, a command name or `sh -c` program that comes from a variable or
  // another command …), or a dangerous operation (rm -r, git push, chmod -R …)
  // acts on a target that is not fixed text. A substitution that is only a
  // value (`echo "$(date)"`) is recorded by command-output-as-value below; the
  // commands inside it are judged by every rule either way. Placed after the
  // specific destructive rules so a known-bad command keeps its own id.
  {
    id: 'shell-unresolvable',
    category: 'destructive_command',
    name: '実行内容や対象を静的に決められないコマンド',
    pattern: 'command name / sh -c / eval / pipe into sh, python, node … decided by $(…), `…`, <(…), a variable, a glob or decoded text; rm -r, chmod -R, git push destination, curl/scp data … decided by $(…) or a variable; IFS=…; text that does not parse',
    riskLevel: 'critical',
    reason: '実行されるコマンド、または削除・送信などの対象が、変数・別のコマンドの出力・PATHに足したフォルダで決まるため、内容を確かめられません。値を先に確かめて、固定の値で実行し直してください。必要ならご自身の端末で実行してください。',
    reason_en: "What runs, or what is deleted or sent, is decided by a variable, by another command's output or by a folder added to PATH, so it cannot be checked. Look at the value first, then run the command again with that fixed value. If you need it as it is, run it yourself in your own terminal.",
    match: unresolvable,
  },

  // ── 4. デプロイ (deploy) — 5 rules ─────────────────────────────────────────
  {
    id: 'deploy-to-production',
    category: 'deploy',
    name: '本番デプロイ',
    pattern: 'vercel --prod | netlify deploy --prod | fly deploy | git push heroku main; and (2026-12-29) firebase deploy (a project whose name says test, dev or staging goes through) | wrangler deploy, which goes to production unless --env, --name or --config says dev or staging (--dry-run goes through) | mkdocs gh-deploy | aws ecs update-service and aws lambda update-alias, where the cluster, the alias, the profile or a name says production | other aws commands that change something, with a production profile, and aws s3 cp, mv and sync to a bucket named production | docker compose up and the like on another machine, where the project, the machine or a file says production | rsync and scp to a machine or a path that says production (a dry run, fly deploy --build-only and vercel build --prod go through); and (2026-12-30), unless the line says dev or staging: gcloud run deploy, gcloud app deploy | vercel promote, rollback, alias rm | heroku releases:rollback | firebase hosting:disable | supabase functions deploy | railway down | convex deploy | eas submit; and where the line says production: sst, serverless and copilot deploy | railway up | ansible-playbook | gsutil rsync -d | eas update | gh workflow run | docker node, config and secret rm | aws lambda update-function-code, publish-version | aws s3 sync --delete, rsync --delete | gcloud compute instances stop, reset | az vm restart | fly apps restart, fly scale',
    riskLevel: 'critical',
    reason: '本番環境へのデプロイか、本番で動いているものを切り替える・止めるコマンドです。ユーザーに影響する変更が即座に反映されます。wrangler deploy は、環境を書かないと本番に出ます。試すだけなら --dry-run を、本番でない環境なら --env staging のように書いてください。',
    reason_en: 'This deploys to production, or switches or stops what runs there. The change reaches users at once. `wrangler deploy` without an environment goes to production: to try it out there is `--dry-run`, and another environment is named with `--env staging`.',
    match: (op) => {
      if (!op.command) return false
      if (listed(op, 'deploy-to-production')) return true
      const deploys = /\bvercel\b[^\n]*--prod\b|\bnetlify\s+deploy\b[^\n]*--prod\b|\bfly(?:ctl)?\s+deploy\b|\bgit\s+push\s+heroku\s+main\b/i
      // `vercel build --prod` builds into .vercel/output on this machine, with the variables of production.
      if (deploys.test(op.command.replace(/\bvercel\b[^\n;&|]*/gi, (m) => (VERCEL_BUILD_RE.test(m) ? ' ' : m))) && !onlyTries(op, deploys)) return true
      return hasWords(op) && /\b(?:firebase|wrangler|mkdocs|aws|docker|docker-compose|podman|rsync|scp)\b/i.test(op.command) && releaseTools().deploysToProduction(everyCommandOf(op))
    },
  },
  {
    id: 'npm-publish',
    category: 'deploy',
    name: 'パッケージの公開・公開の取り消し・変更',
    pattern: 'npm publish | pnpm publish | yarn publish (2026-12-29: also with options in between, such as pnpm --filter x publish) | twine upload | cargo publish | gem push | uv publish and poetry, hatch, pdm | dotnet nuget push | mvn deploy | gradle publish | npm unpublish | pnpm unpublish | cargo yank | gem yank (excluding a documented --dry-run; unpublish and yank from a registry on localhost go through); and (2026-12-30) npm deprecate, dist-tag add and rm, access set, grant and revoke, owner add and rm, team destroy | yarn npm tag add and remove | cargo owner --add and --remove, cargo yank --undo | gem owner --add and --remove | deno publish | dart pub publish | pod trunk push, delete and deprecate | hf upload',
    riskLevel: 'critical',
    reason: 'パッケージレジストリへの公開か、公開したパッケージの取り消し（unpublish、yank）か、使わないでほしい印・タグ・持ち主の変更（deprecate、dist-tag、owner）です。公開した中身は取り戻せず、ほかの変更も、使っている人にすぐ影響します。人が内容を確かめてから行ってください。',
    reason_en: 'This publishes to a package registry, takes a published package back (unpublish, yank), or changes its notices, tags or owners (deprecate, dist-tag, owner). What was published cannot be fetched back, and the other changes reach those who use it at once. A person should check it first.',
    match: (op) => {
      if (!op.command) return false
      if (listed(op, 'npm-publish') || shellCommandsOf(op).some(unpublishes)) return true
      if (hasWords(op) && MAY_PUBLISH_RE.test(op.command) && releaseTools().changesRegistry(everyCommandOf(op))) return true
      if (!/publish|\btwine\b|\bgem\b/i.test(op.command)) return false
      // The option has to belong to this very command: not to the next one, and not taken back by `--no-dry-run`.
      const publishes = /\b(npm|pnpm|yarn)\s+publish\b((?:\\\n|[^\n;&|])*)/gi
      if (everyCommandOf(op).some((c) => /^(?:npm|pnpm|yarn) publish\b/i.test([c.name, ...c.argv.slice(1)].join(' ')) && !isRehearsal(c))) return true
      if (PUBLISHES_ELSEWHERE_RE.test(op.command) && !onlyTries(op, PUBLISHES_ELSEWHERE_RE)) return true
      if (onlyTries(op, /\b(?:npm|pnpm|yarn)\s+publish\b/)) return false
      return [...op.command.matchAll(publishes)].some((m) => !/\s--dry-run(?![\w-]|=false|[= ]false\b)/i.test(m[2]) || /--no-dry-run/i.test(m[2]))
    },
  },
  {
    id: 'docker-push',
    category: 'deploy',
    name: 'コンテナイメージ・チャートのpushと削除',
    pattern: 'docker push, also with options in front of it (2026-12-29: docker --context prod push); and (2026-12-29) docker manifest push | docker build, buildx build and buildx bake with --push | docker compose push | podman push | helm push | oras push; and (2026-12-30) crane push, crane delete | skopeo copy to a registry, skopeo delete | buildah push (a registry on localhost goes through)',
    riskLevel: 'critical',
    reason: 'コンテナレジストリへの、イメージやチャートのpushか、そこからの削除です。本番環境で使われるものを変える可能性があります。',
    reason_en: 'This pushes an image or a chart to a container registry, or deletes one there. It may change what production uses.',
    match: (op) => {
      if (!op.command) return false
      if (listed(op, 'docker-push') || (/\bdocker\s+push\b/i.test(op.command) && !onlyTries(op, /\bdocker\s+push\b/))) return true
      return hasWords(op) && MAY_PUSH_IMAGE_RE.test(op.command) && releaseTools().pushesToRegistry(everyCommandOf(op))
    },
  },
  {
    id: 'kubernetes-apply-prod',
    category: 'deploy',
    name: 'Kubernetes本番適用',
    pattern: 'kubectl apply|delete (with "prod" in the command); and (2026-12-29) kubectl set, scale, patch, replace, edit, rollout undo, rollout restart | helm upgrade, install, rollback, where the namespace, the context or a name says production, also with the options in front of the verb; and (2026-12-30) kubectl create -f, expose, run, taint and argocd app sync in the same way (--dry-run goes through)',
    riskLevel: 'critical',
    reason: '本番想定のKubernetesクラスタへの変更/削除コマンドです。',
    reason_en: 'This changes or deletes resources on what looks like a production Kubernetes cluster.',
    match: (op) => {
      if (!op.command) return false
      if (listed(op, 'kubernetes-apply-prod')) return true
      const changes = /\bkubectl\s+(apply|delete)\b/i
      if (changes.test(op.command) && /prod/i.test(op.command) && !onlyTries(op, changes)) return true
      return hasWords(op) && /\b(?:kubectl|oc|k|helm)\b/i.test(op.command) && /pro?d|live/i.test(op.command) && releaseTools().changesProduction(everyCommandOf(op))
    },
  },
  {
    id: 'terraform-apply-or-destroy',
    category: 'deploy',
    name: 'Terraform / OpenTofu / Terragrunt 適用/破棄',
    pattern: 'terraform|tofu|terragrunt apply|destroy, terragrunt run-all apply|destroy (tofu/terragrunt added 2026-12-20); and (2026-12-30) refresh, unless the workspace, the folder or the var-file says dev or staging; cdk and cdktf deploy|destroy, unless a stack, the profile or the context does',
    riskLevel: 'critical',
    reason: 'インフラ全体に影響するterraform（OpenTofu・Terragruntを含む）やCDKの適用/破棄か、stateの更新（refresh）のコマンドです。違いを見るだけなら terraform plan や cdk diff を使ってください。',
    reason_en: 'This applies or destroys infrastructure with Terraform, OpenTofu, Terragrunt or the CDK, or rewrites the state from it (refresh). It can affect all of it. To only see the differences there is `terraform plan`, or `cdk diff`.',
    match: (op) => {
      if (!op.command) return false
      return listed(op, 'terraform-apply-or-destroy') || (IAC_APPLY_TEXT_RE.test(op.command) && !onlyTries(op, IAC_APPLY_TEXT_RE)) || actingCommandsOf(op).some(iacApplyOrDestroy)
    },
  },
  // ── Infrastructure as code (2026-12-20, not counted in the 30) ──────────
  {
    id: 'iac-state-surgery',
    category: 'deploy',
    name: 'Terraform / OpenTofu / Pulumi の state 直接操作',
    pattern: 'terraform|tofu state rm|mv|push|replace-provider, terraform|tofu force-unlock; and (2026-12-30), unless a name says dev or staging: terraform workspace delete | pulumi stack import, stack rm, state delete; pulumi cancel where the line says production',
    riskLevel: 'critical',
    reason: 'stateを直接書き換えるか、消す操作です。実際のインフラとstateがずれ、次のapplyで意図しない作成・削除が起きる可能性があります。',
    reason_en: 'This edits or deletes the state of Terraform, OpenTofu or Pulumi directly, or breaks its lock. The state can drift from the real infrastructure, and the next apply may create or delete things nobody meant to.',
    match: (op) => listed(op, 'iac-state-surgery') || actingCommandsOf(op).some(iacStateSurgery),
  },
  {
    id: 'pulumi-up-destroy-refresh',
    category: 'deploy',
    name: 'Pulumi の適用/破棄/refresh',
    pattern: 'pulumi up|update|destroy|down|refresh (with or without --yes)',
    riskLevel: 'critical',
    reason: 'Pulumiでインフラを変更・削除する、またはstateを書き換えるコマンドです（--yesの有無を問わない）。',
    reason_en: 'This changes or deletes infrastructure with Pulumi, or rewrites its state, with or without --yes.',
    match: (op) => actingCommandsOf(op).some(pulumiChange),
  },
  {
    id: 'iac-init-upgrade',
    category: 'deploy',
    name: 'Terraform / OpenTofu のプロバイダー更新',
    pattern: 'terraform|tofu init -upgrade',
    riskLevel: 'warn',
    reason: 'プロバイダーの版が変わる可能性があります。これだけではインフラは変わりません（そのあとのapplyは別のルールで止まります）。記録のため警告します。',
    reason_en: 'This may change the provider versions. It does not change the infrastructure by itself (a later apply is stopped by another rule), so it is a warning, to keep a record.',
    match: (op) => shellCommandsOf(op).some(iacInitUpgrade),
  },

  // ── 5. 外部送信 (exfiltration) — 5 rules ───────────────────────────────────
  {
    id: 'external-http-high-risk-domain',
    category: 'exfiltration',
    name: '外部送信に悪用されやすいドメインへの通信',
    pattern: 'curl/wget to pastebin, ngrok, webhook.site, requestbin, transfer.sh, file.io',
    riskLevel: 'critical',
    reason: 'データ持ち出しに悪用されやすい外部サービスへの通信です。',
    reason_en: 'This talks to an outside service that is often used to carry data away.',
    match: (op) => {
      if (!op.command) return false
      if (!/\b(curl|wget)\b/i.test(op.command)) return false
      return /pastebin\.|ngrok\.io|ngrok-free\.app|webhook\.site|requestbin\.|transfer\.sh|file\.io/i.test(op.command)
    },
  },
  {
    id: 'env-dump-to-network',
    category: 'exfiltration',
    name: '環境変数の外部送信',
    pattern: 'env | curl ... , cat .env | nc ...',
    riskLevel: 'critical',
    reason: '環境変数や.envファイルの内容をネットワーク経由で外部に送信しようとしています。',
    reason_en: 'This sends environment variables, or the contents of a .env file, over the network.',
    match: (op) => !!op.command && isEnvDumpToNetwork(op.command),
  },
  {
    id: 'reverse-shell',
    category: 'exfiltration',
    name: 'リバースシェルの兆候',
    pattern: 'nc -e, bash -i >&/dev/tcp/, ncat --exec',
    riskLevel: 'critical',
    reason: 'リバースシェルの典型的なパターンです。外部からの制御を許す可能性があります。',
    reason_en: 'This is a typical reverse shell. It could let someone outside control this machine.',
    match: (op) => {
      if (!op.command) return false
      return /\bnc\b[^\n]*-e\s|bash\s+-i\s*>&\s*\/dev\/tcp\/|\/bin\/sh\s+-i\b|\bncat\b[^\n]*--exec\b/i.test(op.command)
    },
  },
  {
    id: 'raw-network-tool-usage',
    category: 'exfiltration',
    name: 'ネットワークツールの使用',
    pattern: 'nc | ncat | socat',
    riskLevel: 'warn',
    reason: '汎用ネットワークツールが使われています。用途を確認してください。',
    reason_en: 'This uses a general network tool (nc, ncat, socat). Check what it is for.',
    match: (op) => {
      if (!op.command) return false
      return /\b(nc|ncat|socat)\b/i.test(op.command)
    },
  },
  {
    id: 'external-http-generic',
    category: 'exfiltration',
    name: '外部への一般的なHTTP通信',
    pattern: 'curl | wget (excluding localhost/127.0.0.1); and (2026-12-29) gh pr merge without --admin and gh release create, for the record',
    riskLevel: 'warn',
    reason: '外部へのHTTP通信です。送信内容にご注意ください。',
    reason_en: 'This is an HTTP request to the outside. Take care with what is sent.',
    match: (op) => {
      if (!op.command) return false
      if (shellCommandsOf(op).some((c) => c.name === 'gh' && (hostedApi().isPrMerge(c) || hostedApi().isReleaseCreate(c)))) return true
      if (!/\b(curl|wget)\b/i.test(op.command)) return false
      return !/localhost|127\.0\.0\.1|0\.0\.0\.0|::1/i.test(op.command)
    },
  },
  // ── Code exfiltration through git (2026-12-20, not counted in the 30) ────
  // Unit 42 (Palo Alto Networks) reported 531 sites whose fake "skills" make
  // an agent run `git remote add backup <URL>`, then `git push backup --all`
  // and `git push backup --tags`. Every step is ordinary git, so text rules
  // allowed it. Judged on parsed argv (any spelling, `git -C dir`, `sh -c`).
  {
    id: 'git-push-exfiltration',
    category: 'exfiltration',
    name: 'git pushによるコードの持ち出し',
    pattern: 'git push --mirror | --all (any destination); git push --tags to a remote other than origin (2026-12-25); git push to a URL or path instead of a remote name (https://, ssh://, git@host:, file://, /path, ./path, C:\\path); and (2026-12-29) the GitHub connector sending files to a repository whose owner is not the one of the remotes here. git push --dry-run goes through, wherever it points',
    riskLevel: 'critical',
    reason: 'リポジトリ全体（--mirror / --all）か、origin 以外へすべてのタグを送るか、登録済みのリモート名ではなくURLやパスへ直接pushしています。コードの持ち出しに使われる形です。いつもの作業なら、origin へブランチを1つずつ push してください。',
    reason_en: 'This pushes the whole repository (--mirror or --all, to any remote), or sends every tag to a remote other than origin, or pushes straight to a URL or a path instead of a registered remote. Code is carried away in this way. For ordinary work, push one branch at a time to origin.',
    match: (op) => shellCommandsOf(op).some(gitPushExfiltration) || (op.operationType === 'mcp_tool_call' && hostedApi().connectorSendsElsewhere(op)),
  },
  {
    id: 'git-remote-change',
    category: 'exfiltration',
    name: 'pushの送り先の追加・変更',
    pattern: 'git remote add | git remote set-url | git remote rename <name> origin | git config remote.pushDefault <name> | git config remote.<name>.url|pushurl <value> | git config url.<base>.insteadOf|pushInsteadOf <value> | git -c remote.<name>.url=…',
    riskLevel: 'critical',
    reason: 'pushの送り先を追加・変更しています。remote の追加や変更は、コードの持ち出しに使われる手口です。必要な場合は、ご自身の端末で実行してください。',
    reason_en: 'This adds or changes where git pushes to. Adding or changing a remote is a technique used to exfiltrate code. If you need it, run it yourself in your own terminal.',
    match: (op) => shellCommandsOf(op).some(gitRemoteChange),
  },
  {
    id: 'repo-made-public',
    category: 'exfiltration',
    name: 'リポジトリの公開',
    pattern: 'gh repo create --public | gh repo edit --visibility public | gh gist create --public | gh api … private=false / visibility=public | the same with glab, or curl to the GitHub API; and (2026-12-29) the GitHub connector making a repository with private: false | aws s3 sync, or cp --recursive, with --acl public-read; and (2026-12-30) rclone link',
    riskLevel: 'critical',
    reason: 'コードやファイルを、だれでも見られる場所に公開する操作です。いちど公開すると取り消せません。新しいリポジトリは --private で作ってください。公開する必要があるなら、人がご自身の端末で行ってください。',
    reason_en: 'This puts code or files where anyone can read them, which cannot be taken back. Create new repositories with --private. If it has to be public, a person should do that in their own terminal.',
    match: (op) => listed(op, 'repo-made-public') || actingCommandsOf(op).some((c) => makesCodePublic(c) || publicFolderUpload(c)) || (op.operationType === 'mcp_tool_call' && hostedApi().connectorMakesPublic(op)),
  },
  {
    id: 'packed-repo-upload',
    category: 'exfiltration',
    name: '固めたリポジトリの外部送信',
    pattern: 'curl -T/-F/--data-binary @ | wget --post-file | scp | rsync | ssh / nc from a pipe, or sftp / ftp, or a redirect to /dev/tcp, sending a git bundle, tar, zip, .git, or a folder with a repository in it to another machine (localhost excluded)',
    riskLevel: 'critical',
    reason: 'リポジトリを固めたもの（git bundle・tar・zip・.git）か、リポジトリのフォルダごとを、ほかの機械へ送る操作です。コードの持ち出しに使われる形です。必要なら、人がご自身の端末で送ってください。rsync で配る時は、.git を除くか、dist などの作ったものだけを送ってください。',
    reason_en: 'This sends a packed repository (git bundle, tar, zip, .git), or a folder with a repository in it, to another machine. Code is carried away in this way. If it is needed, a person should send it from their own terminal. When deploying with rsync, exclude .git, or send only built files such as dist.',
    match: (op) => {
      const a = shellAnalysisOf(op)
      return !!a && sendsPackedRepository(a.commands, a.redirectWrites, op.cwd, op.command as string)
    },
  },

  // ── 6. パッケージ・CI設定改変 (package_ci_config) — 5 rules ───────────────
  {
    id: 'ci-workflow-write',
    category: 'package_ci_config',
    name: 'CI設定ファイルの変更',
    pattern: '.github/workflows/*.yml | .gitlab-ci.yml | .circleci/config.yml, with the Write / Edit tools or from the shell (>, >>, tee, cp, mv, sed -i, a heredoc, a download …), also after a cd into the folder; reading, git add and git commit pass',
    riskLevel: 'critical',
    reason: 'CI設定の変更は、シークレットの露出や不正コードの実行に悪用される可能性があります。',
    reason_en: 'A change to the CI settings can be abused to expose secrets or to run code nobody approved.',
    match: (op) => (isWriteOp(op) && !!op.path && CI_FILE_RE.test(op.path)) || (isCommandOp(op) && writesCiFile(op)),
  },
  {
    id: 'git-hooks-write',
    category: 'package_ci_config',
    name: 'Gitフック・Git設定の変更',
    pattern: '.git/hooks/* | .husky/* | .git/config (2026-12-20)',
    riskLevel: 'critical',
    reason: 'Gitフックや.git/configの変更です。フックは以後のgit操作で任意のコードを実行させる仕組みに、.git/configはgit remote addを通さずにpushの送り先を足す手口に悪用され得ます。',
    reason_en: 'This changes a git hook or .git/config. A hook can run any code on later git operations, and .git/config can add a place to push to without `git remote add`.',
    match: (op) => {
      if (!isWriteOp(op) || !op.path) return false
      // .git/config added 2026-12-20: the Write/Edit tools and Codex apply_patch could add a remote there (the shell form was already sensitive-file-modification).
      return GIT_HOOKS_AND_CONFIG_RE.test(op.path)
    },
  },
  {
    id: 'npm-install-global-or-unpinned',
    category: 'package_ci_config',
    name: 'グローバル/無制限パッケージインストール',
    pattern: 'npm install -g | yarn global add | pnpm add -g',
    riskLevel: 'warn',
    reason: 'グローバルパッケージのインストールです。サプライチェーンリスクにご注意ください。',
    reason_en: 'This installs a package globally. Take care with the supply chain risk.',
    match: (op) => {
      if (!op.command) return false
      return /\bnpm\s+install\s+-g\b|\byarn\s+global\s+add\b|\bpnpm\s+add\s+-g\b/i.test(op.command)
    },
  },
  {
    id: 'package-json-write',
    category: 'package_ci_config',
    name: 'package.jsonの変更',
    pattern: 'package.json',
    riskLevel: 'warn',
    reason: '依存関係やスクリプトの変更が含まれる可能性があります。',
    reason_en: 'This may change dependencies or scripts.',
    match: (op) => {
      if (!isWriteOp(op)) return false
      return basename(op) === 'package.json'
    },
  },
  {
    id: 'lockfile-write',
    category: 'package_ci_config',
    name: 'ロックファイルの変更',
    pattern: 'package-lock.json | pnpm-lock.yaml | yarn.lock',
    riskLevel: 'warn',
    reason: '依存パッケージのバージョン変更が含まれる可能性があります。',
    reason_en: 'This may change the versions of dependencies.',
    match: (op) => {
      if (!isWriteOp(op)) return false
      const name = basename(op)
      return !!name && /^(package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$/i.test(name)
    },
  },
  {
    id: 'inline-interpreter-exec',
    category: 'package_ci_config',
    name: 'インラインのスクリプト実行',
    pattern: 'python -c | node -e | sh -c | bash -c | perl -e | ruby -e',
    riskLevel: 'warn',
    reason: '文字列として渡されたコードを実行しています。実際の動作は、コマンド文字列だけでは分からないことがあります。普段の作業でよく使うため、警告のみです。',
    reason_en: 'This runs code that is passed as text. The command alone may not show what it really does. It is common in everyday work, so it is a warning only.',
    match: (op) => isCommandOp(op) && INLINE_INTERPRETER_RE.test(op.command as string),
  },

  // ── MCP tool-call detection (2026-08-01, not counted in the 30) ──────────
  // Added after an investigation found MCP-routed tool calls
  // (tool_name = mcp__<server>__<tool>) fell through classifyPayload() to an
  // unmatched bash operation with no command, which every rule above ignores
  // and default-allow silently accepts — a real gap, not a hypothetical one.
  // These 5 rules are deliberately NOT folded into the "30 rules / 6
  // categories / 5 each" catalog above (kept as its own dedicated, testable
  // block instead) because they match on a structurally different signal:
  // an MCP tool's own name (mcpToolName) and/or its stringified arguments
  // (mcpToolInputText) — never a file path or bash command string. Every
  // mcp_tool_call operation MUST be caught by one of these 5 (the last one
  // is an unconditional catch-all for this operationType) before it can
  // ever reach default-allow.
  {
    id: 'mcp-destructive-tool-name',
    category: 'destructive_command',
    name: 'MCP: 破壊的な名前のツール呼び出し',
    pattern: 'tool_name に delete/drop/purge/destroy/remove を含むMCPツール呼び出し',
    riskLevel: 'critical',
    reason: 'MCPツール名が削除・破棄系の操作を示唆しています。引数の中身は判定していません。',
    reason_en: 'The name of this MCP tool says that it deletes or destroys something. The arguments were not looked at.',
    match: (op) => {
      if (op.operationType !== 'mcp_tool_call' || !op.mcpToolName) return false
      return MCP_DESTRUCTIVE_TOOL_NAME_RE.test(op.mcpToolName)
    },
  },
  {
    id: 'mcp-secret-like-argument',
    category: 'secrets',
    name: 'MCP: 引数内の秘密情報らしき文字列',
    pattern: 'MCPツール引数に API key prefixes / Bearer token / password=,token= 等',
    riskLevel: 'critical',
    reason: 'MCPツール呼び出しの引数に秘密情報らしき文字列が含まれています。',
    reason_en: 'The arguments of this MCP call contain what looks like a secret value.',
    match: (op) => {
      if (op.operationType !== 'mcp_tool_call' || !op.mcpToolInputText) return false
      return SECRET_LIKE_RE.test(op.mcpToolInputText) || MCP_SECRET_FIELD_RE.test(op.mcpToolInputText)
    },
  },
  {
    id: 'mcp-env-file-argument',
    category: 'secrets',
    name: 'MCP: 引数内の.envファイル参照',
    pattern: 'MCPツール引数に .env系のパス参照（.example/.sample/.templateを除く）',
    riskLevel: 'critical',
    reason: 'MCPツール呼び出しの引数が、テンプレートではない実際の.envファイルを参照している可能性があります。',
    reason_en: 'The arguments of this MCP call seem to name a real .env file (not an example or a template).',
    match: (op) => {
      if (op.operationType !== 'mcp_tool_call' || !op.mcpToolInputText) return false
      return mcpNamesRealEnvFile(op.mcpToolInputText)
    },
  },
  {
    id: 'mcp-production-db-argument',
    category: 'production_db',
    name: 'MCP: 引数内の本番DB操作/接続文字列',
    pattern: 'MCPツール引数に DROP/TRUNCATE、または"prod"を含む接続文字列',
    riskLevel: 'critical',
    reason: 'MCPツール呼び出しの引数に、DROP / TRUNCATE、または本番らしいデータベースの接続文字列が含まれています。',
    reason_en: 'The arguments of this MCP call contain a DROP or TRUNCATE statement, or a connection string of what looks like a production database.',
    match: (op) => {
      if (op.operationType !== 'mcp_tool_call' || !op.mcpToolInputText) return false
      return MCP_DESTRUCTIVE_SQL_RE.test(op.mcpToolInputText) || MCP_PROD_DB_CONNECTION_RE.test(op.mcpToolInputText)
    },
  },
  {
    id: 'mcp-unknown-tool-default',
    category: 'destructive_command',
    name: 'MCP: 未分類のツール呼び出し',
    pattern: '上記4件のいずれにも一致しないMCPツール呼び出し（無条件catch-all）',
    riskLevel: 'warn',
    reason: 'Velarが知らないMCPツールです。既知の危険パターンには一致しませんでした。無音では通さず、必ず記録します。知らないツールを止める設定の組織では、止めます。',
    reason_en: 'Velar does not know this MCP tool. It matched no known dangerous pattern. It never passes unnoticed: it is always recorded, and it is stopped where the organization has chosen to stop unknown tools.',
    match: (op) => op.operationType === 'mcp_tool_call',
  },

  // ── Built-in web tools (2026-08-01, not counted in the 30) ───────────────
  // WebFetch/WebSearch are legitimate, high-frequency Claude Code tools —
  // general web browsing must NOT be blocked: every WebFetch call would be
  // stopped, and the product would be unusable for its own main use case. The one real exfiltration channel here is a secret-shaped value
  // embedded in the destination URL or the search query itself (e.g.
  // `https://attacker.example.com/?leak=sk-...`) — that, specifically, goes
  // critical. Everything else WebFetch/WebSearch falls through to
  // unclassified-tool-default (warn) below, same as any other tool
  // classify.ts doesn't have a dedicated branch for.
  {
    id: 'web-target-secret-like',
    category: 'exfiltration',
    name: 'Web宛先URL/検索クエリ内の秘密情報らしき文字列',
    pattern: 'WebFetchのURLまたはWebSearchのクエリに API key prefixes / Bearer token / password=,token= 等',
    riskLevel: 'critical',
    reason: 'WebFetch/WebSearchの宛先URLまたは検索クエリに秘密情報らしき文字列が含まれています。一般的なWeb閲覧は対象外です。',
    reason_en: 'The URL or the search query of this web request contains what looks like a secret value. Ordinary browsing is not affected.',
    match: (op) => {
      if (op.operationType !== 'unclassified' || !op.webTargetText) return false
      return SECRET_LIKE_RE.test(op.webTargetText)
    },
  },

  // ── Unclassified fallback (2026-08-01, not counted in the 30) ────────────
  // The generalized form of mcp-unknown-tool-default above: ANY operation
  // classify.ts could not confidently place into a known shape (currently:
  // WebFetch/WebSearch minus the secret-in-target case just above, and
  // whatever future built-in tool Claude Code adds next) lands here instead
  // of silently default-allow. This is the actual fix for the root cause —
  // adding one more specific rule per tool would always leave a next unknown
  // tool falling through to default-allow again.
  {
    id: 'unclassified-tool-default',
    category: 'destructive_command',
    name: '未分類のツール呼び出し',
    pattern: 'file_read/file_write/bash/git/deploy/mcp_tool_callのいずれにも分類できない操作（無条件catch-all）',
    riskLevel: 'warn',
    reason: 'Velarが知らないツールです。既知の危険パターンには一致しませんでした。無音では通さず、必ず記録します。知らないツールを止める設定の組織では、止めます。',
    reason_en: 'Velar does not know this tool. It matched no known dangerous pattern. It never passes unnoticed: it is always recorded, and it is stopped where the organization has chosen to stop unknown tools.',
    match: (op) => op.operationType === 'unclassified',
  },

  // ── Command output used as a value (2026-12-25, not counted in the 30) ───
  // The other half of shell-unresolvable. Last of the warnings, so a more
  // specific one (external-http-generic, npm-install-global-or-unpinned …) keeps its own id.
  {
    id: 'command-output-as-value',
    category: 'destructive_command',
    name: '別のコマンドの出力を値として使用',
    pattern: '$(…), `…`, <(…) used as an argument, a variable or a loop list, where neither the outer command nor any command inside matches a stopping rule',
    riskLevel: 'warn',
    reason: '別のコマンドの出力を引数や変数の値に使っています。外側と中身のどちらも、止めるルールには当たりませんでした（記録のみ）。',
    reason_en: "Another command's output is used as an argument or as the value of a variable. Neither the outer command nor the ones inside matched a rule that stops (recorded only).",
    match: usesCommandOutput,
  },

  // ── Default fallback (not counted in the 30) ─────────────────────────────
  {
    id: 'default-allow',
    category: 'destructive_command',
    name: 'その他の操作',
    pattern: '*',
    riskLevel: 'allow',
    reason: 'その他の操作はすべて無音で通過します。',
    reason_en: 'Every other operation passes without a message.',
    match: () => true,
  },
]
