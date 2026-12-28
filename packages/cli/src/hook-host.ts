import fs from 'node:fs'

/**
 * Which agent called `velar hook pre-tool-use` (0.6.0).
 *
 * GitHub Copilot CLI and Grok Build also run the hooks they find in Claude
 * Code's settings, so the command says nothing about the caller. Environment
 * variables do not either: an agent that is started from another one inherits
 * them. What is left is the input. Its fields were measured on 2026-12-26
 * (docs/adapters/copilot.md, grok.md).
 */
export type HookHost = 'claude-code' | 'copilot-cli' | 'grok-build'

type Json = Record<string, unknown>

export function hookHost(payload: Json): HookHost {
  // Grok Build sends Claude Code's names and its own.
  if (['hookEventName', 'toolInput', 'toolInputTruncated', 'workspaceRoot'].some((k) => k in payload)) return 'grok-build'
  // Copilot CLI has a time and no transcript, also under Claude Code's names.
  if (['toolArgs', 'toolName', 'toolCallId'].some((k) => k in payload) || ('timestamp' in payload && !('transcript_path' in payload))) return 'copilot-cli'
  return 'claude-code'
}

/**
 * The refusal as the agent's own JSON, or null for Claude Code, which gives
 * stderr to the model. Copilot CLI drops stderr ("hook exited with code 2"),
 * and Grok Build keeps only its first line.
 */
export function denyOutput(host: HookHost, reason: string): string | null {
  if (host === 'copilot-cli') return JSON.stringify({ permissionDecision: 'deny', permissionDecisionReason: reason })
  if (host === 'grok-build') return JSON.stringify({ decision: 'deny', reason })
  return null
}

let caller: HookHost | null = null
let told = false

/** Exit code 2 refuses by itself in all three, so a reason that cannot be written changes nothing. */
export function writeDeny(host: HookHost, reason: string, write: (s: string) => void = writeOnce): void {
  const json = denyOutput(host, reason)
  if (json === null) return
  try {
    write(json + '\n')
  } catch {
    // The caller exits with 2.
  }
}

/** One refusal per process: two of them on stdout would not be JSON. */
function writeOnce(text: string): void {
  if (told) return
  told = true
  fs.writeSync(1, text)
}

/** Who called, for a refusal that comes from outside the judging (a crash, the time limit). */
export function noteCaller(host: HookHost): void {
  caller = host
}

/** The refusal for the agent that was noted, unless it has one already. Before the input is read nobody is known, and exit code 2 has to do. */
export function tellCaller(reason: string): void {
  if (caller) writeDeny(caller, reason)
}
