import { AGENT_FILES, agentReceipt, agentTarget, copilotHooksOff, findAgentHook, findClaudeHookFile, HOOK_AGENTS, type HookAgent } from './agent-hooks'
import type { DoctorCheck } from './doctor'
import { CATEGORY_BLOCK_PAYLOADS, runHookCriticalBlockTest, runHookSelfTest, SELF_TEST_PAYLOAD, type HookSelfTestResult, type HookSelfTestTarget } from './hook-selftest'
import { checkHookLaunchPaths } from './hook-target'

type Json = Record<string, unknown>

const TOOLS: Record<HookAgent, Record<string, string>> = {
  copilot: { Read: 'view', Write: 'create', Bash: 'bash' },
  grok: { Read: 'read_file', Write: 'write', Bash: 'run_terminal_command' },
}

/** One of the test calls (Claude Code's form) as this agent sends it. */
export function asAgent(agent: HookAgent, payload: string): string {
  const { tool_name, tool_input } = JSON.parse(payload) as { tool_name: string; tool_input: Json }
  const tool = TOOLS[agent][tool_name]
  const file = tool_input.file_path
  if (agent === 'copilot') return JSON.stringify({ sessionId: 'velar-self-test', timestamp: 0, toolCallId: 'velar-self-test', toolName: tool, toolArgs: file === undefined ? tool_input : { path: file } })
  const input = file === undefined ? tool_input : tool === 'read_file' ? { target_file: file } : { file_path: file }
  return JSON.stringify({ hookEventName: 'pre_tool_use', hook_event_name: 'PreToolUse', sessionId: 'velar-self-test', toolName: tool, tool_name: tool, toolInput: input, tool_input: input, toolInputTruncated: false })
}

/** The reason that the agent takes out of the output; '' when there is none. */
export function reasonFor(agent: HookAgent, stdout: string): string {
  try {
    const o = JSON.parse(stdout) as Json
    const [decision, reason] = agent === 'copilot' ? [o.permissionDecision, o.permissionDecisionReason] : [o.decision, o.reason]
    return decision === 'deny' && typeof reason === 'string' ? reason : ''
  } catch {
    return ''
  }
}

export const hooksOffMessage = (file: string) => `Velar is NOT checking ${AGENT_FILES.copilot.label} in this project: ${file} has "disableAllHooks": true, which switches every hook off. Take that line out.`

const failed = (r: HookSelfTestResult) => r.trustError ?? r.spawnError ?? `exit code ${r.exitCode}`

/** Runs the installed hook with an ordinary call and one dangerous call of each category, in the agent's own form. */
export function agentSelfTest(agent: HookAgent, target: HookSelfTestTarget, cwd: string): DoctorCheck[] {
  const allowed = runHookSelfTest(target, cwd, asAgent(agent, SELF_TEST_PAYLOAD))
  const checks: DoctorCheck[] = [
    allowed.ok
      ? { id: `${agent}-allow-case`, level: 'pass', message: `An ordinary read goes through (${allowed.elapsedMs}ms).` }
      : { id: `${agent}-allow-case`, level: 'fail', message: `An ordinary read does not go through: ${failed(allowed)}.` },
  ]
  for (const [category, { payload, label }] of Object.entries(CATEGORY_BLOCK_PAYLOADS)) {
    const r = runHookCriticalBlockTest(target, cwd, asAgent(agent, payload))
    const id = `${agent}-block-${category}`
    if (!r.ok) checks.push({ id, level: 'fail', message: `Not stopped: ${label} (${failed(r)}).` })
    else if (reasonFor(agent, r.stdout) === '') checks.push({ id, level: 'fail', message: `Stopped without a reason for the agent: ${label}.` })
    else checks.push({ id, level: 'pass', message: `Stopped, with the reason for the agent: ${label}.` })
  }
  return checks
}

/** `velar doctor` for the agents that have a hook of their own in this project; nothing for any other project. */
export function agentChecks(cwd: string, selfTest: (target: HookSelfTestTarget, cwd: string, payload?: string) => HookSelfTestResult = runHookSelfTest): DoctorCheck[] {
  return HOOK_AGENTS.flatMap((agent): DoctorCheck[] => {
    const { label, file } = AGENT_FILES[agent]
    const hook = findAgentHook(cwd, agent)
    const receipt = agentReceipt(cwd, agent)
    const target = agentTarget(cwd, agent)
    const again = `Run \`velar init --target ${agent}\` again.`
    if (!hook) return receipt ? [{ id: `${agent}-hook-registered`, level: 'fail', message: `Velar is NOT checking ${label} in this project: ${file} has no Velar hook, although it was installed here. ${again}` }] : []
    const broken = checkHookLaunchPaths(hook.command)
    const checks: DoctorCheck[] = [
      broken
        ? { id: `${agent}-hook-registered`, level: 'fail', message: `The hook for ${label} cannot start: ${broken} does not exist or cannot run. ${again}` }
        : { id: `${agent}-hook-registered`, level: 'pass', message: `The hook for ${label} is in ${file}. ${label} runs it once you trust this folder.` },
    ]
    if (agent === 'copilot' && findClaudeHookFile(cwd)) checks.push({ id: 'copilot-hook-twice', level: 'warn', message: `${label} runs two Velar hooks for each operation: it reads Claude Code's settings too. ${again}` })
    const off = agent === 'copilot' && copilotHooksOff(cwd)
    if (off) checks.push({ id: 'copilot-hooks-off', level: 'fail', message: hooksOffMessage(off) })
    if (receipt && !target) checks.push({ id: `${agent}-hook-executes`, level: 'fail', message: `The hook in ${file} is not the one that was installed here, so it was not run. ${again}` })
    else if (!target) checks.push({ id: `${agent}-hook-executes`, level: 'warn', message: `No install receipt for ${label}, so the hook was not run here. ${again}` })
    else if (!broken) {
      const r = selfTest(target, cwd, asAgent(agent, SELF_TEST_PAYLOAD))
      checks.push(r.ok ? { id: `${agent}-hook-executes`, level: 'pass', message: `The hook for ${label} runs (${r.elapsedMs}ms).` } : { id: `${agent}-hook-executes`, level: 'fail', message: `The hook for ${label} does not run: ${failed(r)}. ${again}` })
    }
    return checks
  })
}
