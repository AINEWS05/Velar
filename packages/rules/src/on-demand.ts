import type { NormalizedOperation } from '@usevelar/shared'
import type * as EnvWildcard from './env-wildcard'
import type * as HooksOff from './hooks-off'
import type { ShellCommand } from './shell-analysis'
import { shellAnalysisOf } from './shell-rules'

/**
 * Two parts of the rules that few commands need are loaded on first use
 * (2026-12-27), like the PowerShell analyzer (powershell-lazy.ts): a hook process
 * judges one command, and loading a file takes longer than judging. What stands
 * here only has to say when a command can be left out for sure.
 */
let hooksOff: typeof HooksOff | undefined
let envWildcard: typeof EnvWildcard | undefined

// eslint-disable-next-line @typescript-eslint/no-require-imports
const hooksOffModule = () => (hooksOff ??= require('./hooks-off') as typeof HooksOff)
// eslint-disable-next-line @typescript-eslint/no-require-imports
const envWildcardModule = () => (envWildcard ??= require('./env-wildcard') as typeof EnvWildcard)

/** Tests only: see providePowerShellModule. */
export function provideOnDemandModules(modules: { hooksOff: typeof HooksOff; envWildcard: typeof EnvWildcard }): void {
  hooksOff = modules.hooksOff
  envWildcard = modules.envWildcard
}

/** The tools and the word that hooks-off.ts looks for. */
const NAMED_RE = /velar|claude|codex|copilot|grok|uninstall/i
/** With `$`, the name can be put together inside a word: `$P uninstall`, `npx -c 'a=vel; ${a}ar init'`. */
const canMatter = (c: ShellCommand) => c.argv.some((w) => w.includes('$') || NAMED_RE.test(w)) || (typeof c.dir === 'string' && NAMED_RE.test(c.dir))

/** hooks-off.ts */
export const takesHooksOff = (c: ShellCommand, cwd?: string): boolean => canMatter(c) && hooksOffModule().takesHooksOff(c, cwd)

/** hooks-off.ts */
export function switchesOff(op: NormalizedOperation): boolean {
  const a = shellAnalysisOf(op)
  if (!a || (a.inlineCode.length === 0 && !a.commands.some(canMatter))) return false
  return hooksOffModule().switchesOff(op)
}

/** env-wildcard.ts: only a line with a wildcard. */
export function readsEnvByWildcard(op: NormalizedOperation): boolean {
  const a = shellAnalysisOf(op)
  return !!a && /[*?[]/.test(a.normalized) && envWildcardModule().readsEnvByWildcard(op)
}
