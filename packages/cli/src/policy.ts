import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { evaluate, type Rule } from '@usevelar/rules'
import { takesPolicyBack } from '@usevelar/rules/dist/policy-restore'
import { addedRule, rulesWith, type AddedRule } from '@usevelar/rules/dist/user-rules'
import type { NormalizedOperation, RuleMatch } from '@usevelar/shared'
import { denyMessage } from './deny-message'
import { chooseLanguage, type Language } from './language'
import { coreOf, dayNumber, dayOf, MAX_DAYS, MAX_POLICY_BYTES, readPolicy, type RuleException, type WrittenPolicy } from './policy-content'
import { foldersUp, hasPolicyFile, POLICY_FILE } from './policy-find'
import { fitsPath, sameFolder } from './policy-target'
import { broken, differs, expired, keptRules, takenBack, tooLong, untrusted } from './policy-text'
import { folderKey, hashOf, readTrust, type TrustRecord, type TrustState } from './policy-trust'
import type { Mistake } from './policy-yaml'

/**
 * What velar.yaml changes in the verdicts (0.8.0).
 *
 *  - What makes it stricter holds at once: the rules that a person adds.
 *  - What makes it weaker holds once a person has confirmed it with `velar policy
 *    trust`: an exception, and taking an own rule out again that was confirmed.
 *    One character of the file is changed, and its exceptions are off.
 *  - An exception ends by itself: after its last day, and at the latest 90 days
 *    after it was confirmed.
 *  - A file that cannot be read is not used, and that is said.
 *
 * So it does not matter who wrote the file: an agent, a colleague, or the
 * author of a repository that was cloned.
 */

export type ExceptionState = 'active' | 'untrusted' | 'expired' | 'too-long'

export interface HeldException {
  exception: RuleException
  state: ExceptionState
  /** The line in velar.yaml. */
  line: number
}

export interface PolicyVerdict extends RuleMatch {
  /** The rule that would have decided without the exception. Not there when another rule stops it all the same. */
  exception?: string
}

export interface Policy {
  /** The folder of velar.yaml. */
  root: string
  /** `none`: it is gone, and rules that were confirmed still hold. `broken`: it is not used. */
  file: 'read' | 'none' | 'broken'
  hash: string
  mistakes: Mistake[]
  /** What the file says; null = it is not there or not used. */
  written: WrittenPolicy | null
  trusted: TrustRecord | null
  /** The file is the one that was confirmed, and was so all the time since. */
  isTrusted: boolean
  /** Exceptions that were confirmed for another version of the file and are not in this one. They hold again should that one come back, until the next `velar policy trust`. */
  earlier: RuleException[]
  /** The person's own rules that hold. */
  rules: AddedRule[]
  /** Of those: confirmed before, and no longer (or no longer so) in the file. */
  kept: AddedRule[]
  exceptions: HeldException[]
  /** From a velar.yaml in a folder above: they hold here too, and no exception of this file reaches them. */
  outer: Rule[]
  /** `rules` and `outer`, for judging and for the message of a stop. */
  added: Rule[]
  judge: (op: NormalizedOperation) => PolicyVerdict
  /** What is to be said to the agent about an exception, when `ruleId` stopped it all the same. Begins with a space in English; '' = nothing. */
  hint: (op: NormalizedOperation, ruleId: string, language: Language) => string
  /** denyMessage(), also for a rule of velar.yaml, with the hint. */
  stopMessage: (ruleId: string, op: NormalizedOperation, language?: Language) => string
  /** What the person should know about the file; null = nothing. */
  notice: (language: Language) => string | null
}

function readFile(root: string): { bytes: Buffer } | { missing: true } | { mistake: Mistake } {
  const file = path.join(root, POLICY_FILE)
  const cannot = (why: string): { mistake: Mistake } => ({ mistake: { line: null, ja: `ファイルを開けません(${why})。`, en: `The file cannot be opened (${why}).` } })
  try {
    const st = fs.statSync(file)
    if (!st.isFile()) return cannot('not a file')
    if (st.size > MAX_POLICY_BYTES) return { mistake: { line: null, ja: `ファイルが大きすぎます(${MAX_POLICY_BYTES / 1024} KB まで)。`, en: `The file is too large (up to ${MAX_POLICY_BYTES / 1024} KB).` } }
    return { bytes: fs.readFileSync(file) }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? 'error'
    // A link that leads nowhere is there, and cannot be read.
    return code === 'ENOENT' && !hasPolicyFile(root) ? { missing: true } : cannot(code)
  }
}

function contentOf(bytes: Buffer): ReturnType<typeof readPolicy> {
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return { mistakes: [{ line: null, ja: '文字コードが UTF-8 ではありません。', en: 'It is not written in UTF-8.' }] }
  }
  try {
    return readPolicy(text)
  } catch (err) {
    // A fault of Velar's own must not stop all work: the file counts as one that cannot be read.
    return { mistakes: [{ line: null, ja: `読んでいる間に、Velar の中で間違いが起きました(${(err as Error).message})。`, en: `Velar failed while reading it (${(err as Error).message}).` }] }
  }
}

export interface LoadOptions {
  home?: string
  now?: number
}

/**
 * The nearest velar.yaml from `folder` upwards, or the nearest folder with
 * confirmed rules: a deleted file does not end them. The rules of the folders
 * above are added: otherwise a repository that is cloned into a project would
 * switch them off with a velar.yaml of its own.
 */
export function loadPolicy(folder: string, options: LoadOptions = {}): Policy | null {
  const home = options.home ?? os.homedir()
  const trust = readTrust(home)
  const roots = foldersUp(folder).filter((dir) => hasPolicyFile(dir) || (trust.size > 0 && isStillWanted(trust.get(folderKey(dir)))))
  return roots.reduceRight<Policy | null>((above, root) => policyOf(root, trust.get(folderKey(root)) ?? null, folder, options, above), null)
}

/** Of a folder without the file: confirmed rules hold on, and exceptions could come back with it. */
const isStillWanted = (s: TrustState | undefined): boolean => !!s && (s.record.rules.length > 0 || (!s.ended && s.record.exceptions.length > 0))

function policyOf(root: string, state: TrustState | null, cwd: string, { home, now = Date.now() }: LoadOptions, above: Policy | null): Policy {
  const outer = above?.added ?? []
  const trusted = state?.record ?? null
  const read = readFile(root)
  const mistakes: Mistake[] = []
  let written: WrittenPolicy | null = null
  let hash = hashOf('')
  if ('mistake' in read) mistakes.push(read.mistake)
  else if ('bytes' in read) {
    hash = hashOf(read.bytes)
    const result = contentOf(read.bytes)
    if ('written' in result) written = result.written
    else mistakes.push(...result.mistakes)
  }
  const file = 'missing' in read ? 'none' : written ? 'read' : 'broken'
  const isTrusted = trusted !== null && file !== 'broken' && trusted.file === hash && !state!.ended

  const inFile = new Set(written?.rules.map(coreOf))
  const kept = trusted?.rules.filter((r) => !inFile.has(coreOf(r))) ?? []
  const rules = [...(written?.rules ?? []), ...kept]

  const today = dayNumber(dayOf(now))!
  const confirmedOn = isTrusted ? dayNumber(dayOf(Date.parse(trusted!.timestamp))) : null
  const stateOf = (e: RuleException): ExceptionState => {
    const last = dayNumber(e.until)!
    if (last < today) return 'expired'
    if (last - (confirmedOn ?? today) > MAX_DAYS) return 'too-long'
    return confirmedOn === null ? 'untrusted' : 'active'
  }
  const exceptions = written?.exceptions.map((exception, k): HeldException => ({ exception, state: stateOf(exception), line: written!.lines.exceptions[k] })) ?? []

  const earlier = trusted && !state!.ended && trusted.file !== hash ? trusted.exceptions.filter((e) => dayNumber(e.until)! >= today && !written?.exceptions.some((w) => JSON.stringify(w) === JSON.stringify(e))) : []

  const own = rules.map((r) => addedRule(r, root, { cwd, home }))
  const added = [...own, ...outer]
  const all = rulesWith(own, new Set(), outer)
  const isFor = (e: RuleException, op: NormalizedOperation): boolean => {
    if (e.command) return !!op.command && op.operationType !== 'mcp_tool_call' && e.command.includes(op.command.trim()) && sameFolder(op.cwd ?? cwd, root)
    if (e.path) return fitsPath(e.path, op, root, cwd)
    return op.operationType === 'mcp_tool_call' && !!op.mcpToolName && e.mcpTool!.includes(op.mcpToolName)
  }

  const policy: Policy = {
    root,
    file,
    hash,
    mistakes,
    written,
    trusted,
    isTrusted,
    earlier,
    rules,
    kept,
    exceptions,
    outer,
    added,
    judge(op) {
      const plain = evaluate(op, all)
      if (plain.riskLevel === 'allow') return plain
      const out = exceptions.filter((h) => h.state === 'active' && isFor(h.exception, op)).map((h) => h.exception.rule)
      if (!out.includes(plain.ruleId)) return plain
      const rest = evaluate(op, rulesWith(own, new Set(out), outer))
      return rest.ruleId === plain.ruleId ? plain : rest.riskLevel === 'critical' ? rest : { ...rest, exception: plain.ruleId }
    },
    hint(op, ruleId, language) {
      const about = exceptions.filter((h) => h.exception.rule === ruleId)
      const meant = about.filter((h) => isFor(h.exception, op))
      if (meant.some((h) => h.state === 'untrusted')) return untrusted(language)
      const late = meant.find((h) => h.state === 'expired')
      if (late) return expired(late.exception.until, language)
      if (meant.some((h) => h.state === 'too-long')) return tooLong(language)
      // A command that holds the one that was confirmed, or the same one in another folder.
      const near = about.flatMap((h) => (h.state === 'active' ? (h.exception.command ?? []) : [])).find((c) => op.command?.includes(c))
      return near === undefined ? '' : differs(near, root, language)
    },
    stopMessage: (ruleId, op, language = chooseLanguage().language) => denyMessage(ruleId, language, added) + policy.hint(op, ruleId, language) + (ruleId === 'velar-self-protection' ? takenBack(takesPolicyBack(op), language) : ''),
    notice(language) {
      if (file === 'broken') return broken(mistakes[0], language)
      const waiting = exceptions.filter((h) => h.state === 'untrusted').length
      if (waiting > 0) return untrusted(language, waiting)
      if (kept.length > 0) return keptRules(kept.length, language)
      return above?.file === 'broken' ? `${above.root}: ${above.notice(language)}` : null
    },
  }
  return policy
}
