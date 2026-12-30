import type { NormalizedOperation, RuleMatch, RiskLevel } from '@usevelar/shared'
import { RULES, type Rule, type RuleCategory } from './rules'
import { FULL_TEXT, NORMALIZED_VIEWS, VIEW_OF, PS_TOLERANT_VIEWS, shellAnalysisOf, textView, readsSensitiveFile } from './shell-rules'
import { commandWithoutData } from './data-text'
import { inlineCodeRisks, risksBesideStarts, withStartsApart } from './inline-code'
import { fixedStarts, plainLine, shownSecrets, wrapped } from './parts'
import { noteFailure, orUnread } from './unread'
import { withoutCarriedText } from './carried-text'
import { builtCommands, COUNTS_FOR_BUILT } from './built-command'
import { readsEnvByWildcard, switchesOff } from './on-demand'
import { WRITTEN_AS } from './push-line'
import { mayBePlainer, mayBeWrapped, mayCapture } from './wrapper-names'
import type { Unwrapped } from './wrapped'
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

/** The line could not be read to the end: see unread.ts. */
const UNREAD: RuleMatch = { ruleId: 'shell-unresolvable', riskLevel: 'critical' }

const RANK: Record<RiskLevel, number> = { allow: 0, warn: 1, critical: 2 }
const stricter = (a: RuleMatch, b: RuleMatch): RuleMatch => (RANK[b.riskLevel] > RANK[a.riskLevel] ? b : a)

/**
 * First matching rule wins — except that a `warn` match does not end the
 * scan: a later `critical` match overrides it (2026-12-01). Without this, a
 * harmless-looking warn rule earlier in the list shadows a real danger
 * (`sudo find / -delete` stopped at `sudo-command-warn`). An `allow`
 * carve-out still ends the scan, exactly as before.
 */
function firstMatch(operation: NormalizedOperation, rules: Rule[]): RuleMatch {
  let warned: RuleMatch | null = null
  let unread: RuleMatch | null = null
  for (const rule of rules) {
    try {
      if (!rule.match(operation)) continue
    } catch {
      noteFailure(rule.id)
      if (rule.riskLevel === 'allow') continue
      // What a rule that stops could not read does not go through. A later rule may still say more about it.
      if (rule.riskLevel === 'critical') {
        unread ??= operation.command ? UNREAD : { ruleId: rule.id, riskLevel: rule.riskLevel }
        continue
      }
    }
    if (rule.riskLevel === 'warn') {
      warned ??= { ruleId: rule.id, riskLevel: rule.riskLevel }
      continue
    }
    if (rule.riskLevel === 'allow' && (unread ?? warned)) return unread ?? warned!
    return { ruleId: rule.id, riskLevel: rule.riskLevel }
  }
  if (unread ?? warned) return unread ?? warned!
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
 *
 * A line that is stopped only because a small program on it (`python3 -c …`)
 * starts something is judged once more, with the commands that the program
 * starts written behind it, when all of their words are fixed text: see
 * fixed-starts.ts. Each of them is also judged by itself.
 *
 * What is judged is the line in its plainest form (plain-line.ts): the same
 * command can be written with quotes, paths, variables and options in many ways.
 *
 * A command inside another one (`npx -c '…'`, `find -exec`, `ssh host '…'`, a
 * script that the line writes and runs) is judged once more as if it were
 * typed: see wrapped.ts and judgeWrapped() below.
 */
export function evaluate(operation: NormalizedOperation, rules: Rule[] = RULES): RuleMatch {
  const isCommand = (operation.operationType === 'bash' || operation.operationType === 'git' || operation.operationType === 'deploy') && !!operation.command
  if (!isCommand) return firstMatch(operation, rules)
  linesLeft = MAX_LINES
  try {
    return operation.shellDialect === 'auto' ? evaluateUnknownShell(operation, rules) : evaluateOne(operation, rules)
  } catch {
    noteFailure('line')
    return UNREAD
  }
}

function evaluateOne(operation: NormalizedOperation, rules: Rule[], depth = 0, isBare = false): RuleMatch {
  const isCommand = (operation.operationType === 'bash' || operation.operationType === 'git' || operation.operationType === 'deploy') && !!operation.command
  if (!isCommand) return firstMatch(operation, rules)
  if (operation.shellDialect === 'powershell') return evaluateLine(operation, rules, depth)
  const typed = operation.command as string
  const command = mayBePlainer(typed) ? plainLine().plainLine(typed) : typed
  if (command !== typed) {
    const plain: NormalizedOperation = { ...operation, command }
    if (PS_TOLERANT_VIEWS.has(operation)) PS_TOLERANT_VIEWS.add(plain)
    operation = plain
  }
  let result = evaluateLine(operation, rules, depth)
  if (!isBare && mayCapture(command)) result = judgeCaptured(operation, rules, depth, result)
  const analysis = shellAnalysisOf(operation)
  return analysis && mayBeWrapped(operation.command as string, analysis) ? judgeWrapped(operation, rules, depth, result) : result
}

/**
 * `x=$(…)`, when nothing is done with the value: the commands in it get the
 * answer of the typed ones. One thing is different: typed, `op read …` shows
 * the secret, and here the variable takes it. Whether a secret is shown is
 * asked of the line itself, where `echo "$x"` stands (shown-secrets.ts). What
 * is printed (`echo "$(…)"`) is asked as if it were typed.
 */
function judgeCaptured(operation: NormalizedOperation, rules: Rule[], depth: number, result: RuleMatch): RuleMatch {
  const { withoutCapture } = plainLine()
  const command = withoutCapture(operation.command as string)
  if (command === null || depth >= MAX_LAYERS || linesLeft-- <= 0) return result
  const judge = (c: string, by: Rule[]) => evaluateOne({ ...operation, operationType: 'bash', command: c }, by, depth + 1, true)
  const bare = judge(command, rules.map(withoutShown))
  if (bare.riskLevel === 'critical') return stricter(result, bare)
  const printed = withoutCapture(operation.command as string, true)
  const shown = printed === null ? null : judge(printed, rules.filter((r) => r.riskLevel === 'allow' || r.id === 'sensitive-file-read'))
  if (shown?.riskLevel === 'critical') return stricter(result, shown)
  if (result.riskLevel !== 'critical' || (!shown && shownSecrets().showsSecret(operation))) return stricter(result, bare)
  return stricter(OUTPUT_AS_VALUE, bare)
}
/** The rule about secrets, for the files alone. */
const withoutShown = (r: Rule): Rule => (r.id === 'sensitive-file-read' ? { ...r, match: readsSensitiveFile } : r)
const OUTPUT_AS_VALUE: RuleMatch = { ruleId: 'command-output-as-value', riskLevel: 'warn' }

/** `npx -c 'npx -c "…"'`: how many layers are taken off, and how many lines are judged for one command. More is no everyday command, and stopped. */
const MAX_LAYERS = 6
const MAX_LINES = 60
let linesLeft = 0
const TOO_DEEP: RuleMatch = { ruleId: 'shell-unresolvable', riskLevel: 'critical' }
const HERE = new Set(['here'] as const)
const THERE = new Set(['there'] as const)
const CONTAINER = new Set(['container'] as const)
const ELSEWHERE = new Set(['there', 'container'] as const)

/**
 * The line with its wrappers taken off (wrapped.ts).
 *
 * On this machine a wrapped command gets the answer of the typed one. It can
 * stop a line that went through. It lets a line through that was stopped only
 * when it does exactly the same, and when what is left of the wrapper goes
 * through too: `bash -c 'grep -rn "\.env" src'`.
 *
 * On another machine or in a container only the rules count that are not about
 * the files of this machine (COUNTS_ANYWHERE).
 */
function judgeWrapped(operation: NormalizedOperation, rules: Rule[], depth: number, result: RuleMatch): RuleMatch {
  const { unwrapLine, ASKS_GIT_HERE, COUNTS_ANYWHERE, isOwnDatabase, CANNOT_BE_KNOWN, countsInScript } = wrapped()
  const line = operation.command as string
  const judge = (command: string, by: Rule[]): RuleMatch => {
    if (depth >= MAX_LAYERS || linesLeft-- <= 0) return TOO_DEEP
    const typed: NormalizedOperation = { ...operation, operationType: 'bash', command }
    if (PS_TOLERANT_VIEWS.has(operation)) PS_TOLERANT_VIEWS.add(typed)
    return evaluateOne(typed, by, depth + 1)
  }
  /** The answer for the new line. The texts can go through each for itself: on one line with other commands, some rules see them as one. */
  const answerFor = (u: Unwrapped, by: Rule[]): RuleMatch => {
    const typed = judge(u.typed, by)
    if (typed.riskLevel !== 'critical' || !u.exact || !u.apart?.length) return typed
    const each = u.apart.map((text) => judge(text, by)).reduce(stricter)
    return each.riskLevel === 'critical' ? typed : each
  }
  const here = unwrapLine(line, HERE)
  const all = here ?? unwrapLine(line, ELSEWHERE)
  if (!all) return result
  if (result.riskLevel === 'critical') {
    if (!all.exact) return result
    const answer = answerFor(all, rules)
    // `sh -c '"$@"' _ …`: with the words in it there is a better reason than "cannot be known".
    if (answer.riskLevel === 'critical') return CANNOT_BE_KNOWN.has(result.ruleId) ? answer : result
    return judge(all.outer, rules).riskLevel === 'critical' ? result : answer
  }
  if (here) {
    const by = here.otherFolders ? rules.filter((r) => !ASKS_GIT_HERE.has(r.id)) : rules
    const answer = answerFor(here, by)
    /** The script itself, and what is in the wrappers in it: `npx -c 'node -e "…"'`. */
    const counts = (typed: string): boolean => {
      for (let n = 0, layer: string | undefined = typed; layer !== undefined && n < MAX_LAYERS; n++) {
        const command: string = mayBePlainer(layer) ? plainLine().plainLine(layer) : layer
        const analysis = shellAnalysisOf({ ...operation, operationType: 'bash', command })
        if (!analysis || countsInScript(answer.ruleId, analysis, operation.cwd)) return true
        layer = unwrapLine(command, HERE)?.typed
      }
      return false
    }
    if (!here.script || !CANNOT_BE_KNOWN.has(answer.ruleId) || counts(here.typed)) return stricter(result, answer)
    return stricter(result, answerFor(here, by.filter((r) => !CANNOT_BE_KNOWN.has(r.id))))
  }
  const anywhere = rules.filter((r) => r.riskLevel === 'allow' || COUNTS_ANYWHERE.has(r.id))
  const there = unwrapLine(line, THERE)
  const answer = there ? stricter(result, answerFor(there, anywhere)) : result
  const container = unwrapLine(line, CONTAINER)
  const inContainer = container && answerFor(container, anywhere)
  return inContainer && !isOwnDatabase(inContainer.ruleId, container.typed) ? stricter(answer, inContainer) : answer
}

/** One line as it stands, with the programs and scripts on it. */
function evaluateLine(operation: NormalizedOperation, rules: Rule[], depth: number): RuleMatch {
  let result = evaluateCommand(operation, rules)
  const starts = () => orUnread('fixed-starts', () => judgeStarts(operation, rules, depth), null) ?? result
  if (result.ruleId === 'inline-interpreter-risky') result = starts()
  // In another place that rule does not count, but what the program starts does.
  else if (result.riskLevel !== 'critical' && shellAnalysisOf(operation)?.inlineCode.length && !rules.some((r) => r.id === 'inline-interpreter-risky')) result = stricter(result, starts())
  if (result.riskLevel === 'critical') return result
  for (const command of builtCommands(operation.command as string, shellAnalysisOf(operation))) {
    const started: NormalizedOperation = { operationType: 'bash', command, cwd: operation.cwd, shellDialect: 'bash' }
    const built = evaluateCommand(started, rules)
    if (built.riskLevel !== 'critical') continue
    // Of the rules about files, only what the command itself says: a script mostly works in a folder of its own.
    if (COUNTS_FOR_BUILT.has(built.ruleId) || (built.ruleId === 'velar-self-protection' && switchesOff(started)) || (built.ruleId === 'bash-env-file-reference' && readsEnvByWildcard(started)) || (built.ruleId === 'sensitive-file-read' && shownSecrets().showsSecret(started))) return built
  }
  return result
}

/** `python3 -c "… subprocess.run(['node', '-e', '…'])"`: how far programs in programs are followed. */
const MAX_PROGRAMS = 3

/** The line with the commands that its small programs start judged as if they were typed. null = it stays stopped: something in a program is not known, or does more than start a command. */
function judgeStarts(operation: NormalizedOperation, rules: Rule[], depth: number): RuleMatch | null {
  if (depth >= MAX_PROGRAMS) return null
  const analysis = shellAnalysisOf(operation)
  const risky = (analysis?.inlineCode ?? []).filter((p) => inlineCodeRisks(p).length > 0)
  if (risky.length === 0 || risky.some((p) => risksBesideStarts(p).length > 0)) return null
  // `python3 -c … <<EOF`: the command that it starts reads that text.
  if (analysis?.steps?.some((s) => s.input !== undefined && risky.some((p) => p.by === s.command && p.code !== s.input))) return null
  const lines = risky.map((p) => fixedStarts().linesStartedBy(p, operation.command as string))
  if (!lines.every((l) => l !== null)) return null
  const typedAs = (shellDialect: 'bash' | 'powershell') => (command: string): NormalizedOperation => ({ operationType: 'bash', command, cwd: operation.cwd, shellDialect })
  for (const command of [...lines.flatMap((l) => l.alone.map(typedAs('bash'))), ...lines.flatMap((l) => l.onWindows.map(typedAs('powershell')))]) {
    const typed = evaluateOne(command, rules, depth + 1)
    if (typed.riskLevel === 'critical') return typed
  }
  // On the line itself: what it writes, sets and moves to before counts for the command too.
  const whole: NormalizedOperation = { ...operation, command: `${operation.command}\n${lines.flatMap((l) => l.together).join('\n')}` }
  if (PS_TOLERANT_VIEWS.has(operation)) PS_TOLERANT_VIEWS.add(whole)
  // Swallowed by the end of the line (an open heredoc): then nothing was looked at.
  if ((shellAnalysisOf(whole)?.commands.length ?? 0) <= (analysis?.commands.length ?? 0)) return null
  const result = withStartsApart(risky, () => evaluateCommand(whole, rules))
  // `python3 - <<EOF` too is written down as a program that ran.
  return result.riskLevel === 'allow' ? firstMatch({ operationType: 'bash', command: 'python3 -c x' }, rules) : result
}

function evaluateCommand(operation: NormalizedOperation, rules: Rule[]): RuleMatch {
  const text = orUnread('data-text', () => commandWithoutData(operation), operation.command as string)
  const analysis = shellAnalysisOf(operation)
  const result = evaluateViews(operation, text, analysis?.withoutData ?? analysis?.normalized ?? (operation.command as string), rules)
  if (result.riskLevel !== 'critical') return result
  // Stopped: once more without the texts it prints, compares or leaves out (carried-text.ts).
  const rest = orUnread('carried-text', () => withoutCarriedText(operation), null)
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
  return results.reduce(stricter)
}
