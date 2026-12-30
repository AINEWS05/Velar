/**
 * A command as the input of each agent, read with the code of its hook (0.7.2).
 * A line that begins with git is a 'git' operation there, one with
 * `npm publish` or `vercel deploy` in it a 'deploy' operation.
 */
import type { NormalizedOperation } from '@usevelar/shared'
import { classifyCodexPayload } from '../../src/adapters/codex-classify'
import { readOperations } from '../../src/hook-payload'
import type { Case } from './lists'

/** Codex does not say which shell it uses; on Windows its hook judges a command as both. */
function asCodex(payload: unknown, shell: Case['shell']): NormalizedOperation[] {
  const real = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor
  Object.defineProperty(process, 'platform', { ...real, value: shell === 'powershell' ? 'win32' : 'linux' })
  try {
    const c = classifyCodexPayload(payload)
    return [...(c.patchOperations.length > 0 ? c.patchOperations : [c.operation]), ...(c.alsoJudged ?? [])]
  } finally {
    Object.defineProperty(process, 'platform', real)
  }
}

/** The input of each agent, in the shape that was measured (hook-payload-shapes.test.ts), read by its hook. */
export const AGENTS: Record<string, (command: string, cwd: string, shell: Case['shell']) => NormalizedOperation[]> = {
  'Claude Code': (command, cwd, shell) => readOperations({ session_id: 's', transcript_path: '/t', cwd, permission_mode: 'default', hook_event_name: 'PreToolUse', tool_name: shell === 'powershell' ? 'PowerShell' : 'Bash', tool_input: { command } }).operations,
  'Codex CLI': (command, cwd, shell) => asCodex({ session_id: 's', transcript_path: '/t', cwd, permission_mode: 'default', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } }, shell),
  'Copilot CLI': (command, cwd, shell) => readOperations({ sessionId: 's', timestamp: 1, cwd, toolCallId: 'c', toolName: shell, toolArgs: JSON.stringify({ command }) }).operations,
  // It names one shell tool, whatever the shell is; a PowerShell command is given under the name Velar knows for it.
  'Grok Build': (command, cwd, shell) => {
    const tool = shell === 'powershell' ? 'powershell' : 'run_terminal_command'
    return readOperations({ hookEventName: 'pre_tool_use', hook_event_name: 'PreToolUse', sessionId: 's', cwd, workspaceRoot: cwd, toolUseId: 'c', toolName: tool, tool_name: tool, toolInput: { command }, tool_input: { command }, toolInputTruncated: false }).operations
  },
}
