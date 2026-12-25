import { parseFlag, parseCursorScope } from './cursor-init'
import { runCursorVerify, runCursorLiveVerify, formatVerifyReport } from '../cursor-verify'
import { runClaudeCodeVerify, runCodexVerify, formatGuardfallReport } from '../guardfall-verify'

/**
 * `velar verify --target <vendor>` — proves the installed hooks actually
 * decide correctly for that vendor, including the GuardFall evasion corpus
 * (Adversa AI, 2026-06-30) and the everyday-command false-positive list.
 * Targets: cursor, claude-code, codex. Anything else exits non-zero rather
 * than pretending to pass.
 */
export async function verifyCommand(argv: string[]): Promise<number> {
  const target = parseFlag(argv, 'target')
  if (target === 'claude-code') {
    const report = runClaudeCodeVerify(process.cwd())
    console.log(formatGuardfallReport('Claude Code', report))
    return report.ok ? 0 : 1
  }
  if (target === 'codex') {
    const report = runCodexVerify(process.cwd())
    console.log(formatGuardfallReport('Codex', report))
    return report.ok ? 0 : 1
  }
  if (target !== 'cursor') {
    console.error(`✖ velar verify: --target ${target ?? '(missing)'} is not implemented. Implemented: cursor, claude-code, codex.`)
    return 1
  }
  const scope = parseCursorScope(argv)
  if (!scope) {
    console.error('✖ --scope must be "project" or "user".')
    return 1
  }
  const report = runCursorVerify({ scope, cwd: process.cwd() })
  console.log(formatVerifyReport(report))
  if (!argv.includes('--live')) {
    console.log('\n(Contract checks only. Add --live to start the real cursor-agent against a fake .env canary.)')
    return report.ok ? 0 : 1
  }
  console.log('\nLive check: starting cursor-agent in a throwaway workspace (this uses your Cursor account)...\n')
  const live = runCursorLiveVerify()
  console.log(formatVerifyReport(live))
  return report.ok && live.ok ? 0 : 1
}
