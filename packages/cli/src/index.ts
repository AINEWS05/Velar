#!/usr/bin/env node
import { parseFlag } from './argv'
import { stubZodLocales } from './zod-locales-stub'
import { installHookFailClosed } from './hook-fail-closed'
import { emitCodexDeny } from './codex-deny'

/*
 * Commands are loaded only when they run (2026-12-03). A hook process judges
 * one tool call, and loading every command (init, login, verify, …) up front
 * cost each hook call well over 100ms. A failed load rejects main(), which
 * describeCrash() turns into exit 2 for hook invocations (fail closed).
 */
const USAGE = [
  'Usage:',
  '  velar init                     Install the Velar PreToolUse hook and self-test (no browser, no network, no questions)',
  '                                    --lang ja|en      language of the reasons for stopped operations (all agents)',
  '                                    --token/--org-id  save a token for the dashboard as well (CI/scripted use)',
  '  velar login                    Connect this machine to your Velar account (opens a browser; no copy-paste)',
  '                                    --device-name <text>  label it in the dashboard (the name of this computer is not sent)',
  '                                    --token/--org-id  skip the browser (CI/scripted use)',
  '                                    --manual          paste the token in via interactive prompts',
  '  velar init --target copilot    Install the hook for GitHub Copilot CLI, without Claude Code (.github/copilot/settings.local.json)',
  '  velar init --target grok       Install the hook for Grok Build in the terminal, without Claude Code (.grok/hooks/velar.json)',
  '  velar init --target cursor     Install Velar into .cursor/hooks.json, for Grok Build Agents Window, formerly Cursor (--scope project|user, default project)',
  '  velar doctor                   Verify the installed hook is correctly configured and executable',
  '  velar test                     Prove the hook actually allows safe ops and blocks dangerous ones (--target copilot|grok: in the form of that agent)',
  '  velar replay [--days 30]       Judge your past conversations with today\'s rules (Claude Code, Codex; nothing is sent or written)',
  '                                    --summary         numbers only',
  '  velar demo                     Show what is stopped and what is not, in a throw-away folder (nothing is run)',
  '  velar coverage [--days 7]      Which past operations Velar did not see, and what came after a stop (Claude Code, Codex; --json)',
  '  velar explain "<command>"      Which rule a command meets, why, and what to do instead (nothing is run; --json)',
  '  velar uninstall                Remove everything `velar init` added to this project',
  '  velar uninstall --target copilot|grok   Remove only the hook of that agent',
  '  velar uninstall --target cursor --scope user   Remove Velar from ~/.cursor/hooks.json',
  '  velar verify --target cursor   Prove the installed Cursor hooks deny what they should (--scope, --live)',
  '  velar verify --target claude-code|codex   Run the GuardFall evasion corpus + safe commands through the installed hook',
  '  velar debug cursor on|show|off Temporarily record the SHAPE (key names/types only) of Cursor hook inputs',
  '  velar run claude [...]         Launch Claude Code with Velar enabled',
  '  velar codex-init               Install the Velar PreToolUse hook in .codex/hooks.json (Preview — see docs)',
  '  velar codex-init --emit-policy [--profile safe|dev]  Write Codex rules generated from Velar rules and show the proposed config.toml (writes no Codex config)',
  '  velar statusline install       Show a live "🛡 Velar monitoring" segment in Claude Code\'s status line',
  '                                    --force  overwrite an existing non-Velar statusLine',
  '  velar hook pre-tool-use        (internal) Invoked by Claude Code, Copilot CLI and Grok Build before a tool call',
  '  velar hook post-tool-use       (internal) Invoked by Claude Code after a Bash/PowerShell call (records whether an ask ran)',
  '  velar hook session-end         (internal) Invoked by Claude Code at the end of a session (says how many operations were not seen)',
  '  velar hook codex-pre-tool-use  (internal) Invoked by Codex CLI as a PreToolUse hook',
  '  velar hook cursor <event>      (internal) Invoked by Cursor hooks.json',
].join('\n')

export async function main(argv: string[]): Promise<number> {
  const [cmd, sub, ...rest] = argv

  if (cmd === 'login') {
    return (await import('./commands/login')).loginCommand(argv.slice(1))
  }
  if (cmd === 'init' && parseFlag(argv, 'target') === 'cursor') {
    return (await import('./commands/cursor-init')).cursorInitCommand(argv.slice(1), { cwd: process.cwd() })
  }
  const target = parseFlag(argv, 'target')
  if ((cmd === 'init' || cmd === 'uninstall' || cmd === 'test') && (target === 'copilot' || target === 'grok')) {
    const { agentInitCommand, agentTestCommand, agentUninstallCommand } = await import('./commands/agent-init')
    if (cmd === 'init') return agentInitCommand(process.cwd(), target, argv.slice(1))
    return cmd === 'test' ? agentTestCommand(process.cwd(), target) : agentUninstallCommand(process.cwd(), target)
  }
  // Several messages name it, and it is what one expects next to the others.
  if (cmd === 'init' && target === 'codex') return (await import('./commands/codex-init')).codexInitCommand(process.cwd(), argv.slice(1))
  if ((cmd === 'init' || cmd === 'uninstall') && target !== undefined && !['cursor', 'claude-code'].includes(target)) {
    console.error(`✖ Unknown --target "${target}". Supported: claude-code (default), codex (init only), copilot, grok, cursor.`)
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
  if (cmd === 'demo') {
    return (await import('./commands/demo')).demoCommand()
  }
  if (cmd === 'explain') {
    return (await import('./commands/explain')).explainCommand(argv.slice(1))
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
  if (cmd === 'hook' && sub === 'session-end') {
    return (await import('./commands/hook-session-end')).hookSessionEndCommand()
  }
  if (cmd === 'hook' && sub === 'codex-pre-tool-use') {
    return (await import('./commands/hook-codex-pre-tool-use')).hookCodexPreToolUseCommand()
  }
  if (cmd === 'hook' && sub === 'cursor') {
    return (await import('./commands/hook-cursor')).hookCursorCommand(rest[0])
  }

  console.error(USAGE)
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
    ? installHookFailClosed(process, undefined, argv[1] === 'codex-pre-tool-use' ? { emitDeny: (reason) => emitCodexDeny(reason) } : {})
    : null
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
