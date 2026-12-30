import type { NormalizedOperation } from '@usevelar/shared'
import type * as EnvWildcard from './env-wildcard'
import type * as HooksOff from './hooks-off'
import type * as PolicyFile from './policy-file'
import type { ShellCommand } from './shell-analysis'
import { shellAnalysisOf } from './shell-rules'

/**
 * Three parts of the rules that few commands need are loaded on first use
 * (2026-12-27), like the PowerShell analyzer (powershell-lazy.ts): a hook process
 * judges one command, and loading a file takes longer than judging. What stands
 * here only has to say when a command can be left out for sure.
 */
let hooksOff: typeof HooksOff | undefined
let envWildcard: typeof EnvWildcard | undefined
let policyFile: typeof PolicyFile | undefined

// eslint-disable-next-line @typescript-eslint/no-require-imports
const hooksOffModule = () => (hooksOff ??= require('./hooks-off') as typeof HooksOff)
// eslint-disable-next-line @typescript-eslint/no-require-imports
const envWildcardModule = () => (envWildcard ??= require('./env-wildcard') as typeof EnvWildcard)
// eslint-disable-next-line @typescript-eslint/no-require-imports
const policyFileModule = () => (policyFile ??= require('./policy-file') as typeof PolicyFile)

/** Tests only: see providePowerShellModule. */
export function provideOnDemandModules(modules: { hooksOff: typeof HooksOff; envWildcard: typeof EnvWildcard; policyFile: typeof PolicyFile }): void {
  hooksOff = modules.hooksOff
  envWildcard = modules.envWildcard
  policyFile = modules.policyFile
}

/** The tools and the word that hooks-off.ts looks for. */
const NAMED_RE = /velar|claude|codex|copilot|grok|uninstall/i
/** What they are given on stdin is run (typed-lines.ts): then the word need not stand in an argument. */
const RUNS_STDIN_RE = /^(?:expect|at|batch|crontab)$/
/** With `$`, the name can be put together inside a word: `$P uninstall`, `npx -c 'a=vel; ${a}ar init'`. */
const canMatter = (c: ShellCommand) => RUNS_STDIN_RE.test(c.name) || c.argv.some((w) => w.includes('$') || NAMED_RE.test(w)) || (typeof c.dir === 'string' && NAMED_RE.test(c.dir))

/** hooks-off.ts */
export const takesHooksOff = (c: ShellCommand, cwd?: string): boolean => canMatter(c) && hooksOffModule().takesHooksOff(c, cwd)

/** hooks-off.ts */
export function switchesOff(op: NormalizedOperation): boolean {
  const a = shellAnalysisOf(op)
  if (!a || (a.inlineCode.length === 0 && !a.commands.some(canMatter))) return false
  return hooksOffModule().switchesOff(op)
}

/** git commands that can put files back (policy-restore.ts). */
const PUTS_BACK_RE = /^(?:checkout|restore|stash|reset|switch|clean|checkout-index)$/

/** policy-file.ts */
export function writesPolicyFile(op: NormalizedOperation): boolean {
  if (!op.command) return /velar/i.test(op.path ?? '') && policyFileModule().writesPolicyFile(op)
  const a = shellAnalysisOf(op)
  if (!a || !(/velar/i.test(op.command) || /velar/i.test(a.normalized) || a.commands.some((c) => c.name === 'git' && c.argv.some((w) => PUTS_BACK_RE.test(w))))) return false
  return policyFileModule().writesPolicyFile(op)
}

/** env-wildcard.ts: only a line with a wildcard. */
export function readsEnvByWildcard(op: NormalizedOperation): boolean {
  const a = shellAnalysisOf(op)
  return !!a && /[*?[]/.test(a.normalized) && envWildcardModule().readsEnvByWildcard(op)
}
