#!/usr/bin/env node
// First, so that it holds for every file after it.
import './compile-cache'
import { asksForHelp, asksForVersion, parseFlag } from './argv'
import { stubZodLocales } from './zod-locales-stub'
import { installHookFailClosed } from './hook-fail-closed'
import { emitCodexDeny } from './codex-deny'
import { tellCaller } from './hook-host'
import { startTimeLimit, TIME_UP_MESSAGE } from './hook-time-limit'

/*
 * Commands are loaded only when they run (2026-12-03). A hook process judges
 * one tool call, and loading every command (init, login, verify, …) up front
 * cost each hook call well over 100ms. A failed load rejects main(), which
 * describeCrash() turns into exit 2 for hook invocations (fail closed).
 */

export async function main(argv: string[]): Promise<number> {
  const [cmd, sub, ...rest] = argv

  // Before anything else: `--help` and an option that is not known start no command (command-line.ts). An agent's hook call has neither.
  if (cmd !== 'hook' || asksForHelp(argv)) {
    const instead = (await import('./command-line')).answerInstead(argv)
    if (instead) {
      // A hook that checks an operation has not checked one: it still answers no.
      const deny = isHookInvocation(argv)
      if (instead.code === 0 && !deny) console.log(instead.text)
      else console.error(instead.text)
      return deny ? 2 : instead.code
    }
  }

  if (asksForVersion(argv)) {
    console.log((await import('./cli-version')).ownCliVersion())
    return 0
  }
  // No git of the project judges, and nothing of it is started (program-search.ts). `velar run claude` hands PATH on as the person has it; the status line starts nothing.
  if (cmd === 'hook') {
    if (/node_modules[\\/]+\.bin/i.test(process.env.PATH ?? '')) (await import('./program-search')).leaveBinsOut()
  } else if (cmd !== 'run' && cmd !== 'statusline') (await import('./program-search')).leaveProjectOut()
  if (cmd === 'login') {
    return (await import('./commands/login')).loginCommand(argv.slice(1))
  }
  if (cmd === 'init' && parseFlag(argv, 'target') === 'cursor') {
    return (await import('./commands/cursor-init')).cursorInitCommand(argv.slice(1), { cwd: process.cwd() })
  }
  if (cmd === 'uninstall') {
    const { removalIsForPeople, startedByAgent } = await import('./agent-shell')
    if (startedByAgent()) {
      console.error(removalIsForPeople())
      return 1
    }
  }
  const target = parseFlag(argv, 'target')
  if ((cmd === 'init' || cmd === 'uninstall' || cmd === 'test') && (target === 'copilot' || target === 'grok')) {
    const { agentInitCommand, agentTestCommand, agentUninstallCommand } = await import('./commands/agent-init')
    if (cmd === 'init') return agentInitCommand(process.cwd(), target, argv.slice(1))
    return cmd === 'test' ? agentTestCommand(process.cwd(), target) : agentUninstallCommand(process.cwd(), target)
  }
  // Several messages name it, and it is what one expects next to the others.
  if (cmd === 'init' && target === 'codex') return (await import('./commands/codex-init')).codexInitCommand(process.cwd(), argv.slice(1))
  if (cmd === 'init' && target !== undefined && target !== 'claude-code') {
    console.error(`✖ Unknown --target "${target}". Supported: claude-code, codex, copilot, grok, cursor.`)
    return 1
  }
  // Up to 0.6.0 `--target claude-code` took the hooks of all agents out.
  if (cmd === 'uninstall' && target !== undefined && target !== 'cursor') {
    console.error(`✖ velar uninstall has no --target "${target}". Supported: copilot, grok, cursor. Without --target it removes everything. Nothing was changed.`)
    return 1
  }
  if (cmd === 'init') {
    return (await import('./commands/init')).initCommand(process.cwd(), argv.slice(1))
  }
  if (cmd === 'doctor') {
    return (await import('./commands/doctor')).doctorCommand()
  }
  if (cmd === 'test') {
    return (await import('./commands/test')).testCommand()
  }
  if (cmd === 'replay') {
    return (await import('./commands/replay')).replayCommand(argv.slice(1))
  }
  if (cmd === 'coverage') {
    return (await import('./commands/coverage')).coverageCommand(argv.slice(1))
  }
  if (cmd === 'report') {
    return (await import('./commands/report')).reportCommand(argv.slice(1))
  }
  if (cmd === 'demo') {
    return (await import('./commands/demo')).demoCommand()
  }
  if (cmd === 'explain') {
    const policy = (await import('./policy')).loadPolicy(process.cwd())
    const { activeLines } = await import('./policy-text')
    return (await import('./commands/explain')).explainCommand(argv.slice(1), { policy, active: (language) => activeLines(policy, language) })
  }
  if (cmd === 'policy') {
    if (sub === 'check' || sub === 'trust') return (await import('./commands/policy')).policyCommand(argv.slice(1))
    console.error((await import('./command-line')).answerInstead(['policy', '--help'])!.text)
    return 1
  }
  if (cmd === 'uninstall' && parseFlag(argv, 'target') === 'cursor') {
    return (await import('./commands/cursor-init')).cursorUninstallCommand(argv.slice(1), { cwd: process.cwd() })
  }
  if (cmd === 'debug' && argv[1] === 'cursor') {
    return (await import('./commands/debug-cursor')).debugCursorCommand(argv.slice(2))
  }
  if (cmd === 'verify') {
    return (await import('./commands/verify')).verifyCommand(argv.slice(1))
  }
  if (cmd === 'uninstall') {
    return (await import('./commands/uninstall')).uninstallCommand()
  }
  if (cmd === 'codex-init' && argv.includes('--emit-policy')) {
    return (await import('./commands/codex-emit-policy')).codexEmitPolicyCommand(process.cwd(), parseFlag(argv, 'out'), parseFlag(argv, 'profile'))
  }
  if (cmd === 'codex-init') {
    return (await import('./commands/codex-init')).codexInitCommand(process.cwd(), argv.slice(1))
  }
  if (cmd === 'statusline' && sub === 'install') {
    return (await import('./commands/statusline')).statuslineInstallCommand(process.cwd(), rest)
  }
  if (cmd === 'statusline') {
    return (await import('./commands/statusline')).statuslineRenderCommand()
  }
  if (cmd === 'run' && sub === 'claude') {
    return (await import('./commands/run-claude')).runClaudeCommand(rest)
  }
  if (cmd === 'hook' && sub === 'pre-tool-use') {
    return (await import('./commands/hook-pre-tool-use')).hookPreToolUseCommand()
  }
  if (cmd === 'hook' && sub === 'post-tool-use') {
    return (await import('./commands/hook-post-tool-use')).hookPostToolUseCommand()
  }
  if (cmd === 'hook' && sub === 'codex-post-tool-use') {
    return (await import('./commands/hook-post-tool-use')).hookPostToolUseCommand({ host: 'codex' })
  }
  if (cmd === 'hook' && sub === 'session-end') {
    return (await import('./commands/hook-session-end')).hookSessionEndCommand()
  }
  if (cmd === 'hook' && (sub === 'turn-end' || sub === 'codex-turn-end')) {
    const { hookTurnEndCommand, TURN_END_WITHIN_MS } = await import('./commands/hook-turn-end')
    // Input that never ends, for one. The reply is there already, so nothing is said about it.
    setTimeout(() => process.exit(0), TURN_END_WITHIN_MS).unref()
    return hookTurnEndCommand(sub === 'codex-turn-end' ? { host: 'codex' } : {})
  }
  if (cmd === 'hook' && sub === 'codex-pre-tool-use') {
    return (await import('./commands/hook-codex-pre-tool-use')).hookCodexPreToolUseCommand()
  }
  if (cmd === 'hook' && sub === 'cursor') {
    return (await import('./commands/hook-cursor')).hookCursorCommand(rest[0])
  }

  console.error((await import('./command-line')).USAGE)
  return 1
}

export function isHookInvocation(argv: string[]): boolean {
  return argv[0] === 'hook' && (argv[1] === 'pre-tool-use' || argv[1] === 'codex-pre-tool-use' || argv[1] === 'cursor')
}

export interface CrashOutcome {
  stderr: string
  exitCode: number
}

/**
 * What to print and exit with when `main()` itself throws/rejects, i.e. a
 * bug we didn't anticipate rather than a handled error path.
 *
 * For `velar hook pre-tool-use` specifically this must never look like
 * success: Claude Code's PreToolUse contract only treats exit code 2 as
 * "blocked", so an uncaught crash here fails CLOSED (exit 2, visible
 * warning) rather than risking an ambiguous exit code being treated as an
 * implicit allow. Every other subcommand just reports the error normally —
 * there's no "operation" to fail closed on.
 */
export function describeCrash(argv: string[], err: unknown): CrashOutcome {
  const message = err instanceof Error ? err.message : String(err)
  if (isHookInvocation(argv)) {
    return {
      exitCode: 2,
      stderr:
        `⚠ Velar hook crashed and could not evaluate this operation — blocking by default.\n` +
        `  ${message}\n` +
        `  Run \`velar doctor\` to diagnose.\n`,
    }
  }
  return { exitCode: 1, stderr: `✖ ${message}\n` }
}

if (require.main === module) {
  const argv = process.argv.slice(2)
  // Gating hooks start as a deny (exit 2) and only an explicit decision from
  // main() can lower it — see hook-fail-closed.ts (SECURITY_HARDENING #16).
  // Codex takes the deny as JSON on stdout + exit 0 (codex-deny.ts), on every path including a crash.
  const guard = isHookInvocation(argv)
    ? installHookFailClosed(process, undefined, argv[1] === 'codex-pre-tool-use' ? { emitDeny: (reason) => emitCodexDeny(reason) } : { tell: tellCaller })
    : null
  // Cursor's hook has a limit of its own (cursor-hooks-merge.ts).
  if (guard && argv[1] !== 'cursor') startTimeLimit(() => guard.stop(TIME_UP_MESSAGE))
  stubZodLocales()
  main(argv)
    .then((code) => {
      if (guard) guard.settle(code)
      else process.exitCode = code
    })
    .catch((err) => {
      const outcome = describeCrash(argv, err)
      process.stderr.write(outcome.stderr)
      if (guard) guard.settle(outcome.exitCode)
      else process.exitCode = outcome.exitCode
    })
}
