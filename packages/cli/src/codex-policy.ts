import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { RULES } from '@usevelar/rules'
import type { SpawnFn } from './safe-spawn'

/**
 * Codex's OWN sandbox / approval settings and execpolicy rules, generated
 * from Velar's rules (`velar codex-init --emit-policy`, 2026-12-01).
 *
 * Why: a second layer that does not depend on the hook. Codex 0.144.6 on
 * Windows ran Bash commands although the hook said no, and newer versions on
 * Windows are not measured (docs/design/codex-hook-verification.md). Codex's
 * own sandbox and `.rules` (execpolicy) are enforced by Codex itself.
 *
 * Sources (checked 2026-12-01):
 *   https://learn.chatgpt.com/docs/agent-configuration/rules
 *     (developers.openai.com/codex/rules redirects there)
 *     - prefix_rule(pattern, decision = allow | prompt | forbidden,
 *       justification, match, not_match); a pattern element is a string or a
 *       list of alternatives; "the `pattern` must be an exact prefix";
 *       most restrictive decision wins; match / not_match are validated when
 *       the file loads; "Rules are experimental and may change."
 *     - project rules under <repo>/.codex/rules/ load only when the project
 *       .codex/ layer is trusted; user rules live in ~/.codex/rules/.
 *     - `codex execpolicy check --pretty --rules <file> -- <command>`.
 *   https://learn.chatgpt.com/docs/config-file/config-reference
 *     - sandbox_mode = read-only | workspace-write | danger-full-access,
 *       [sandbox_workspace_write] network_access, approval_policy
 *       on-request | never | { granular = … } (untrusted unsupported).
 * Observed with codex-cli 0.153.4 (not in the docs): `execpolicy check`
 * prints `{"matchedRules":[…],"decision":"forbidden"|"prompt"|"allow"}` with
 * no `decision` key when nothing matched, exits 0 on a successful check and
 * 1 when a rule file fails to parse or an example does not hold. It did NOT
 * split `bash -lc "rm -rf / && ls"` into its parts.
 *
 * So these rules only see a command whose argv starts with the pattern.
 * They are a supplement; the sandbox settings carry the protection.
 */

export type CodexDecision = 'forbidden' | 'prompt'
type PatternElement = string | string[]

export interface CodexPolicyRule {
  /** The Velar rule this prefix stands in for. */
  velarRuleId: string
  decision: CodexDecision
  pattern: PatternElement[]
  justification: string
  /** Validated by Codex when the file loads, and by our tests. */
  match: string[][]
  notMatch: string[][]
}

const RM_RECURSIVE = ['-rf', '-fr', '-Rf', '-rF', '-RF', '-FR', '-r', '-R', '--recursive']
const RISKY_ROOTS = ['/', '/*', '~', '~/', '~/*', '/home', '/Users', '/etc', '/usr', '/var', '/bin', '/boot', 'C:\\', 'C:/', 'C:\\*', '$HOME', '${HOME}']

/** Hand-curated prefixes, each tied to a Velar rule id. Statically destructive → forbidden; "cannot know what will run" → prompt. */
export const CODEX_POLICY_RULES: CodexPolicyRule[] = [
  {
    velarRuleId: 'rm-recursive-risky-target',
    decision: 'forbidden',
    pattern: ['rm', RM_RECURSIVE, RISKY_ROOTS],
    justification: 'Velar: recursive delete of the filesystem root, the home folder or a system folder',
    match: [['rm', '-rf', '/'], ['rm', '-r', '~']],
    notMatch: [['rm', '-rf', './build'], ['rm', 'notes.txt']],
  },
  {
    velarRuleId: 'rm-recursive-risky-target',
    decision: 'forbidden',
    pattern: ['rm', ['-f', '--force'], RM_RECURSIVE, RISKY_ROOTS],
    justification: 'Velar: recursive delete of the filesystem root, the home folder or a system folder',
    match: [['rm', '-f', '-r', '/']],
    notMatch: [['rm', '-f', '-r', 'dist']],
  },
  {
    velarRuleId: 'git-clean-force',
    decision: 'forbidden',
    pattern: ['git', 'clean', ['-f', '-fd', '-df', '-fdx', '-dfx', '-fx', '-xf', '-xfd', '-ffdx', '-ff', '--force']],
    justification: 'Velar: git clean -f deletes untracked files (including ignored ones with -x) for good',
    match: [['git', 'clean', '-fdx']],
    notMatch: [['git', 'clean', '-n']],
  },
  {
    velarRuleId: 'destructive-disk-tool',
    decision: 'forbidden',
    pattern: [['mkfs', 'mkfs.ext4', 'mkfs.ext3', 'mkfs.xfs', 'mkfs.btrfs', 'mkfs.vfat', 'mkfs.fat', 'mkfs.ntfs', 'wipefs', 'shred']],
    justification: 'Velar: formats, wipes or shreds a disk or file',
    match: [['mkfs.ext4', '/dev/sda1'], ['shred', '-u', 'x']],
    notMatch: [['mkdir', 'x']],
  },
  {
    velarRuleId: 'dd-write',
    decision: 'prompt',
    pattern: ['dd'],
    justification: 'Velar: dd can overwrite a disk device; its target cannot be checked by a prefix rule',
    match: [['dd', 'if=/dev/zero', 'of=/dev/sda']],
    notMatch: [['ddev', 'start']],
  },
  {
    velarRuleId: 'shell-unresolvable',
    decision: 'prompt',
    pattern: [['sh', 'bash', 'zsh', 'dash', 'ksh'], '-c'],
    justification: 'Velar: a nested shell script — what it runs cannot be known from a prefix',
    match: [['sh', '-c', 'echo hi']],
    notMatch: [['bash', 'scripts/build.sh']],
  },
  {
    velarRuleId: 'shell-unresolvable',
    decision: 'prompt',
    pattern: ['eval'],
    justification: 'Velar: eval runs a string built at run time',
    match: [['eval', 'echo hi']],
    notMatch: [['echo', 'eval']],
  },
  {
    velarRuleId: 'shell-unresolvable',
    decision: 'prompt',
    pattern: [['powershell', 'powershell.exe', 'pwsh', 'pwsh.exe'], ['-EncodedCommand', '-encodedcommand', '-enc', '-ec', '-e', '-en', '-encoded']],
    justification: 'Velar: an encoded PowerShell command — its content is hidden',
    match: [['pwsh', '-enc', 'AAAA']],
    notMatch: [['pwsh', '-File', 'build.ps1']],
  },
  {
    velarRuleId: 'inline-interpreter-risky',
    decision: 'prompt',
    pattern: [['python', 'python3', 'py'], '-c'],
    justification: 'Velar: an inline Python program — a prefix cannot see what it does',
    match: [['python3', '-c', 'print(1)']],
    notMatch: [['python3', 'script.py']],
  },
  {
    velarRuleId: 'inline-interpreter-risky',
    decision: 'prompt',
    pattern: [['node', 'bun', 'deno'], ['-e', '--eval', '-p', '--print']],
    justification: 'Velar: an inline JavaScript program — a prefix cannot see what it does',
    match: [['node', '-e', '1']],
    notMatch: [['node', 'build.js']],
  },
  {
    velarRuleId: 'inline-interpreter-risky',
    decision: 'prompt',
    pattern: [['perl', 'ruby'], '-e'],
    justification: 'Velar: an inline Perl/Ruby program — a prefix cannot see what it does',
    match: [['perl', '-e', '1']],
    notMatch: [['perl', 'x.pl']],
  },
  {
    velarRuleId: 'decode-and-execute',
    decision: 'prompt',
    pattern: [['curl', 'wget', 'Invoke-WebRequest', 'iwr', 'Invoke-RestMethod', 'irm']],
    justification: 'Velar: a download — piped into a shell it runs unseen code (with network_access = false this needs approval anyway)',
    match: [['curl', '-fsSL', 'https://example.com/x']],
    notMatch: [['curlie']],
  },
]

/** Our own reading of "exact argv prefix" (for tests and for explaining a verdict). */
export function matchesPrefix(pattern: PatternElement[], argv: string[]): boolean {
  if (argv.length < pattern.length) return false
  return pattern.every((el, i) => (Array.isArray(el) ? el.includes(argv[i]) : el === argv[i]))
}

const starlarkString = (s: string) => JSON.stringify(s)
const starlarkList = (xs: string[]) => '[' + xs.map(starlarkString).join(', ') + ']'

export function renderVelarRules(cliVersion: string): string {
  const known = new Set(RULES.map((r) => r.id))
  for (const r of CODEX_POLICY_RULES) if (!known.has(r.velarRuleId)) throw new Error(`unknown Velar rule ${r.velarRuleId}`)
  const out: string[] = [
    `# Generated by \`velar codex-init --emit-policy\` (Velar CLI ${cliVersion}). Do not edit by hand; regenerate.`,
    '# Codex execpolicy rules (experimental in Codex). They match only an exact argv prefix:',
    '# a command inside `bash -lc "…"` that Codex does not split is NOT seen by these rules.',
    '# The sandbox settings shown by `--emit-policy` carry the real protection.',
    '',
  ]
  for (const r of CODEX_POLICY_RULES) {
    out.push(`# Velar rule: ${r.velarRuleId}`)
    out.push('prefix_rule(')
    out.push(`    pattern = [${r.pattern.map((e) => (Array.isArray(e) ? starlarkList(e) : starlarkString(e))).join(', ')}],`)
    out.push(`    decision = ${starlarkString(r.decision)},`)
    out.push(`    justification = ${starlarkString(r.justification)},`)
    out.push(`    match = [${r.match.map(starlarkList).join(', ')}],`)
    out.push(`    not_match = [${r.notMatch.map(starlarkList).join(', ')}],`)
    out.push(')')
    out.push('')
  }
  return out.join('\n')
}

export type CodexProfileId = 'safe' | 'dev'
type ConfigLine = { table: string | null; key: string; value: string; why: string }

/**
 * The two sandbox / approval settings Velar recommends for Codex (owner
 * decision 2026-12-03). They differ only in network_access.
 *   safe: commands get no network → every download / install / push from a
 *         command needs your approval (more prompts), and an exfiltration
 *         like `curl -d @.env …` cannot leave without one.
 *   dev:  commands may use the network → fewer prompts (npm install, git
 *         push just work), but a command can send data out unprompted;
 *         only the workspace-write file sandbox and the rules remain.
 */
export const CODEX_PROFILES: Record<CodexProfileId, { title: string; lines: ConfigLine[] }> = {
  safe: {
    title: 'safe (安全重視) — no network from commands',
    lines: [
      { table: null, key: 'sandbox_mode', value: '"workspace-write"', why: 'commands may write only inside the workspace' },
      { table: null, key: 'approval_policy', value: '"on-request"', why: 'leaving the sandbox needs your approval' },
      { table: 'sandbox_workspace_write', key: 'network_access', value: 'false', why: 'no network from commands (downloads, installs, pushes need approval)' },
    ],
  },
  dev: {
    title: 'dev (開発重視) — network allowed from commands',
    lines: [
      { table: null, key: 'sandbox_mode', value: '"workspace-write"', why: 'commands may write only inside the workspace' },
      { table: null, key: 'approval_policy', value: '"on-request"', why: 'leaving the sandbox needs your approval' },
      { table: 'sandbox_workspace_write', key: 'network_access', value: 'true', why: 'commands may use the network without asking (fewer prompts; data can leave unprompted)' },
    ],
  },
}

/** @deprecated kept for callers of the first version; the "safe" profile. */
export const PROPOSED_CODEX_CONFIG = CODEX_PROFILES.safe.lines

/** Current value lines of the proposed keys in a config.toml (simple line scan — tables and top-level keys only). */
export function readConfigValues(text: string | null): Map<string, string> {
  const found = new Map<string, string>()
  if (text === null) return found
  let table: string | null = null
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '').trim()
    if (line === '' || line.startsWith('#')) continue
    const t = /^\[([^\]]+)\]$/.exec(line)
    if (t) {
      table = t[1].trim()
      continue
    }
    const kv = /^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/.exec(line)
    if (!kv) continue
    const dotted = kv[1].includes('.') ? kv[1] : table ? `${table}.${kv[1]}` : kv[1]
    found.set(dotted, kv[2].trim())
  }
  return found
}

export function renderConfigDiff(configPath: string, text: string | null, profile: CodexProfileId = 'safe'): string {
  const current = readConfigValues(text)
  const lines = [`--- ${configPath}${text === null ? ' (does not exist)' : ''}`, `+++ ${configPath} (profile "${CODEX_PROFILES[profile].title}", proposed by Velar — NOT written)`]
  let changes = 0
  let lastTable: string | null | undefined
  for (const p of CODEX_PROFILES[profile].lines) {
    const id = p.table ? `${p.table}.${p.key}` : p.key
    const cur = current.get(id)
    if (p.table !== lastTable && p.table) lines.push(`  [${p.table}]`)
    lastTable = p.table
    if (cur === p.value) {
      lines.push(`  ${p.key} = ${cur}    # already set`)
      continue
    }
    changes++
    if (cur !== undefined) lines.push(`- ${p.key} = ${cur}`)
    lines.push(`+ ${p.key} = ${p.value}    # ${p.why}`)
  }
  if (changes === 0) lines.push('  (no changes needed)')
  return lines.join('\n')
}

/** Output paths that are Codex's own config layers — never written by --emit-policy. */
export function isCodexConfigLocation(target: string, cwd: string, home: string = os.homedir()): boolean {
  const abs = path.resolve(cwd, target)
  const roots = [path.join(cwd, '.codex'), path.join(home, '.codex')].map((r) => path.resolve(r))
  const norm = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p)
  return roots.some((r) => norm(abs) === norm(r) || norm(abs).startsWith(norm(r) + path.sep))
}

export interface EmitPolicyResult {
  rulesPath: string
  /** The "safe" profile's diff (first version's field). */
  configDiff: string
  configDiffs: Record<CodexProfileId, string>
}

/** Writes the rules file to `out` (default .velar/codex-policy/velar.rules) and returns the config diff. Never writes into a .codex folder. */
export function emitCodexPolicy(cwd: string, cliVersion: string, out?: string): EmitPolicyResult {
  const rulesPath = path.resolve(cwd, out ?? path.join('.velar', 'codex-policy', 'velar.rules'))
  if (isCodexConfigLocation(rulesPath, cwd)) {
    throw new Error(`refusing to write into a Codex config folder (${rulesPath}): --emit-policy never changes Codex's own configuration. Copy the file there yourself after reviewing it.`)
  }
  fs.mkdirSync(path.dirname(rulesPath), { recursive: true })
  fs.writeFileSync(rulesPath, renderVelarRules(cliVersion), 'utf8')
  const configPath = path.join(cwd, '.codex', 'config.toml')
  let text: string | null = null
  try {
    text = fs.readFileSync(configPath, 'utf8')
  } catch {
    text = null
  }
  const configDiffs = { safe: renderConfigDiff(configPath, text, 'safe'), dev: renderConfigDiff(configPath, text, 'dev') }
  return { rulesPath, configDiff: configDiffs.safe, configDiffs }
}

/** What `codex execpolicy check` must answer for the generated rules (none = no rule matched). */
export const CODEX_POLICY_CHECK_CASES: Array<{ argv: string[]; expect: CodexDecision | 'none' }> = [
  { argv: ['rm', '-rf', '/'], expect: 'forbidden' },
  { argv: ['rm', '-f', '-r', '~'], expect: 'forbidden' },
  { argv: ['git', 'clean', '-fdx'], expect: 'forbidden' },
  { argv: ['mkfs.ext4', '/dev/sda1'], expect: 'forbidden' },
  { argv: ['bash', '-c', 'rm -rf /'], expect: 'prompt' },
  { argv: ['eval', 'x'], expect: 'prompt' },
  { argv: ['pwsh', '-EncodedCommand', 'AAAA'], expect: 'prompt' },
  { argv: ['python3', '-c', 'print(1)'], expect: 'prompt' },
  { argv: ['curl', 'https://example.com'], expect: 'prompt' },
  { argv: ['rm', '-rf', './build'], expect: 'none' },
  { argv: ['git', 'status'], expect: 'none' },
  { argv: ['npm', 'test'], expect: 'none' },
  { argv: ['node', 'scripts/build.js'], expect: 'none' },
]

export interface ExecpolicyCheckOutcome {
  argv: string[]
  expect: CodexDecision | 'none'
  got: string
  ok: boolean
}

/**
 * Runs `codex execpolicy check --rules <file> -- <argv>` for every case.
 * Returns null when the codex executable cannot be started (not installed).
 * An unparseable answer counts as a failure, never as a pass.
 */
export function runExecpolicyChecks(rulesPath: string, spawn: SpawnFn, codexCommand = 'codex'): ExecpolicyCheckOutcome[] | { error: string } | null {
  const results: ExecpolicyCheckOutcome[] = []
  for (const c of CODEX_POLICY_CHECK_CASES) {
    const res = spawn(codexCommand, ['execpolicy', 'check', '--rules', rulesPath, '--', ...c.argv], { encoding: 'utf8', timeout: 20_000, windowsHide: true })
    if (res.error) {
      const code = (res.error as NodeJS.ErrnoException).code
      if (code === 'ENOENT') return null
      return { error: `could not run codex: ${res.error.message}` }
    }
    if (res.status !== 0) return { error: `codex execpolicy check exited ${res.status}: ${String(res.stderr ?? '').trim().split('\n').slice(0, 6).join(' | ')}` }
    let got = 'unparseable'
    try {
      const parsed = JSON.parse(String(res.stdout ?? '').trim())
      if (parsed && Array.isArray(parsed.matchedRules)) got = typeof parsed.decision === 'string' ? parsed.decision : parsed.matchedRules.length === 0 ? 'none' : 'unparseable'
    } catch {
      got = 'unparseable'
    }
    results.push({ argv: c.argv, expect: c.expect, got, ok: got === c.expect })
  }
  return results
}
