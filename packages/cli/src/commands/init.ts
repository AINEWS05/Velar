import path from 'node:path'
import { findClaudeHookFile } from '../agent-hooks'
import { findAgents, type AgentId } from '../agents'
import { isVelarCodexHookHandler } from '../codex-hooks-merge'
import { codexNextStep } from '../codex-next-step'
import { readCodexHookTrust } from '../codex-version'
import { notToCommit, setUpLine, setUpOthers, type SetUp } from '../init-agents'
import { runInit, type InitResult } from '../settings-merge'
import { findLegacyHookFiles, legacyReplacedNotice } from '../legacy-package'
import { atLeast, CLAUDE_CODE_MIN_ON_FAILURE, CLAUDE_CODE_MIN_POWERSHELL_HOOK_BLOCKS } from '../claude-code-version'
import { parseFlag } from '../argv'
import { loadConfig } from '../config'
import { detectVersionManagedNode } from '../hook-launch'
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
  /** The agents of this machine. Overridable for tests; omitted = look for them. */
  agents?: readonly AgentId[]
  /** The installed Codex; omitted = ask it. */
  codexVersion?: string | null
}

const HOW_TO_CONNECT: Record<Language, string> = {
  ja: 'ダッシュボードにつなぐなら velar login(npx で入れた時は npx @usevelar/cli login)',
  en: 'To connect to the dashboard, run velar login (if you used npx: npx @usevelar/cli login).',
}

const NONE_FOUND: Record<Language, string> = {
  ja: '⚠ claude、codex、copilot、grok のどれも、このパソコンに見つかりませんでした。Claude Code 用のフックだけを入れます。ほかを入れた後で、もう一度 velar init を実行してください。',
  en: '⚠ None of claude, codex, copilot and grok was found on this computer. Only the hook for Claude Code is installed. Run velar init again after installing another agent.',
}

const DO_NOT_COMMIT: Record<Language, (files: string) => string> = {
  ja: (files) => `⚠ ${files} には、このパソコンの中の場所が入っています。git に commit しないでください。`,
  en: (files) => `⚠ ${files}: holds a path of THIS machine. Do not commit it.`,
}

/** Which protection the hook of Claude Code has here, and what weakens it. */
function tellAboutClaudeCode(result: InitResult): void {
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
}

function tellAboutNode(): void {
  const versionManager = detectVersionManagedNode(process.execPath)
  if (versionManager) {
    console.warn(
      `⚠ This node (${process.execPath}) is managed by ${versionManager}. The hook runs this exact path; ` +
        'if you switch or remove this node version, the hook can no longer start and every tool call will be blocked. ' +
        'Run `velar init` again after changing node versions, and `velar doctor` checks it.',
    )
  }
}

/**
 * `velar init` — puts the hook into this project, for every supported agent
 * that this machine has (init-agents.ts), and proves that it works.
 *
 * It stays inside the terminal (2026-12-25): no browser, no network, no
 * question, nothing to wait for. Connecting to the dashboard is `velar login`,
 * and stopping operations does not depend on it. `--manual` is accepted and
 * changes nothing. A `--token` with its `--org-id` is only written down.
 */
export async function initCommand(cwd: string = process.cwd(), argv: string[] = [], options: InitOptions = {}): Promise<number> {
  const language = setUpLanguage(argv, options.configDir)
  if (!language) return 1
  const vendor = { vendorBaseDir: options.vendorBaseDir, vendorCliRoot: options.vendorCliRoot }
  // `--target claude-code`: that one only. The hooks that other agents have here already are still brought up to date with it.
  const only = parseFlag(argv, 'target') === 'claude-code'
  const found = only ? (['claude-code'] as const) : options.agents ?? findAgents()
  // With no agent to be found, the hook of Claude Code is written anyway, as before 0.7.0: most of them read it.
  const forClaude = found.length === 0 || found.includes('claude-code') || findClaudeHookFile(cwd) !== null
  try {
    const legacyBefore = findLegacyHookFiles(cwd)
    const setUps: SetUp[] = []
    let result: InitResult | null = null
    try {
      result = forClaude ? runInit(cwd, vendor) : null
      setUps.push(
        result
          ? { id: 'claude-code', state: result.alreadyInstalled ? 'already' : result.upgraded ? 'upgraded' : 'installed', file: '.claude/settings.local.json', backupPath: result.backupPath }
          : { id: 'claude-code', state: 'not-found' },
      )
    } catch (err) {
      setUps.push({ id: 'claude-code', state: 'failed', error: err instanceof Error ? err.message : String(err) })
    }
    setUps.push(...setUpOthers(cwd, found, { ...vendor, codexVersion: options.codexVersion }))

    console.log('')
    if (found.length === 0) console.log(NONE_FOUND[language])
    for (const s of setUps) {
      if (only && s.state === 'not-found') continue
      const line = setUpLine(s, language)
      if (s.state === 'failed') console.error(line)
      else console.log(line)
    }
    console.log('')
    for (const s of setUps) if (s.backupPath) console.log(`  Existing settings backed up to ${s.backupPath}`)
    const local = notToCommit(setUps)
    if (local.length > 0) console.log(DO_NOT_COMMIT[language](local.join(', ')))
    if (result?.migratedFromSharedSettings) {
      console.log(`✔ Migrated the Velar hook out of the shared .claude/settings.json into ${result.settingsPath}`)
      console.log('  (a machine-specific path has no business in a file your teammates pull via git)')
    }
    const legacyNotice = legacyReplacedNotice(legacyBefore, cwd)
    if (legacyNotice) console.log(legacyNotice)
    if (result) tellAboutClaudeCode(result)
    tellAboutNode()
    const velarDir = path.join(cwd, '.velar')
    console.log(`✔ Local event log ready at ${path.join(velarDir, 'events.jsonl')}`)
    if (result) console.log(`✔ Install receipt written to ${result.receiptPath}`)

    console.log('\nVelar judges each operation on this machine, and looks through the output of commands for keys and passwords, to hide them from the AI.')
    console.log('It keeps no command, no output and no secret value. Without an account, the hook sends nothing.')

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
      if (result) console.log('\n💡 Tip: run `velar statusline install` to keep a live "🛡 Velar monitoring" badge in Claude Code\'s status line at all times.')
      // Queued only; it goes out with the next reported operation (reporter.ts).
      await recordLifecycleMilestone(velarDir, 'init_success', { tenantId: config?.orgId, projectName: path.basename(cwd) })
    } else {
      console.error('\n  Run `velar doctor` for a full diagnosis before relying on Velar in this project.')
    }

    console.log(config ? `\n✔ Already connected to Velar (org ${config.orgId}).` : `\n${HOW_TO_CONNECT[language]}`)

    // Last on the screen: the one thing Velar cannot do itself. Codex is asked only about a hook that has not just been written.
    const codex = setUps.find((s) => s.id === 'codex')
    if (codex?.codex) {
      const trust = codex.state === 'already' ? await readCodexHookTrust(cwd, isVelarCodexHookHandler) : 'untrusted'
      if (trust !== 'trusted' && trust !== 'managed') console.log(codexNextStep(language))
    }
    return testExitCode === 0 && setUps.some((s) => s.state === 'failed') ? 1 : testExitCode
  } catch (err) {
    console.error(`✖ velar init failed: ${err instanceof Error ? err.message : String(err)}`)
    return 1
  }
}
