import fs from 'node:fs'

/**
 * How Velar tells Codex to block a tool call (fix/codex-deny-protocol,
 * measured 2026-12-20 — packages/cli/docs/design/codex-hook-verification.md).
 *
 * Codex's hooks page lists three ways to deny a PreToolUse call: JSON
 * `hookSpecificOutput.permissionDecision: "deny"` on stdout, the legacy
 * `{"decision":"block"}`, or exit code 2 with the reason on stderr
 * (https://learn.chatgpt.com/docs/hooks). On Linux, Codex 0.179.0 blocked
 * Bash, apply_patch and MCP calls for all of: exit 2 alone, JSON + exit 0,
 * JSON + exit 2 (codex exec and the interactive TUI). On Windows, Codex
 * 0.144 was reported to treat exit 2 as "PreToolUse Failed" and run the
 * call, while JSON deny + exit 0 stopped it (destructive_command_guard
 * issue #183); not measured here.
 *
 * So Velar's Codex deny is: the JSON deny on stdout, then exit 0. Only when
 * stdout cannot be written does it fall back to exit 2. The reason also goes
 * to stderr for people reading the hook output.
 */
export function codexDenyJson(reason: string): string {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } })
}

let emitted = false

/**
 * Writes the JSON deny to stdout once per process (synchronously, so it is
 * out before the process exits). Returns true when a deny is on stdout — now
 * or from an earlier call — in which case the process should exit 0.
 * A second deny is never appended: two JSON objects would not parse, and
 * Codex runs the call when a hook's output does not parse.
 */
export function emitCodexDeny(reason: string, write: (s: string) => void = (s) => fs.writeSync(1, s)): boolean {
  if (emitted) return true
  try {
    write(codexDenyJson(reason) + '\n')
    emitted = true
    return true
  } catch {
    return false
  }
}

/** Tests only. */
export function resetCodexDenyForTests(): void {
  emitted = false
}
