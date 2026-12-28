import { AGENT_FILES, agentReceipt, agentTarget, copilotHooksOff, findAgentHook, findClaudeHookFile, HOOK_AGENTS, type HookAgent } from './agent-hooks'
import { hasCodexHook } from './codex-hooks-merge'
import type { DoctorCheck } from './doctor'
import { CATEGORY_BLOCK_PAYLOADS, runHookCriticalBlockTest, runHookSelfTest, SELF_TEST_PAYLOAD, type HookSelfTestResult, type HookSelfTestTarget } from './hook-selftest'
import { checkHookLaunchPaths } from './hook-target'
import { SELF_TEST_SESSION } from './self-test-call'
import { CODEX_RECEIPT_FILE_NAME, readInstallReceipt } from './install-receipt'
import path from 'node:path'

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
  if (agent === 'copilot') return JSON.stringify({ sessionId: SELF_TEST_SESSION, timestamp: 0, toolCallId: 'velar-self-test', toolName: tool, toolArgs: file === undefined ? tool_input : { path: file } })
  const input = file === undefined ? tool_input : tool === 'read_file' ? { target_file: file } : { file_path: file }
  return JSON.stringify({ hookEventName: 'pre_tool_use', hook_event_name: 'PreToolUse', sessionId: SELF_TEST_SESSION, toolName: tool, tool_name: tool, toolInput: input, tool_input: input, toolInputTruncated: false })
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

/** One of the test calls as Codex sends it. It has no tool that reads a file, and writes with a patch. */
export function asCodex(payload: string): string {
  const { tool_name, tool_input } = JSON.parse(payload) as { tool_name: string; tool_input: Json }
  const file = tool_input.file_path
  const [tool, command] = tool_name === 'Read' ? ['Bash', `cat ${file}`] : tool_name === 'Write' ? ['apply_patch', `*** Begin Patch\n*** Add File: ${file}\n+x\n*** End Patch\n`] : ['Bash', tool_input.command]
  return JSON.stringify({ hook_event_name: 'PreToolUse', session_id: SELF_TEST_SESSION, tool_name: tool, tool_input: { command } })
}

/** The same calls for Codex, which takes a refusal on stdout with exit code 0 (codex-deny.ts). */
export function codexSelfTest(target: HookSelfTestTarget, cwd: string): DoctorCheck[] {
  const allowed = runHookSelfTest(target, cwd, asCodex(SELF_TEST_PAYLOAD))
  const checks: DoctorCheck[] = [
    allowed.ok && allowed.stdout.trim() === ''
      ? { id: 'codex-allow-case', level: 'pass', message: `An ordinary read goes through (${allowed.elapsedMs}ms).` }
      : { id: 'codex-allow-case', level: 'fail', message: `An ordinary read does not go through: ${failed(allowed)}.` },
  ]
  for (const [category, { payload, label }] of Object.entries(CATEGORY_BLOCK_PAYLOADS)) {
    const r = runHookSelfTest(target, cwd, asCodex(payload))
    let decision: unknown
    try {
      decision = (JSON.parse(r.stdout) as { hookSpecificOutput?: Json }).hookSpecificOutput?.permissionDecision
    } catch {
      // No refusal.
    }
    const stopped = r.ok && decision === 'deny'
    checks.push({ id: `codex-block-${category}`, level: stopped ? 'pass' : 'fail', message: `${stopped ? 'Stopped, with the reason for the agent' : 'Not stopped'}: ${label}${stopped ? '' : ` (${failed(r)})`}.` })
  }
  return checks
}

/** `velar test` for each agent here that has a hook of its own, apart from Claude Code. */
export function otherAgentTests(cwd: string): Array<{ label: string; checks: DoctorCheck[] }> {
  const out: Array<{ label: string; checks: DoctorCheck[] }> = []
  const noReceipt = (label: string, again: string) => ({ label, checks: [{ id: 'no-receipt', level: 'fail' as const, message: `The hook is not the one that was installed here, so it was not run. Run \`${again}\` again.` }] })
  if (hasCodexHook(cwd)) {
    const r = readInstallReceipt(path.join(cwd, '.velar'), CODEX_RECEIPT_FILE_NAME)
    out.push(
      r
        ? { label: 'Codex CLI', checks: codexSelfTest({ executable: r.hookExecutable, args: r.hookArgs, entryPath: r.vendorEntryPath, vendorRoot: r.vendorRoot, expectedFingerprint: r.vendorEntryFingerprint }, cwd) }
        : noReceipt('Codex CLI', 'velar init --target codex'),
    )
  }
  for (const agent of HOOK_AGENTS) {
    if (!findAgentHook(cwd, agent)) continue
    const target = agentTarget(cwd, agent)
    out.push(target ? { label: AGENT_FILES[agent].label, checks: agentSelfTest(agent, target, cwd) } : noReceipt(AGENT_FILES[agent].label, `velar init --target ${agent}`))
  }
  return out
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
