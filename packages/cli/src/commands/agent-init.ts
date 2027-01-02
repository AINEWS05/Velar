import path from 'node:path'
import { AGENT_FILES, agentTarget, COPILOT_DEFAULT_TIMEOUT, COPILOT_HOOK_TIMEOUT, copilotHooksOff, findAgentHook, findClaudeHookFile, runAgentInit, runAgentUninstall, settleAgentHooks, type AgentInitOptions, type HookAgent } from '../agent-hooks'
import { agentSelfTest, hooksOffMessage } from '../agent-selftest'
import { statusOf, type AgentId } from '../agents'
import { COPILOT_MEASURED, GROK_MEASURED } from '@usevelar/shared'
import { ANSWER_WITHIN_MS } from '../hook-time-limit'
import type { FoundHook } from '../hook-trust'
import { resolveHookTarget } from '../hook-target'
import { setUpLanguage } from '../language'
import { recordLifecycleMilestone } from '../lifecycle'
import { keepOutOfGit, settleGitExclude } from '../git-exclude'
import { loadConfig } from '../config'
import { runInit } from '../settings-merge'
import { setUpSummary } from '../turn-setting'

const ICON = { pass: '✔', warn: '⚠', fail: '✖' } as const

/** The hook that this agent runs in this project: its own, or Claude Code's, which it reads too. */
function targetFor(cwd: string, agent: HookAgent): FoundHook {
  if (findAgentHook(cwd, agent)) return agentTarget(cwd, agent)
  const claude = findClaudeHookFile(cwd) ? resolveHookTarget(cwd) : null
  return { target: claude?.target ?? null, why: claude?.checks.find((c) => c.id === 'install-receipt' && c.level === 'fail')?.message ?? null }
}

/** `velar test --target copilot|grok`: the dangerous calls of the self-test, in the form of this agent. */
export function agentTestCommand(cwd: string, agent: HookAgent): number {
  const { label } = AGENT_FILES[agent]
  const { target, why } = targetFor(cwd, agent)
  if (!target) {
    console.error(why ? `✖ ${why}` : `✖ No Velar hook for ${label} that can be checked in this project. Run \`velar init --target ${agent}\`.`)
    return 1
  }
  const checks = agentSelfTest(agent, target, cwd)
  const off = agent === 'copilot' && copilotHooksOff(cwd)
  if (off) checks.push({ id: 'copilot-hooks-off', level: 'fail', message: hooksOffMessage(off) })
  for (const c of checks) console.log(`${ICON[c.level]} ${c.message}`)
  const passed = checks.filter((c) => c.level === 'pass').length
  const ok = passed === checks.length
  console.log(`\n${ok ? '✔' : '✖'} velar test: ${passed}/${checks.length} checks passed. This runs the hook itself, not ${label}.`)
  return ok ? 0 : 1
}

const statusNote = (id: AgentId): string => (statusOf(id) === 'GA' ? '' : 'Preview. ')

/** `seconds`: how long Copilot CLI waits for the hook that it runs here. */
const notesFor = (agent: HookAgent, seconds: number): string[] => ({
  copilot: [
    `${statusNote('copilot')}Measured with ${COPILOT_MEASURED}: a stopped operation does not run. Other versions and systems are not measured.`,
    'Copilot CLI runs this hook only after you have trusted the folder (`copilot` asks at the first start).',
    `Copilot CLI runs the operation when a hook has not answered after ${seconds} seconds. Velar's hook gives itself ${ANSWER_WITHIN_MS / 1000} seconds and then blocks. If the hook fails in another way, the operation is blocked too.`,
  ],
  grok: [
    `${statusNote('grok-build')}Measured with ${GROK_MEASURED}: a stopped operation does not run. Other versions and systems are not measured.`,
    'Grok Build runs this hook only after you have trusted the folder: start `grok` here and run /hooks-trust.',
    'If the hook fails or takes too long, the operation is blocked (failClosed).',
    'This is for the terminal version. For the Agents Window (formerly Cursor), `velar init --target cursor` writes .cursor/hooks.json. That one is not measured.',
  ],
})[agent]

/** `velar init --target copilot|grok`: the hook for people who do not use Claude Code. */
export async function agentInitCommand(cwd: string, agent: HookAgent, argv: string[], options: AgentInitOptions & { configDir?: string } = {}): Promise<number> {
  const language = setUpLanguage(argv, options.configDir)
  if (!language || !setUpSummary(argv, cwd, language)) return 1
  const { label, file } = AGENT_FILES[agent]
  try {
    // Both agents read Claude Code's hook too. An old one would stop everything (before 0.5.2 it could not read them) and would be a second call.
    const claude = findClaudeHookFile(cwd) && runInit(cwd, { vendorBaseDir: options.vendorBaseDir, vendorCliRoot: options.vendorCliRoot, platform: options.platform })
    if (claude && agent === 'copilot') {
      // Takes an entry of Copilot CLI's own out, and gives Grok Build's hook the same version again.
      settleAgentHooks(cwd, options)
      console.log(`✔ ${label} also reads ${claude.settingsPath}, where Velar's hook is already. It is up to date, and nothing was added, so that each operation is checked once.`)
    } else {
      const r = runAgentInit(cwd, agent, options)
      console.log(`✔ ${{ installed: 'Velar hook installed in', upgraded: 'Velar hook upgraded in', already: 'Velar hook is already installed in' }[r.state]} ${r.file}`)
      if (r.backupPath) console.log(`  Existing settings backed up to ${r.backupPath}`)
      console.log(`✔ Install receipt written to ${r.receiptPath}`)
      console.log(`⚠ ${file} now holds a path of THIS machine. Do not commit it: for everyone else the hook could not start, and every operation would be blocked.`)
    }
    console.log(`✔ Local event log ready at ${path.join(cwd, '.velar', 'events.jsonl')}`)
    keepOutOfGit(cwd, language)
    console.log('')
    for (const note of notesFor(agent, claude ? COPILOT_DEFAULT_TIMEOUT : COPILOT_HOOK_TIMEOUT)) console.log(`  - ${note}`)
    console.log(`\nRunning \`velar test --target ${agent}\` ...\n`)
    const code = agentTestCommand(cwd, agent)
    // Queued only: an init command uses no network.
    if (code === 0) await recordLifecycleMilestone(path.join(cwd, '.velar'), 'init_success', { tenantId: loadConfig(options.configDir)?.orgId, projectName: path.basename(cwd) })
    return code
  } catch (err) {
    console.error(`✖ velar init --target ${agent} failed: ${err instanceof Error ? err.message : String(err)}`)
    return 1
  }
}

/** `velar uninstall --target copilot|grok`: only this agent's own hook. `velar uninstall` removes everything. */
export function agentUninstallCommand(cwd: string, agent: HookAgent): number {
  const { label } = AGENT_FILES[agent]
  try {
    const r = runAgentUninstall(cwd, agent)
    settleGitExclude(cwd)
    console.log(r.removed ? `✔ Removed the Velar hook from ${r.file}${r.deletedFile ? ' (the file had nothing else in it and is gone)' : ''}.` : `✔ Nothing to remove: ${r.file} has no Velar hook.`)
    if (r.backupPath) console.log(`  Pre-change backup saved to ${r.backupPath}`)
    const claude = findClaudeHookFile(cwd)
    if (claude) console.log(`⚠ ${label} still runs Velar's hook in ${claude}, which it reads too. \`velar uninstall\` removes that one.`)
    return 0
  } catch (err) {
    console.error(`✖ velar uninstall --target ${agent} failed: ${err instanceof Error ? err.message : String(err)}`)
    return 1
  }
}
