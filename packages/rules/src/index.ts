import type { NormalizedOperation, RuleMatch, RiskLevel } from '@usevelar/shared'
import { RULES, type Rule, type RuleCategory } from './rules'
import { FULL_TEXT, NORMALIZED_VIEWS, VIEW_OF, PS_TOLERANT_VIEWS, shellAnalysisOf, textView } from './shell-rules'
import { commandWithoutData } from './data-text'
import { withoutCarriedText } from './carried-text'
import { builtCommands, COUNTS_FOR_BUILT } from './built-command'
import { readsEnvByWildcard, switchesOff } from './on-demand'
import { WRITTEN_AS } from './push-line'
import type { PowerShellAnalysis } from './powershell-analysis'

export type { Rule, RuleCategory } from './rules'
export { RULES } from './rules'
export { analyzeShellCommand, analyzeShellCommandWith } from './shell-analysis'
import { powerShellModule } from './powershell-lazy'
/** @internal Tests that run these sources (not dist) through vitest hand over the analyzer with this — see powershell-lazy.ts. */
export { providePowerShellModule } from './powershell-lazy'
/** @internal The same for the parts in on-demand.ts. */
export { provideOnDemandModules } from './on-demand'
/** PowerShell analysis (loaded on first call — see powershell-lazy.ts). */
export function analyzePowerShellCommand(...args: Parameters<typeof import('./powershell-analysis').analyzePowerShellCommand>): PowerShellAnalysis {
  return powerShellModule().analyzePowerShellCommand(...args)
}
export type { PowerShellAnalysis } from './powershell-analysis'
export { makeGlobExpander } from './glob-expand'
export type { ShellAnalysis, ShellCommand, DynamicFinding, DynamicKind, InlineCode } from './shell-analysis'
export { GUARDFALL_CORPUS, SAFE_DEV_COMMANDS, SAFE_POWERSHELL_COMMANDS, KNOWN_LIMITS, GUARDFALL_CLASS_LABEL, type GuardfallClass, type GuardfallCase, type KnownLimit } from './guardfall-corpus'

const RANK: Record<RiskLevel, number> = { allow: 0, warn: 1, critical: 2 }

/**
 * First matching rule wins — except that a `warn` match does not end the
 * scan: a later `critical` match overrides it (2026-12-01). Without this, a
 * harmless-looking warn rule earlier in the list shadows a real danger
 * (`sudo find / -delete` stopped at `sudo-command-warn`). An `allow`
 * carve-out still ends the scan, exactly as before.
 */
function firstMatch(operation: NormalizedOperation, rules: Rule[]): RuleMatch {
  let warned: RuleMatch | null = null
  for (const rule of rules) {
    if (!rule.match(operation)) continue
    if (rule.riskLevel === 'warn') {
      warned ??= { ruleId: rule.id, riskLevel: rule.riskLevel }
      continue
    }
    if (warned && rule.riskLevel === 'allow') return warned
    return { ruleId: rule.id, riskLevel: rule.riskLevel }
  }
  if (warned) return warned
  // Unreachable while RULES keeps its default-allow catch-all, but fail
  // safe to 'critical' rather than silently allowing if it's ever removed.
  return { ruleId: 'no-rule-matched-fail-safe', riskLevel: 'critical' }
}

/**
 * Evaluates a normalized operation against the rule catalog. Pure,
 * synchronous, and intentionally cheap — the "local judgement within 50ms"
 * decision path. First matching rule wins; RULES always ends with a catch-all
 * allow rule, so this never returns undefined.
 *
 * Shell commands (2026-12-01, GuardFall): the catalog runs twice — once on
 * the command as written, once on the command as bash will see it (quotes
 * removed, `$IFS` split, line continuations joined, nested `sh -c` strings
 * and substitutions included; see shell-analysis.ts). The STRICTER result
 * wins (ties keep the as-written result), so `r''m -rf /` is judged like
 * `rm -rf /`, and normalization can never make a verdict more permissive.
 *
 * In both, the texts that are only data are left out (2026-12-25): a search
 * term, a commit message, a heredoc that only goes into a file. See
 * data-text.ts. A line that is stopped is judged once more without the texts
 * it only prints, compares or leaves out: see carried-text.ts. A line that is
 * not stopped, and writes and runs a script, is judged once more for the
 * commands which that script puts together: see built-command.ts.
 */
export function evaluate(operation: NormalizedOperation, rules: Rule[] = RULES): RuleMatch {
  const isCommand = (operation.operationType === 'bash' || operation.operationType === 'git' || operation.operationType === 'deploy') && !!operation.command
  if (isCommand && operation.shellDialect === 'auto') return evaluateUnknownShell(operation, rules)
  return evaluateOne(operation, rules)
}

function evaluateOne(operation: NormalizedOperation, rules: Rule[]): RuleMatch {
  const isCommand = (operation.operationType === 'bash' || operation.operationType === 'git' || operation.operationType === 'deploy') && !!operation.command
  if (!isCommand) return firstMatch(operation, rules)
  const result = evaluateCommand(operation, rules)
  if (result.riskLevel === 'critical') return result
  for (const command of builtCommands(operation.command as string, shellAnalysisOf(operation))) {
    const started: NormalizedOperation = { operationType: 'bash', command, cwd: operation.cwd, shellDialect: 'bash' }
    const built = evaluateCommand(started, rules)
    if (built.riskLevel !== 'critical') continue
    // Of the rules about files, only what the command itself says: a script mostly works in a folder of its own.
    if (COUNTS_FOR_BUILT.has(built.ruleId) || (built.ruleId === 'velar-self-protection' && switchesOff(started)) || (built.ruleId === 'bash-env-file-reference' && readsEnvByWildcard(started))) return built
  }
  return result
}

function evaluateCommand(operation: NormalizedOperation, rules: Rule[]): RuleMatch {
  const text = commandWithoutData(operation)
  const analysis = shellAnalysisOf(operation)
  const result = evaluateViews(operation, text, analysis?.withoutData ?? analysis?.normalized ?? (operation.command as string), rules)
  if (result.riskLevel !== 'critical') return result
  // Stopped: once more without the texts it prints, compares or leaves out (carried-text.ts).
  const rest = withoutCarriedText(operation)
  return rest ? evaluateViews(operation, rest.text, rest.normalized, rules) : result
}

/** The stricter result of the command as written (`text`) and as the shell will see it (`normalized`). */
function evaluateViews(operation: NormalizedOperation, text: string, normalized: string, rules: Rule[]): RuleMatch {
  const asWritten = text === operation.command ? operation : textView(operation, text)
  WRITTEN_AS.set(asWritten, { text, normalized })
  const primary = firstMatch(asWritten, rules)
  if (primary.riskLevel === 'critical' || normalized === text) return primary
  const view: NormalizedOperation = { ...operation, command: normalized }
  NORMALIZED_VIEWS.add(view)
  VIEW_OF.set(view, operation)
  WRITTEN_AS.set(view, { text, normalized })
  FULL_TEXT.set(view, shellAnalysisOf(operation)?.normalized ?? normalized)
  const alt = firstMatch(view, rules)
  return RANK[alt.riskLevel] > RANK[primary.riskLevel] ? alt : primary
}

/**
 * The shell is not known (Cursor / Codex on Windows: PowerShell by default,
 * but Git Bash or WSL are possible). Judge the command as BOTH and keep the
 * stricter verdict — except that a dialect in which the text does not even
 * parse is dropped, because that shell would run nothing:
 *   - PowerShell parses the whole script before running any of it;
 *   - bash reads line by line, so a bash syntax error only counts when the
 *     command is a single line.
 * If neither parses, the bash verdict (unparseable → shell-unresolvable) stands.
 */
function evaluateUnknownShell(operation: NormalizedOperation, rules: Rule[]): RuleMatch {
  const asBash: NormalizedOperation = { ...operation, shellDialect: 'bash' }
  PS_TOLERANT_VIEWS.add(asBash)
  const asPs: NormalizedOperation = { ...operation, shellDialect: 'powershell' }
  const bash = shellAnalysisOf(asBash)
  const ps = shellAnalysisOf(asPs) as PowerShellAnalysis | null
  const bashRuns = !(bash?.dynamic.some((d) => d.kind === 'unparseable') && !(operation.command as string).includes('\n'))
  const psRuns = !ps?.parseError
  if (!bashRuns && !psRuns) return evaluateOne(asBash, rules)
  const results: RuleMatch[] = []
  if (bashRuns) results.push(evaluateOne(asBash, rules))
  if (psRuns) results.push(evaluateOne(asPs, rules))
  return results.reduce((a, b) => (RANK[b.riskLevel] > RANK[a.riskLevel] ? b : a))
}
