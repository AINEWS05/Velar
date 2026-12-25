import type { SpawnSyncOptions } from 'node:child_process'
import { spawnCommandSync, type SpawnFn } from './safe-spawn'
import { isOlderVersion } from './version-check'

/**
 * Which Claude Code releases understand the hook-handler fields Velar writes
 * (SECURITY_HARDENING #17 follow-up, checked 2026-12-20).
 *
 * - `onFailure`: "Requires Claude Code v2.1.295 or later"
 *   (https://code.claude.com/docs/en/hooks), changelog 2.1.295: "Added
 *   `onFailure: "block"` for command and HTTP hooks".
 * - `shell`: no version in the docs or the changelog. First present in the
 *   command-hook settings schema of 2.1.81 (absent from 2.1.80's cli.js;
 *   found by searching the published npm packages).
 * - PowerShell hooks: changelog 2.1.309 "Fixed hooks that run in PowerShell
 *   not blocking when the hook's program exits with code 2, and on Windows
 *   `PreToolUse` and `PermissionRequest` hooks with `"shell": "powershell"`
 *   failing open when Git for Windows isn't installed". Before it, Velar's
 *   PowerShell-form hook (Windows without Git Bash) may block nothing.
 *
 * Velar writes a field only when the installed Claude Code is known to
 * support it. When the version cannot be read, nothing version-dependent is
 * written: the `|| exit 2` launch guard in the command works on every version.
 */
export const CLAUDE_CODE_MIN_ON_FAILURE = '2.1.295'
export const CLAUDE_CODE_MIN_HOOK_SHELL = '2.1.81'
export const CLAUDE_CODE_MIN_POWERSHELL_HOOK_BLOCKS = '2.1.309'

/** `claude --version` prints e.g. "2.1.353 (Claude Code)". Anything else is not a version we trust. */
export function parseClaudeCodeVersion(output: string): string | null {
  const m = /^\s*(\d+\.\d+\.\d+)(?:\s+\(Claude Code\))?\s*$/.exec(output.split(/\r?\n/).find((l) => l.trim() !== '') ?? '')
  return m ? m[1] : null
}

/** Runs `claude --version` (never through a shell). null when it is not installed, fails, or prints something unexpected. */
export function detectClaudeCodeVersion(spawn: SpawnFn = spawnCommandSync, env: NodeJS.ProcessEnv = process.env): string | null {
  const options: SpawnSyncOptions = { encoding: 'utf8', timeout: 10_000, env, stdio: ['ignore', 'pipe', 'pipe'] }
  try {
    const r = spawn('claude', ['--version'], options)
    if (r.error || r.status !== 0) return null
    return parseClaudeCodeVersion(String(r.stdout ?? ''))
  } catch {
    return null
  }
}

export function atLeast(version: string | null, min: string): boolean {
  return version !== null && !isOlderVersion(version, min)
}

/** The version-dependent handler fields Velar may write, for this Claude Code version (null = unknown). */
export function supportedHookFields(version: string | null): { onFailure: boolean; shellField: boolean } {
  return { onFailure: atLeast(version, CLAUDE_CODE_MIN_ON_FAILURE), shellField: atLeast(version, CLAUDE_CODE_MIN_HOOK_SHELL) }
}
