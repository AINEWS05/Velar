import fs from 'node:fs'
import path from 'node:path'
import { RULES } from '@usevelar/rules'
import { AGENT_FILES, HOOK_AGENTS } from './agent-hooks'
import { CAUSES, measureCoverage } from './coverage'
import { CODEX_RECEIPT_FILE_NAME, readInstallReceipt } from './install-receipt'
import { HIDDEN_LOG } from './output-hiding'
import { loadPolicy } from './policy'
import { heldActive } from './policy-text'
import { checkRecords, type Link, type RecordCheck } from './record-chain'
import { SECRET_KINDS, type SecretKind } from './secret-output'

/**
 * What `velar report` counts (0.7.0). Only numbers, names of agents, versions
 * and dates leave this file: no command, no file name, no name of a project,
 * a person or a computer. A name that is not known here becomes "other".
 */

export const REPORT_AGENTS = ['claude-code', 'codex', 'copilot-cli', 'grok-build', 'cursor', 'other'] as const
export type ReportAgent = (typeof REPORT_AGENTS)[number]

/** Rules by what they are about, in the order of the report. */
export const REASONS = ['secrets', 'exfiltration', 'production_db', 'deploy', 'destructive', 'package_ci_config', 'velar', 'unclear', 'own', 'other'] as const
export type Reason = (typeof REASONS)[number]

const OF_RULE = new Map<string, Reason>(
  Object.entries({
    'velar-self-protection': 'velar',
    'shell-unresolvable': 'unclear',
    'command-output-as-value': 'unclear',
    'inline-interpreter-exec': 'unclear',
    'mcp-unknown-tool-default': 'unclear',
    'unclassified-tool-default': 'unclear',
    'hook-input-unreadable': 'unclear',
    'no-rule-matched-fail-safe': 'unclear',
  } as const),
)
const REASON_OF = new Map<string, Reason>(RULES.map((r) => [r.id, OF_RULE.get(r.id) ?? (r.category === 'destructive_command' ? 'destructive' : r.category)]))
/** `own`: a rule of velar.yaml. Its name is a word of the person, and stays here. */
export const reasonOf = (ruleId: unknown): Reason => (typeof ruleId === 'string' ? (OF_RULE.get(ruleId) ?? REASON_OF.get(ruleId) ?? (ruleId.startsWith('user-') ? 'own' : 'other')) : 'other')

export interface AgentRow {
  agent: ReportAgent
  /** As the agent's own logs of this time say; empty = they do not. */
  versions: string[]
  /** The one that is installed now, when the logs say nothing. */
  installedVersion: string | null
  seen: number
  stopped: number
  /** Operations that ran, by the agent's own log, against Velar's record. null = there is no log to compare with. */
  notSeen: { ran: number; missed: number; cannotTell: number; ranAnyway: number } | null
}

export interface RecordRow extends RecordCheck {
  what: 'operations' | 'hidden'
}

/** An exception of velar.yaml that is in effect when the report is made. What it is for, and why, are words of the person: they are not in here. */
export interface ExceptionRow {
  reason: Reason
  target: 'command' | 'path' | 'mcp-tool'
  until: string
  /** Milliseconds: when a person confirmed it. */
  confirmed: number
}

export interface ReportData {
  /** Milliseconds: from the first day, and up to but without `until`. */
  since: number
  until: number
  seen: number
  stopped: number
  /** Let through with a warning. */
  warned: number
  /** Judged dangerous and let through all the same, because a person said yes (versions before 0.5.0). */
  allowedByPerson: number
  /** Judged dangerous, and the agent was left to ask a person. What the answer was is not known (0.4.x). */
  asked: number
  /** Let through because of an exception in velar.yaml. */
  excepted: number
  exceptions: ExceptionRow[]
  byReason: Array<{ reason: Reason; stops: number; warns: number; stopped: number }>
  agents: AgentRow[]
  hidden: { kinds: Array<{ kind: SecretKind; count: number }>; total: number; passedOn: number }
  /** Velar versions installed in this folder now. */
  installed: string[]
  records: RecordRow[]
  unreadableLines: number
  /** Time of the oldest record there is, whatever the period. */
  firstRecord: number | null
  /** false: too many folders to look for records in every one. */
  allFolders: boolean
}

export interface ReportOptions {
  cwd: string
  since: number
  until: number
  home?: string
  env?: NodeJS.ProcessEnv
  now?: number
  /** Asks an installed agent for its version. */
  versionOf?: (agent: ReportAgent) => string | null
}

const VERSION_RE = /^\d+\.\d+\.\d+$/
const MAX_VERSIONS = 6
/** What others wrote, and what is built: large, and hardly a place to work in. Looked into only for records directly there. */
const PARTS = new Set(['node_modules', '.git', '.venv', 'venv', '__pycache__', '.next'])
/** Enough for a large repository, and a second or two. */
const MAX_FOLDERS = 20_000

/** The `.velar` folders of a project: its own, and those of folders below it that an agent worked in. `all` false: there were too many folders to look into every one. */
export function velarFolders(root: string, max = MAX_FOLDERS): { folders: string[]; all: boolean } {
  const folders: string[] = []
  const has = (dir: string): boolean => {
    try {
      return fs.lstatSync(path.join(dir, '.velar')).isDirectory()
    } catch {
      return false
    }
  }
  // The nearest first, so that a limit takes away the farthest.
  const queue = [root]
  let k = 0
  for (; k < queue.length && k < max; k++) {
    const dir = queue[k]
    if (has(dir)) folders.push(path.join(dir, '.velar'))
    if (PARTS.has(path.basename(dir)) && dir !== root) continue
    try {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) if (e.isDirectory() && e.name !== '.velar') queue.push(path.join(dir, e.name))
    } catch {
      // Not ours to read.
    }
  }
  return { folders, all: k === queue.length }
}

type Json = Record<string, unknown>

/** The records of one file in the period. Returns how many lines could not be read. */
function eachRecord(file: string, since: number, until: number, use: (e: Json) => void, time: (at: number) => void = () => {}): number {
  let raw: string
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch {
    return 0
  }
  let unreadable = 0
  for (const line of raw.split('\n')) {
    if (line.trim() === '') continue
    let e: unknown
    try {
      e = JSON.parse(line)
    } catch {
      e = null
    }
    const at = e !== null && typeof e === 'object' ? Date.parse(String((e as Json).timestamp)) : NaN
    if (Number.isNaN(at)) {
      unreadable++
      continue
    }
    time(at)
    if (at >= since && at < until) use(e as Json)
  }
  return unreadable
}

const agentOf = (name: unknown): ReportAgent => ((REPORT_AGENTS as readonly unknown[]).includes(name) ? (name as ReportAgent) : 'other')

function installedVelar(velarDir: string): string[] {
  const receipts = [undefined, CODEX_RECEIPT_FILE_NAME, ...HOOK_AGENTS.map((a) => AGENT_FILES[a].receipt)]
  return [...new Set(receipts.map((name) => readInstallReceipt(velarDir, name)?.cliVersion).filter((v): v is string => typeof v === 'string' && VERSION_RE.test(v)))]
}

const byVersion = (a: string, b: string): number => a.localeCompare(b, 'en', { numeric: true })

export function gatherReport(o: ReportOptions): ReportData {
  const { since, until } = o
  const agents = new Map<ReportAgent, AgentRow>()
  const rowOf = (agent: ReportAgent): AgentRow => {
    let row = agents.get(agent)
    if (!row) agents.set(agent, (row = { agent, versions: [], installedVersion: null, seen: 0, stopped: 0, notSeen: null }))
    return row
  }
  const stoppedBy = new Map<Reason, number>()
  const kinds = new Map<SecretKind, number>()
  const data: ReportData = {
    since,
    until,
    seen: 0,
    stopped: 0,
    warned: 0,
    allowedByPerson: 0,
    asked: 0,
    excepted: 0,
    exceptions: [],
    byReason: [],
    agents: [],
    hidden: { kinds: [], total: 0, passedOn: 0 },
    installed: installedVelar(path.join(o.cwd, '.velar')),
    records: [],
    unreadableLines: 0,
    firstRecord: null,
    allFolders: true,
  }
  const older = (at: number): void => void (data.firstRecord = Math.min(at, data.firstRecord ?? at))

  const { folders, all } = velarFolders(o.cwd)
  data.allFolders = all
  for (const dir of folders) {
    const events = path.join(dir, 'events.jsonl')
    data.unreadableLines += eachRecord(events, since, until, (e) => {
      const row = rowOf(agentOf(e.agentName))
      data.seen++
      row.seen++
      if (e.decision === 'blocked') {
        data.stopped++
        row.stopped++
        const reason = reasonOf(e.matchedRuleId)
        stoppedBy.set(reason, (stoppedBy.get(reason) ?? 0) + 1)
      } else if (typeof e.exception === 'string') data.excepted++
      else if (e.decision === 'asked') data.asked++
      else if (e.riskLevel === 'critical') data.allowedByPerson++
      else if (e.riskLevel === 'warn') data.warned++
    }, older)
    const hidden = path.join(dir, HIDDEN_LOG)
    data.unreadableLines += eachRecord(hidden, since, until, (e) => {
      for (const [kind, n] of Object.entries((e.kinds ?? {}) as Json)) {
        if (!(SECRET_KINDS as readonly string[]).includes(kind) || !Number.isSafeInteger(n) || (n as number) < 1) continue
        if (e.passedOn === true) data.hidden.passedOn += n as number
        else {
          data.hidden.total += n as number
          kinds.set(kind as SecretKind, (kinds.get(kind as SecretKind) ?? 0) + (n as number))
        }
      }
    })
    for (const [what, file] of [
      ['operations', events],
      ['hidden', hidden],
    ] as const) {
      const { noted: _noted, ...check } = checkRecords(file, o.home)
      if (check.lines > 0 || check.endMissing || check.state === 'unreadable') data.records.push({ what, ...check })
    }
  }

  const versions = new Map<ReportAgent, Set<string>>()
  const coverage = measureCoverage({
    since,
    until,
    within: o.cwd,
    now: o.now,
    home: o.home,
    env: o.env,
    onVersion: (agent, v) => {
      if (!versions.has(agent)) versions.set(agent, new Set())
      if (v !== undefined && VERSION_RE.test(v)) versions.get(agent)!.add(v)
    },
  })
  for (const a of coverage.agents) {
    if (a.ran === 0) continue
    const missed = CAUSES.reduce((n, c) => n + a.unseen[c], 0)
    rowOf(a.agent).notSeen = a.state === 'compared' ? { ran: a.ran, missed, cannotTell: a.cannotTell, ranAnyway: a.ranAnyway } : { ran: a.ran, missed: 0, cannotTell: a.ran, ranAnyway: 0 }
  }
  for (const row of agents.values()) {
    row.versions = [...(versions.get(row.agent) ?? [])].sort(byVersion).slice(-MAX_VERSIONS)
    if (row.versions.length === 0) {
      const now = o.versionOf?.(row.agent) ?? null
      row.installedVersion = now !== null && VERSION_RE.test(now) ? now : null
    }
  }
  data.agents = [...agents.values()].sort((a, b) => REPORT_AGENTS.indexOf(a.agent) - REPORT_AGENTS.indexOf(b.agent))
  const policy = loadPolicy(o.cwd, { home: o.home, now: o.now })
  data.exceptions = heldActive(policy).map(({ exception: e }) => ({ reason: reasonOf(e.rule), target: e.command ? 'command' : e.path ? 'path' : 'mcp-tool', until: e.until, confirmed: Date.parse(policy!.trusted!.timestamp) }))
  const inForce = [...RULES, ...(policy?.added ?? [])]
  data.byReason = REASONS.map((reason) => {
    const rules = inForce.filter((r) => reasonOf(r.id) === reason)
    return { reason, stops: rules.filter((r) => r.riskLevel === 'critical').length, warns: rules.filter((r) => r.riskLevel === 'warn').length, stopped: stoppedBy.get(reason) ?? 0 }
  }).filter((r) => r.stops + r.warns + r.stopped > 0)
  data.hidden.kinds = SECRET_KINDS.flatMap((kind) => (kinds.has(kind) ? [{ kind, count: kinds.get(kind)! }] : []))
  return data
}

// ── the code a reader keeps ─────────────────────────────────────────────────

/** `1284-3fa9c1…`: the number of the last record and the beginning of its mark. */
export const codeOf = (last: Link): string => `${last.n}-${last.mac.slice(0, 16)}`

export function parseCode(code: string): Link | null {
  const m = /^(\d{1,15})-([0-9a-f]{16})$/i.exec(code.trim())
  return m ? { n: Number(m[1]), mac: m[2].toLowerCase() } : null
}

/** Whether a record with this code still stands in this folder, and whether the file it stands in fits. */
export function findCode(cwd: string, code: Link, home?: string): 'fits' | 'altered' | 'changed' | 'not-found' | 'cannot-tell' {
  let known = false
  const found = new Set<'fits' | 'altered' | 'changed' | 'cannot-tell'>()
  for (const dir of velarFolders(cwd).folders) {
    for (const name of ['events.jsonl', HIDDEN_LOG]) {
      const r = checkRecords(path.join(dir, name), home, code)
      if (r.state === 'checked') known = true
      if (r.noted === 'fits') found.add(r.broken === 0 && r.endMissing !== true ? 'fits' : 'changed')
      else if (r.noted !== 'not-found') found.add(r.noted)
    }
  }
  return (['fits', 'changed', 'altered', 'cannot-tell'] as const).find((f) => found.has(f)) ?? (known ? 'not-found' : 'cannot-tell')
}
