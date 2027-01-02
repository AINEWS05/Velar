import fs from 'node:fs'
import path from 'node:path'
import { runHookSelfTest, type HookSelfTestResult, type HookSelfTestTarget } from './hook-selftest'
import { launchProtectionChecks, resolveHookTarget } from './hook-target'
import { detectClaudeCodeVersion } from './claude-code-version'
import { defaultConfigDir, loadConfig } from './config'
import { readInstallReceipt } from './install-receipt'
import { fetchLatestPublishedVersion, isOlderVersion, type VersionCheckFetchFn } from './version-check'
import { isVelarStatuslineCommand } from './statusline'
import { readLocalActivityStats, formatWindow } from './local-stats'
import { reportQueueCheck } from './report-queue-check'
import { legacyPackageChecks } from './legacy-package'
import { defaultVendorBaseDir } from './vendor'
import { CLI_PACKAGE, NOT_WITH_NPX, UPGRADE_COMMAND } from './package-name'
import { agentReceipt, HOOK_AGENTS } from './agent-hooks'
import { codexChecks } from './codex-doctor'
import { agentChecks } from './agent-selftest'
import { agentStatuses, statusLevel, type AgentStatus, type AgentStatusOptions } from './agent-status'
import type { AgentId } from './agents'
import { hasCodexHook, isVelarCodexHookHandler, isVelarCodexPostHookHandler, isVelarCodexTurnEndHookHandler } from './codex-hooks-merge'
import { turnEndChecks } from './turn-doctor'
import { readCodexHookTrusts, type CodexHookTrust } from './codex-version'
import { chooseLanguage, type Language } from './language'
import { policyChecks } from './policy-check'
import { gitChecks } from './git-exclude'

export interface DoctorCheck {
  id: string
  level: 'pass' | 'warn' | 'fail'
  message: string
}

export interface DoctorResult {
  /** true iff no check has level "fail" — a "warn" alone does not fail doctor. */
  ok: boolean
  checks: DoctorCheck[]
  /** One for each of the four agents (agent-status.ts). */
  agents: AgentStatus[]
}

/** Above this, the hook still "works" but a warning is worth surfacing. */
const SLOW_HOOK_THRESHOLD_MS = 200

/**
 * Verifies that a project's Velar hook is registered AND actually works —
 * not just that a settings file mentions one, but that the exact
 * registered command executes, and (when an install receipt is available)
 * that it's still the exact trusted file `velar init` vendored, unmodified.
 * Used by `velar doctor` and safe to call repeatedly. The one thing it may write:
 * the signature of a receipt from before 0.8.1 (hook-trust.ts).
 */
export async function runDoctor(
  cwd: string,
  options: {
    selfTest?: (target: HookSelfTestTarget, cwd: string) => HookSelfTestResult
    configDir?: string
    /** Defaults to global fetch — override in tests to avoid a real network call. */
    versionFetchImpl?: VersionCheckFetchFn
    /** Defaults to true — set false in tests that don't care about the version-currency check at all. */
    checkVersion?: boolean
    /** The installed Claude Code version; omitted = run `claude --version`, null = unknown. */
    claudeCodeVersion?: string | null
    /** The installed Codex version and whether it trusts the hook; omitted = ask Codex, null = unknown. Only used when the project has Velar's Codex hook. */
    codexVersion?: string | null
    codexTrust?: CodexHookTrust | null
    /** Overridable for tests: where vendored copies live (default: the user's vendor folder). */
    vendorBaseDir?: string
    /** For tests: the agents of this machine and their versions; omitted = look and ask. */
    found?: readonly AgentId[]
    versions?: AgentStatusOptions['versions']
    language?: Language
  } = {},
): Promise<DoctorResult> {
  const selfTest = options.selfTest ?? runHookSelfTest
  const language = options.language ?? chooseLanguage().language
  // One question to Codex for all three hooks: each one starts it.
  const known = options.codexTrust !== undefined || !hasCodexHook(cwd)
  const [trust = null, postTrust = null, endTrust = null] = known
    ? [options.codexTrust, options.codexTrust, options.codexTrust]
    : (await readCodexHookTrusts(cwd, [isVelarCodexHookHandler, isVelarCodexPostHookHandler, isVelarCodexTurnEndHookHandler])) ?? []
  const agents = await agentStatuses(cwd, { language, found: options.found, versions: options.versions, codexTrust: trust })
  const reportQueue = () => reportQueueCheck(cwd, language, loadConfig(options.configDir))
  const done = (checks: DoctorCheck[]): DoctorResult => ({ ok: checks.every((c) => c.level !== 'fail') && agents.every((a) => statusLevel(a) !== 'fail'), checks, agents })
  const codex = await codexChecks(cwd, { version: options.codexVersion !== undefined ? options.codexVersion : agents.find((a) => a.id === 'codex')?.version ?? undefined, trust, postTrust })
  const others = agentChecks(cwd, options.selfTest)
  const { checks, target, command, handler } = resolveHookTarget(cwd)
  // Only other agents are set up here (no Claude Code hook, and `velar init` was never run): that is not a fault.
  const withoutClaude = codex.length + others.length > 0 && !command && !fs.existsSync(path.join(cwd, '.velar', 'install-receipt.json'))
  if (withoutClaude) {
    checks.length = 0
    checks.push({ id: 'claude-code', level: 'pass', message: `Claude Code is not set up in this project, only ${others.length === 0 ? 'Codex' : 'other agents'}. If you use Claude Code here too, run \`velar init\`.` })
  }
  // Old package name (@velar-dev/cli 0.4.7 or earlier) still wired in? (package-name.ts)
  checks.push(...legacyPackageChecks(cwd, options.vendorBaseDir ?? defaultVendorBaseDir()))
  checks.push(...codex, ...others)
  checks.push(...policyChecks(cwd, options.language ?? chooseLanguage().language))
  checks.push(...gitChecks(cwd, language))
  if (command && handler) {
    const version = options.claudeCodeVersion !== undefined ? options.claudeCodeVersion : detectClaudeCodeVersion()
    checks.push(...launchProtectionChecks(handler, command, version))
  }

  if (withoutClaude) {
    // Nothing of Claude Code to run.
  } else if (!target) {
    if (checks.some((c) => c.level === 'fail')) return done([...checks, reportQueue()])
    checks.push({
      id: 'hook-executes',
      level: 'warn',
      message: 'Skipped: cannot safely execute an unverified hook target. Run `velar init` to restore a verified install receipt.',
    })
  } else {
    const selfTestResult = selfTest(target, cwd)

    if (selfTestResult.trustError) {
      checks.push({ id: 'hook-executes', level: 'fail', message: selfTestResult.trustError })
    } else if (selfTestResult.ok) {
      checks.push({
        id: 'hook-executes',
        level: selfTestResult.elapsedMs > SLOW_HOOK_THRESHOLD_MS ? 'warn' : 'pass',
        message:
          selfTestResult.elapsedMs > SLOW_HOOK_THRESHOLD_MS
            ? `Hook executed successfully but took ${selfTestResult.elapsedMs}ms (target: well under 50ms warm).`
            : `Hook executed successfully in ${selfTestResult.elapsedMs}ms. Fingerprint verified against install receipt.`,
      })
    } else {
      checks.push({
        id: 'hook-executes',
        level: 'fail',
        message:
          `Hook command failed to execute correctly` +
          `${selfTestResult.exitCode !== null ? ` (exit code ${selfTestResult.exitCode})` : ''}` +
          `${selfTestResult.spawnError ? ` — ${selfTestResult.spawnError}` : ''}. ` +
          'Velar is NOT currently protecting this project, despite being listed in settings.',
      })
    }
  }

  // Statusline visibility check (2026-08-29): the hook can be fully working
  // and every check above can pass, yet nothing shows the user "Velar is
  // watching this project" at a glance while they're actually working —
  // `velar statusline install` exists to fix exactly that but is opt-in and
  // easy to never discover. Surface it here as a nudge, not a failure: a
  // missing statusLine never breaks protection, so this is 'warn' at most.
  const localSettingsPath = path.join(cwd, '.claude', 'settings.local.json')
  let statusLineCommand: unknown
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(localSettingsPath, 'utf8'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const statusLine = (parsed as Record<string, unknown>).statusLine
      if (statusLine && typeof statusLine === 'object' && !Array.isArray(statusLine)) {
        statusLineCommand = (statusLine as Record<string, unknown>).command
      }
    }
  } catch {
    // missing file / unreadable / invalid JSON — treated the same as "not installed" below
  }

  if (withoutClaude) {
    // The status line is Claude Code's.
  } else if (isVelarStatuslineCommand(statusLineCommand)) {
    checks.push({
      id: 'statusline-installed',
      level: 'pass',
      message: 'Live "🛡 Velar monitoring" status-line badge is installed.',
    })
  } else {
    checks.push({
      id: 'statusline-installed',
      level: 'warn',
      message:
        'No live status-line badge installed. Run `velar statusline install` to show "🛡 Velar monitoring" ' +
        "in Claude Code's status line at all times.",
    })
  }

  checks.push(...turnEndChecks(cwd, language, endTrust))

  // Local activity summary (2026-09-05): reads only .velar/events.jsonl,
  // the same local-only log doctor/test already relies on — nothing here
  // changes what's reported to the cloud (see wire-mapper.ts). Surfaces the
  // concrete "here's what Velar actually stopped you from doing" evidence
  // that was otherwise only visible one line at a time as each hook fired,
  // never summarized anywhere. Always 'pass': zero activity isn't a
  // problem, it's either a new project or a quiet week.
  const stats = readLocalActivityStats(path.join(cwd, '.velar'))
  checks.push({
    id: 'local-activity',
    level: 'pass',
    message:
      stats.totalEvents === 0
        ? 'No local event history yet — this fills in once Velar evaluates at least one operation.'
        : `Velar's decisions in the local log (what Velar decided, not proof the agent stopped): last 24h ${formatWindow(stats.last24h)} · last 7 days ${formatWindow(stats.last7d)}.` +
          (stats.unreadableLines > 0 ? ` ${stats.unreadableLines} unreadable line(s) in events.jsonl skipped.` : ''),
  })

  const configDir = options.configDir ?? defaultConfigDir()
  const configPath = path.join(configDir, 'config.json')
  if (fs.existsSync(configPath)) {
    checks.push({
      id: 'login-state',
      level: 'pass',
      message: `Logged in (${configPath}). Dashboard reporting is enabled.`,
    })
  } else {
    checks.push({
      id: 'login-state',
      level: 'warn',
      message: `Not logged in (${configPath} not found). Local blocking still works; run \`velar login\` to enable dashboard reporting.`,
    })
  }

  checks.push(reportQueue())

  // Version-currency check (2026-08-01): vendoring is version-pinned by
  // design (see vendor.ts) — publishing a fix to npm does nothing for a
  // project until `velar init` is re-run there. A security-relevant fix
  // that never reaches an existing install is the same as not having
  // shipped it at all, so `doctor` is the one place that can proactively
  // surface "you're on an old, vendored version" instead of leaving it to
  // chance whether anyone notices. Best-effort and non-fatal: a failed
  // registry lookup (offline, npm down, timeout) degrades to a soft skip,
  // never a 'fail' — this is reporting on an optional signal, not
  // core hook integrity.
  if (options.checkVersion !== false) {
    const receipt = readInstallReceipt(path.join(cwd, '.velar'))
    // A project with only the hook of Copilot CLI or Grok Build has only that receipt.
    const agent = receipt ? undefined : HOOK_AGENTS.find((a) => agentReceipt(cwd, a) !== null)
    const installedVersion = (receipt ?? (agent && agentReceipt(cwd, agent)))?.cliVersion
    const upgrade = agent ? `${UPGRADE_COMMAND} --target ${agent}` : UPGRADE_COMMAND
    if (installedVersion) {
      const latest = await fetchLatestPublishedVersion(options.versionFetchImpl)
      if (!latest) {
        checks.push({
          id: 'version-currency',
          level: 'warn',
          message: `Could not check npm for a newer ${CLI_PACKAGE} version (currently ${installedVersion}) — no network, or the registry was unreachable.`,
        })
      } else if (isOlderVersion(installedVersion, latest.version)) {
        const changes = latest.changes[language]
        // Named as what npm says: these are not Velar's words of now, and an agent may be reading.
        const news = changes.length === 0 ? '' : `\n  ${language === 'ja' ? `${latest.version} で変わったこと(npm に書かれている説明)` : `New in ${latest.version} (as described on npm)`}:${changes.map((c) => `\n    - ${c}`).join('')}`
        if (latest.securityAdvisory) {
          checks.push({
            id: 'version-currency',
            level: 'warn',
            message:
              `🔒 SECURITY UPDATE AVAILABLE: this project is running ${CLI_PACKAGE} ${installedVersion}; ` +
              `${latest.version} fixes a security-relevant issue and is available now. ` +
              `${latest.securityAdvisory} Run \`${upgrade}\` in this project to upgrade. ${NOT_WITH_NPX[language]}${news}`,
          })
        } else {
          checks.push({
            id: 'version-currency',
            level: 'warn',
            message:
              `A newer ${CLI_PACKAGE} version is available: ${installedVersion} -> ${latest.version}. ` +
              `Run \`${upgrade}\` in this project to upgrade. ${NOT_WITH_NPX[language]}${news}`,
          })
        }
      } else {
        checks.push({
          id: 'version-currency',
          level: 'pass',
          message: `Running the latest published ${CLI_PACKAGE} version (${installedVersion}).`,
        })
      }
    }
    // No receipt / no cliVersion recorded: version-currency simply isn't
    // checked (nothing to compare) — the 'install-receipt' check above
    // already covers surfacing that gap.
  }

  return done(checks)
}
