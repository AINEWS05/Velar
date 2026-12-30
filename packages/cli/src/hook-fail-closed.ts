import fs from 'node:fs'

/**
 * Process-wide fail-closed guard for the hooks that gate an operation
 * (`velar hook pre-tool-use`, `codex-pre-tool-use`, `cursor <event>`).
 *
 * Claude Code / Codex / Cursor block an operation only on exit code 2. Exit 1,
 * death by signal, or a process that simply ends are all treated as "no
 * objection" or a non-blocking error. Before 2026-12-13 (SECURITY_HARDENING
 * #16) a crash in the terminal prompt therefore let the operation through.
 *
 * So the exit code starts as a deny and is only lowered by an explicit
 * decision. Whatever happens before or after that — an uncaught exception, an
 * unhandled rejection, a signal, or a decision that never arrives — the
 * process ends with a deny and a warning on stderr.
 */
export const HOOK_DENY_EXIT_CODE = 2

/** The slice of `process` the guard needs; a fake can stand in for it in tests. */
export interface GuardedProcess {
  exitCode?: number | string | null
  platform: NodeJS.Platform
  on(event: string, listener: (...args: any[]) => void): unknown
  exit(code?: number): never | void
}

export interface HookFailClosedGuard {
  /** Records the hook's own decision: 0 allows; anything else is a deny (exit 2). Only this can lower the exit code. */
  settle(exitCode: number): void
  /** Denies with this message and ends the process now, unless it has decided (hook-time-limit.ts). */
  stop(message: string): void
}

export function failClosedSignals(platform: NodeJS.Platform): NodeJS.Signals[] {
  // Windows: SIGINT (Ctrl+C), SIGBREAK (Ctrl+Break) and SIGHUP (console
  // closed) are emulated by libuv; SIGTERM is never delivered there.
  return platform === 'win32' ? ['SIGINT', 'SIGBREAK', 'SIGHUP'] : ['SIGINT', 'SIGTERM', 'SIGHUP']
}

function writeStderr(msg: string): void {
  try {
    // Synchronous on purpose: the process exits right after.
    fs.writeSync(2, msg)
  } catch {
    // Nothing left to report to.
  }
}

export interface HookFailClosedOptions {
  /**
   * For hosts that take the deny as output rather than as exit code 2 (Codex:
   * codex-deny.ts). Called on every fail-closed path and for a non-zero
   * decision; returns true when the deny is on stdout, and the process then
   * exits 0 (as that host expects). false keeps exit 2.
   */
  emitDeny?: (reason: string) => boolean
  /**
   * For hosts that take exit code 2 but show the model only what is on stdout
   * (Copilot CLI, Grok Build: hook-host.ts). The exit code stays 2.
   */
  tell?: (reason: string) => void
}

let atTimeUp: (() => void) | null = null
/** What to note when the hook is stopped by its own time limit before it has decided. */
export function whenTimeIsUp(note: () => void): void {
  atTimeUp = note
}

export function installHookFailClosed(
  proc: GuardedProcess = process,
  write: (msg: string) => void = writeStderr,
  options: HookFailClosedOptions = {},
): HookFailClosedGuard {
  proc.exitCode = HOOK_DENY_EXIT_CODE
  let settled = false
  let ending = false

  /** The exit code for a deny: 0 when the deny was written as output (Codex), otherwise 2. */
  function denyCode(reason: string): number {
    options.tell?.(reason)
    return options.emitDeny && options.emitDeny(reason) ? 0 : HOOK_DENY_EXIT_CODE
  }

  function end(note: string, reason: string): void {
    if (ending) return
    ending = true
    write(`⚠ ${note}\n`)
    const code = denyCode(reason)
    proc.exitCode = code
    proc.exit(code)
  }
  const denyAndExit = (why: string): void =>
    end(`Velar hook ${why} — blocking by default.\n  Run \`velar doctor\` to diagnose.`, `Velar hook ${why} — blocked by default. Run velar doctor to diagnose.`)

  proc.on('uncaughtException', (err: unknown) => {
    denyAndExit(`crashed and could not evaluate this operation (${err instanceof Error ? err.message : String(err)})`)
  })
  proc.on('unhandledRejection', (reason: unknown) => {
    denyAndExit(`crashed and could not evaluate this operation (${reason instanceof Error ? reason.message : String(reason)})`)
  })
  for (const sig of failClosedSignals(proc.platform)) {
    proc.on(sig, () => denyAndExit(`was interrupted by ${sig}`))
  }
  proc.on('exit', () => {
    if (!settled && !ending) {
      write('⚠ Velar hook ended before reaching a decision — blocking by default.\n')
      proc.exitCode = denyCode('Velar hook ended before reaching a decision — blocked by default.')
    }
  })

  return {
    settle(exitCode: number) {
      if (ending) return
      settled = true
      // Exit 1 is a non-blocking error to Claude Code — never let a hook end on it.
      proc.exitCode = exitCode === 0 ? 0 : denyCode('Velar blocked this operation.')
    },
    stop(message: string) {
      if (settled || ending) return
      try {
        atTimeUp?.()
      } catch {
        // The answer matters more.
      }
      end(message, message)
    },
  }
}
