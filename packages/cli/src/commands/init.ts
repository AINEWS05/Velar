import path from 'node:path'
import { settleAgentHooks } from '../agent-hooks'
import { runInit } from '../settings-merge'
import { findLegacyHookFiles, legacyReplacedNotice } from '../legacy-package'
import { atLeast, CLAUDE_CODE_MIN_ON_FAILURE, CLAUDE_CODE_MIN_POWERSHELL_HOOK_BLOCKS } from '../claude-code-version'
import { parseFlag } from '../argv'
import { loadConfig } from '../config'
import { setUpLanguage, type Language } from '../language'
import { recordLifecycleMilestone } from '../lifecycle'
import { testCommand } from './test'
import { loginCommand } from './login'

export interface InitOptions {
  /** Overridable for tests — never read/write the real user's ~/.velar/config.json during a test run. */
  configDir?: string
  /** Overridable for tests — never vendor into the real user's ~/.velar/vendor during a test run. */
  vendorBaseDir?: string
  vendorCliRoot?: string
}

const HOW_TO_CONNECT: Record<Language, string> = {
  ja: 'ダッシュボードにつなぐなら velar login(npx で入れた時は npx @usevelar/cli login)',
  en: 'To connect to the dashboard, run velar login (if you used npx: npx @usevelar/cli login).',
}

/**
 * `velar init` — puts the hook into this project and proves that it works.
 *
 * It stays inside the terminal (2026-12-25): no browser, no network, no
 * question, nothing to wait for. Connecting to the dashboard is `velar login`,
 * and stopping operations does not depend on it. `--manual` is accepted and
 * changes nothing. A `--token` with its `--org-id` is only written down.
 */
export async function initCommand(cwd: string = process.cwd(), argv: string[] = [], options: InitOptions = {}): Promise<number> {
  const language = setUpLanguage(argv, options.configDir)
  if (!language) return 1
  try {
    const legacyBefore = findLegacyHookFiles(cwd)
    const result = runInit(cwd, { vendorBaseDir: options.vendorBaseDir, vendorCliRoot: options.vendorCliRoot })

    if (result.migratedFromSharedSettings) {
      console.log(`✔ Migrated the Velar hook out of the shared .claude/settings.json into ${result.settingsPath}`)
      console.log('  (a machine-specific path has no business in a file your teammates pull via git)')
    } else if (result.alreadyInstalled) {
      console.log(`✔ Velar hook is already installed in ${result.settingsPath}`)
    } else if (result.upgraded) {
      console.log(`✔ Velar hook upgraded in ${result.settingsPath}`)
    } else {
      console.log(`✔ Velar hook installed in ${result.settingsPath}`)
    }
    if (result.backupPath) {
      console.log(`  Existing settings backed up to ${result.backupPath}`)
    }
    for (const line of settleAgentHooks(cwd, { vendorBaseDir: options.vendorBaseDir, vendorCliRoot: options.vendorCliRoot })) console.log(`✔ ${line}`)
    const legacyNotice = legacyReplacedNotice(legacyBefore, cwd)
    if (legacyNotice) console.log(legacyNotice)
    const cc = result.claudeCodeVersion ? `Claude Code ${result.claudeCodeVersion}` : 'Claude Code (version unknown: `claude --version` failed)'
    if (result.hookFields.onFailure) {
      console.log(`✔ If the hook cannot start, the operation is blocked (exit 2 guard, and onFailure: "block" for ${cc}).`)
    } else {
      console.log(`✔ If Velar cannot start, the operation is blocked (exit 2 guard). onFailure: "block" was not written for ${cc}.`)
      console.warn(
        `⚠ onFailure: "block" needs Claude Code ${CLAUDE_CODE_MIN_ON_FAILURE} or later. ` +
          'Update Claude Code (or put `claude` on PATH), then run `velar init` again to add it.',
      )
    }
    if (process.platform === 'win32') {
      console.log(`  The hook runs in ${result.hookShell === 'bash' ? 'Git Bash' : 'PowerShell (Git Bash was not found)'}.`)
      if (result.hookShell === 'powershell' && !atLeast(result.claudeCodeVersion, CLAUDE_CODE_MIN_POWERSHELL_HOOK_BLOCKS)) {
        console.warn(
          `⚠ Before Claude Code ${CLAUDE_CODE_MIN_POWERSHELL_HOOK_BLOCKS}, PowerShell PreToolUse hooks fail open when Git for Windows isn't installed, ` +
            `so Velar may not block anything (${cc}). Update Claude Code or install Git for Windows, then run \`velar init\` again.`,
        )
      }
    }
    if (result.versionManager) {
      console.warn(
        `⚠ This node (${process.execPath}) is managed by ${result.versionManager}. The hook runs this exact path; ` +
          'if you switch or remove this node version, the hook can no longer start and every tool call will be blocked. ' +
          'Run `velar init` again after changing node versions, and `velar doctor` checks it.',
      )
    }
    console.log(`✔ Local event log ready at ${path.join(result.velarDir, 'events.jsonl')}`)
    console.log(`✔ Install receipt written to ${result.receiptPath}`)

    console.log('\nVelar sees only operation metadata (tool type, file basename, command shape).')
    console.log('It never reads prompt text, file content, or secret values. Without an account, the hook sends nothing.')

    const configDir = options.configDir
    let config = loadConfig(configDir)
    if (!config) {
      const token = parseFlag(argv, 'token')
      const orgId = parseFlag(argv, 'org-id')
      // With both, loginCommand has nothing to ask and only writes them down.
      if (token && orgId) await loginCommand(argv, { configDir })
      else if (token || orgId) console.error('✖ --token and --org-id are needed together. Nothing was saved.')
      config = loadConfig(configDir)
    }

    // Don't just trust that vendoring/writing the settings file succeeded —
    // prove the exact command just written actually runs AND actually
    // decides correctly (allows a benign op, blocks a real representative
    // of every rule category). A hook that's present in settings but
    // silently fails, or runs but doesn't block anything, is worse than no
    // hook at all: the user believes they're protected when they aren't.
    // `testCommand` re-resolves the target from what runInit() just wrote
    // (not a value carried over in memory), so this is an honest end-to-end
    // check, not a self-congratulatory replay.
    console.log('\nRunning `velar test` to prove this actually protects you (not just that it\'s registered)...\n')
    const testExitCode = await testCommand(cwd, { configDir, offline: true })

    if (testExitCode === 0) {
      console.log('\n💡 Tip: run `velar statusline install` to keep a live "🛡 Velar monitoring" badge in Claude Code\'s status line at all times.')
      // Queued only; it goes out with the next reported operation (reporter.ts).
      await recordLifecycleMilestone(result.velarDir, 'init_success', { tenantId: config?.orgId, projectName: path.basename(cwd) })
    } else {
      console.error('\n  Run `velar doctor` for a full diagnosis before relying on Velar in this project.')
    }

    console.log(config ? `\n✔ Already connected to Velar (org ${config.orgId}).` : `\n${HOW_TO_CONNECT[language]}`)
    return testExitCode
  } catch (err) {
    console.error(`✖ velar init failed: ${err instanceof Error ? err.message : String(err)}`)
    return 1
  }
}
