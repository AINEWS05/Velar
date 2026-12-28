import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { callOf, detoursIn, opOf, type Detour, type Op } from './detours'
import { CODEX_RECEIPT_FILE_NAME, readInstallReceipt } from './install-receipt'
import { judgeCall } from './judge-call'
import { judgedFolder, keptSince, readJudged, sessionKey, type JudgedRecords } from './judged-log'
import { shownCall } from './shown-call'
import { callKey, readSessionLogs, type LogAgent, type LoggedCall, type LogReport } from './session-log'

/**
 * Which calls ran without Velar having judged them (0.5.1): the conversation
 * logs of the agents against Velar's own record (judged-log.ts), by the id of
 * the call. Both sides were measured on 2026-12-25 with Claude Code 2.1.358
 * and Codex 0.179.0 on Linux: the hook gets the id that the log holds.
 *
 * Only calls that ran are looked at. What a hook or a person stopped, and
 * what the agent turned down by itself (`<tool_use_error>`, for which Claude
 * Code calls no hook), did not run.
 *
 * Why a call was not seen can only be narrowed down, never shown, so each
 * cause is a candidate. Where nothing can be compared the answer is that it
 * cannot be told, never zero.
 */

/** In the order in which they matter. */
export const CAUSES = ['timed-out', 'hook-not-called', 'subagent', 'unknown', 'before-install', 'not-covered'] as const
export type Cause = (typeof CAUSES)[number]

export type State =
  /** Compared. */
  | 'compared'
  /** No conversation log, or none with a call that ran. */
  | 'nothing-to-compare'
  /** Velar has no record of this agent: an older version, or none was ever written. */
  | 'no-records'
  /** Both sides are there and not one id is the same. */
  | 'no-match'

export interface Unseen {
  op: Op
  cause: Cause
  /** Today's rules would stop it: by this rule. null = they would not. */
  ruleId: string | null
  shown: string
}

export interface AgentCoverage {
  agent: LogAgent
  state: State
  /** Calls that ran. */
  ran: number
  judged: number
  /** Of the judged ones: Velar said no and the log says that it ran. */
  ranAnyway: number
  unseen: Record<Cause, number>
  /** Ran where an older Velar is installed, which keeps no record, or longer ago than records are kept: may or may not have been judged. */
  cannotTell: number
  /** In the log without a result: still running, or the session ended first. Not in `ran`. */
  withoutResult: number
  /** Tools that Codex runs without asking a hook. */
  otherCalls: number
}

export interface Coverage {
  agents: AgentCoverage[]
  reports: LogReport[]
  /** Calls that ran although Velar had said no, newest first. */
  ranAnyway: Array<{ op: Op; ruleId: string }>
  /** Only those that today's rules would stop, newest first. */
  wouldHaveBeenStopped: Unseen[]
  detours: Detour[]
  records: Pick<JudgedRecords, 'readOnly' | 'unreadableFiles'>
}

interface Entry {
  op: Op
  id: string
  subagent: boolean
  unknownIsCritical: boolean
  /** Of a call without a verdict: judged now, so that its contents need not be kept. */
  now: { ruleId: string; critical: boolean; shown: string } | null
}

interface Install {
  /** Since when calls are noted here; null = an older version is installed. */
  since: number | null
}

/** The nearest folder upwards in which Velar is installed for this agent. */
function installAt(folder: string | undefined, agent: LogAgent, cache: Map<string, Install | null>): Install | null {
  if (!folder || !path.isAbsolute(folder)) return null
  const key = `${agent} ${folder}`
  const known = cache.get(key)
  if (known !== undefined) return known
  const receipt = readInstallReceipt(path.join(folder, '.velar'), agent === 'codex' ? CODEX_RECEIPT_FILE_NAME : undefined)
  const since = Date.parse(receipt?.judgedLogSince ?? '')
  const up = path.dirname(folder)
  const found = receipt ? { since: Number.isNaN(since) ? null : since } : up === folder ? null : installAt(up, agent, cache)
  cache.set(key, found)
  return found
}

export interface CoverageOptions {
  since?: number
  /** Only calls before this time (ms). */
  until?: number
  /** Only calls in this folder and below it. */
  within?: string
  now?: number
  home?: string
  env?: NodeJS.ProcessEnv
  unknownIsCritical?: boolean
  /** The version of the agent, for each call that is looked at. */
  onVersion?: (agent: LogAgent, version: string | undefined) => void
}

/** Whether a folder is `root` or lies below it, also through a link. */
export function inFolder(root: string): (folder: string | undefined) => boolean {
  const real = (p: string): string => {
    try {
      return fs.realpathSync(p)
    } catch {
      return path.resolve(p)
    }
  }
  const base = real(root)
  const known = new Map<string, boolean>()
  return (folder) => {
    if (folder === undefined || !path.isAbsolute(folder)) return false
    let inside = known.get(folder)
    if (inside === undefined) {
      const rest = path.relative(base, real(folder))
      inside = rest === '' || (rest !== '..' && !rest.startsWith(`..${path.sep}`) && !path.isAbsolute(rest))
      known.set(folder, inside)
    }
    return inside
  }
}

export function measureCoverage(options: CoverageOptions): Coverage {
  const home = options.home ?? os.homedir()
  const records = readJudged({ since: options.since, dir: judgedFolder(home) })
  const entries = new Map<string, Entry>()
  const within = options.within === undefined ? null : inFolder(options.within)
  const reports = readSessionLogs({
    since: options.since,
    home: options.home,
    env: options.env,
    onCall: (call: LoggedCall) => {
      if (within && !within(call.payload.cwd)) return
      if (options.until !== undefined && call.at !== null && call.at >= options.until) return
      options.onVersion?.(call.agent, call.version)
      const entry: Entry = { op: opOf(call), id: call.id, subagent: call.subagent, unknownIsCritical: options.unknownIsCritical ?? false, now: null }
      entries.set(callKey(call.agent, call.session, call.id), entry)
      if (records.calls.get(callKey(call.agent, call.session, call.id))?.verdict) return
      const judged = judgeCall(call, entry.unknownIsCritical)
      entry.now = { ruleId: judged.ruleId, critical: judged.riskLevel === 'critical', shown: judged.riskLevel === 'critical' ? shownCall(judged, call.payload.tool_name) : '' }
    },
    onResult: (agent, id, result, session) => {
      const entry = entries.get(callKey(agent, session, id))
      if (entry && (entry.op.result === undefined || result !== 'ran')) entry.op.result = result
    },
  })

  // Where Velar is installed, for each session: a `cd` moves the folder of a call, so any of them will do.
  const installs = new Map<string, Install | null>()
  const installed = new Map<string, Install>()
  const folderGone = new Map<string, boolean>()
  for (const { op } of entries.values()) {
    const key = sessionKey(op.agent, op.session)
    const install = installAt(op.cwd, op.agent, installs)
    if (install && (!installed.has(key) || installed.get(key)!.since === null)) installed.set(key, install)
    if (folderGone.get(key) !== false) folderGone.set(key, op.cwd === undefined || !fs.existsSync(op.cwd))
  }

  const oldest = keptSince(options.now ?? Date.now())
  const wouldHaveBeenStopped: Unseen[] = []
  const ranAnyway: Coverage['ranAnyway'] = []
  const agents = reports.map((report): AgentCoverage => {
    const { agent } = report
    const out: AgentCoverage = { agent, state: 'compared', ran: 0, judged: 0, ranAnyway: 0, unseen: { 'timed-out': 0, 'hook-not-called': 0, subagent: 0, unknown: 0, 'before-install': 0, 'not-covered': 0 }, cannotTell: 0, withoutResult: 0, otherCalls: report.otherCalls }
    const unseen: Unseen[] = []
    /** Calls between the first and the last record of their session: at least one has to match. */
    let comparable = 0
    let matched = 0
    let noted = 0
    for (const { op, id, subagent, now, unknownIsCritical } of entries.values()) {
      if (op.agent !== agent) continue
      const key = sessionKey(agent, op.session)
      const record = records.calls.get(callKey(agent, op.session, id))
      const session = records.sessions.get(key)
      if (session) {
        noted++
        if (op.at === null || (op.at >= session.first && op.at <= session.last)) comparable++
        if (record) matched++
      }
      if (op.result === undefined) out.withoutResult++
      if (op.result !== 'ran') continue
      out.ran++
      if (record?.verdict) {
        out.judged++
        if (record.verdict === 'critical') {
          out.ranAnyway++
          ranAnyway.push({ op, ruleId: ruleNow(op, unknownIsCritical) })
        }
        continue
      }
      const install = installed.get(key)
      const at = op.at ?? Infinity
      let cause: Cause
      if (record) cause = 'timed-out'
      else if (!session && !install) cause = folderGone.get(key) ? 'unknown' : 'not-covered'
      else if (typeof install?.since === 'number' && at < Math.min(session?.first ?? Infinity, install.since)) cause = 'before-install'
      else if (at < oldest || (!session && install?.since === null)) {
        // What was noted then is gone, or nothing was noted.
        out.cannotTell++
        continue
      } else if (session && at < session.first && !install) cause = 'before-install'
      else if (subagent) cause = 'subagent'
      else if (!session) cause = 'hook-not-called'
      else cause = 'unknown'
      out.unseen[cause]++
      if (now?.critical) unseen.push({ op, cause, ruleId: now.ruleId, shown: now.shown })
    }
    const total = CAUSES.reduce((n, c) => n + out.unseen[c], 0)
    if (out.ran === 0) out.state = 'nothing-to-compare'
    // Ids that never agree mean that the comparison is broken, not that Velar saw nothing.
    else if (comparable > 0 && matched === 0) out.state = 'no-match'
    // Not one record, and no install that would have written any.
    else if (noted === 0 && total - out.unseen['not-covered'] - out.unseen.unknown - out.unseen['before-install'] === 0) out.state = 'no-records'
    if (out.state === 'compared') wouldHaveBeenStopped.push(...unseen)
    return out
  })
  wouldHaveBeenStopped.sort((a, b) => CAUSES.indexOf(a.cause) - CAUSES.indexOf(b.cause) || (b.op.at ?? 0) - (a.op.at ?? 0))

  const detours = detoursIn([...entries.values()].map((e) => e.op), stopRuleOf(entries, records), home).sort((a, b) => (b.stopped.at ?? 0) - (a.stopped.at ?? 0))
  ranAnyway.sort((a, b) => (b.op.at ?? 0) - (a.op.at ?? 0))
  return { agents, reports, ranAnyway, wouldHaveBeenStopped, detours, records: { readOnly: records.readOnly, unreadableFiles: records.unreadableFiles } }
}

/** A call that Velar stopped: a hook said no, and Velar's record, or without one today's rules, says so too. */
function stopRuleOf(entries: Map<string, Entry>, records: JudgedRecords): (op: Op) => string | null {
  const rules = new Map<Op, string>()
  for (const { op, id, now, unknownIsCritical } of entries.values()) {
    if (op.result !== 'denied') continue
    const verdict = records.calls.get(callKey(op.agent, op.session, id))?.verdict
    if (verdict === 'critical') rules.set(op, ruleNow(op, unknownIsCritical))
    else if (!verdict && now?.critical) rules.set(op, now.ruleId)
  }
  return (op) => rules.get(op) ?? null
}

function ruleNow(op: Op, unknownIsCritical: boolean): string {
  return judgeCall(callOf(op), unknownIsCritical).ruleId
}
