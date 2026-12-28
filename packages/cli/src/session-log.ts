import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { fileURLToPath } from 'node:url'

/**
 * The conversation logs that Claude Code and Codex keep on this machine, read
 * as the tool calls they hold (`velar replay`, `velar coverage`, 2026-12-25).
 *
 * Both write one JSON object per line. The format is theirs, not documented,
 * and changes with their versions: whatever does not have the expected shape
 * is counted and passed over, never an error. Measured with Claude Code
 * 2.1.353 / 2.1.358 and Codex 0.179.0.
 *
 * Only reads. A log can be very large (one here has 58 MB), so a file is read
 * in pieces and only one line is held at a time.
 */

export type LogAgent = 'claude-code' | 'codex'

/** Codex counts calls up from one in some versions, so a short id only means something within its session. */
export const callKey = (agent: LogAgent, session: string, id: string): string => (id.length >= 20 ? `${agent} ${id}` : `${agent} ${session} ${id}`)

/**
 * What the log says about a call afterwards. `denied` = a hook stopped it;
 * `refused` = a person or the agent's own permissions did; `invalid` = the
 * agent itself turned it down before any hook (a field is missing, the file
 * has not been read yet, a call beside it failed).
 */
export type LoggedResult = 'ran' | 'denied' | 'refused' | 'invalid'

export interface LoggedCall {
  agent: LogAgent
  session: string
  /** The agent's own id of the call; the hook gets the same one as `tool_use_id`. */
  id: string
  /** Milliseconds; null = the log gives no time. */
  at: number | null
  /** The call as the hook would get it. */
  payload: { tool_name: string; tool_input: Record<string, unknown>; cwd?: string; agent_id?: string }
  subagent: boolean
  /** Of the agent, as its log says. */
  version?: string
}

export interface LogReport {
  agent: LogAgent
  /** The folder with the logs; null = there is none. */
  found: boolean
  files: number
  /** Files and lines that could not be read or understood. */
  unreadableFiles: number
  unreadableLines: number
  /** Tool calls that the log holds in a form Velar cannot read (Codex: a script that calls tools, without a record of each). */
  unreadableCalls: number
  /** Calls of tools that Codex runs without asking a hook, as far as is known: its plan, its web search, input for a running command. */
  otherCalls: number
}

export interface ReadOptions {
  /** Only calls at or after this time (ms). */
  since?: number
  home?: string
  env?: NodeJS.ProcessEnv
  /** Longer lines are passed over. */
  maxLineBytes?: number
  /** Only these files of this agent, each from the byte given on. */
  only?: { agent: LogAgent; files: Array<{ file: string; from?: number }> }
  /** How far a file of `only` was read: the end of its last whole line. */
  onRead?: (file: string, end: number) => void
  onCall: (call: LoggedCall) => void
  /** What became of a call; comes after onCall. */
  onResult?: (agent: LogAgent, id: string, result: LoggedResult, session: string) => void
}

const CHUNK = 1024 * 1024
/** A tool call with a file of this size in it is not a call anybody typed. */
export const MAX_LINE_BYTES = 64 * 1024 * 1024
/** Folders below folders: the agents use three or four. */
const MAX_DEPTH = 8

type Row = Record<string, unknown>
const record = (v: unknown): Row => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Row) : {})
const text = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const time = (v: unknown): number | null => {
  const t = typeof v === 'string' ? Date.parse(v) : NaN
  return Number.isNaN(t) ? null : t
}

/** Every `.jsonl` below a folder. Links are not followed. */
function logFiles(dir: string, report: LogReport, depth = 0): string[] {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    if (depth > 0) report.unreadableFiles++
    return []
  }
  if (depth === 0) report.found = true
  return entries
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap((e) => (e.isDirectory() ? (depth < MAX_DEPTH ? logFiles(path.join(dir, e.name), report, depth + 1) : []) : e.isFile() && e.name.endsWith('.jsonl') ? [path.join(dir, e.name)] : []))
}

/** Calls `onLine` for every line; false = the file could not be read to its end. `from`: where a line begins. */
function eachLine(file: string, maxBytes: number, onLine: (line: string) => void, onTooLong: () => void, from = 0, onEnd?: (end: number) => void): boolean {
  let fd: number | undefined
  try {
    fd = fs.openSync(file, 'r')
    const chunk = Buffer.allocUnsafe(CHUNK)
    const decoder = new StringDecoder('utf8')
    let held: string[] = []
    let heldBytes = 0
    let skipping = false
    let at = from
    let wholeLines = from
    const end = () => {
      if (skipping) onTooLong()
      else if (heldBytes > 0) onLine(held.join(''))
      held = []
      heldBytes = 0
      skipping = false
    }
    const hold = (part: string) => {
      if (skipping) return
      heldBytes += part.length
      if (heldBytes > maxBytes) {
        skipping = true
        held = []
      } else held.push(part)
    }
    for (;;) {
      const n = fs.readSync(fd, chunk, 0, CHUNK, at)
      if (n === 0) break
      const last = chunk.subarray(0, n).lastIndexOf(10)
      if (last >= 0) wholeLines = at + last + 1
      at += n
      const parts = decoder.write(chunk.subarray(0, n)).split('\n')
      parts.forEach((p, k) => {
        if (k > 0) end()
        hold(p)
      })
    }
    // Whoever reads on from here later gets a line that is still being written then.
    if (onEnd) onEnd(wholeLines)
    else end()
    return true
  } catch {
    return false
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}

// ── Claude Code ─────────────────────────────────────────────────────────────

const words = (content: unknown): string => (typeof content === 'string' ? content : list(content).map((c) => text(record(c).text) ?? '').join('\n'))

/** Claude Code puts these in front of what a hook said, or of a person's no. */
const HOOK_DENIED_RE = /^(?:✖ Velar |PreToolUse:\S+ (?:hook error|\[)|PreToolUse hook|Hook PreToolUse:\S+ denied|Operation stopped by hook)/
/** Claude Code checks a call before it asks the hooks, and answers in this form. */
const INVALID_RE = /^<tool_use_error>/
const REFUSED_RE = /^(?:The user doesn't want to (?:proceed|take this action)|Permission (?:to use|for this action) .{0,200}(?:denied|has been denied)|Claude requested permissions)/

function readClaudeRow(row: Row, o: Reading): void {
  const content = list(record(row.message).content)
  if (row.type === 'assistant') {
    for (const c of content.map(record)) {
      const id = text(c.id)
      const tool = text(c.name)
      if (c.type !== 'tool_use' || !id || !tool) continue
      const agentId = text(row.agentId)
      const subagent = row.isSidechain === true || agentId !== undefined
      o.call({ agent: 'claude-code', session: text(row.sessionId) ?? '', id, at: time(row.timestamp), subagent, version: text(row.version), payload: { tool_name: tool, tool_input: record(c.input), cwd: text(row.cwd), ...(subagent ? { agent_id: agentId ?? 'subagent' } : {}) } })
    }
  } else if (row.type === 'user') {
    for (const c of content.map(record)) {
      const id = text(c.tool_use_id)
      if (c.type !== 'tool_result' || !id) continue
      const said = c.is_error === true ? words(c.content).trimStart() : ''
      o.result('claude-code', id, HOOK_DENIED_RE.test(said) ? 'denied' : INVALID_RE.test(said) ? 'invalid' : REFUSED_RE.test(said) ? 'refused' : 'ran', text(row.sessionId) ?? '')
    }
  }
}

// ── Codex ───────────────────────────────────────────────────────────────────

interface CodexFile {
  session: string
  cwd?: string
  version?: string
  subagent: boolean
  /** The log has a record of each command that was started. */
  started: boolean
  /** How many of them so far. */
  starts: number
  /**
   * Scripts that call tools (`tools.exec_command(…)`) and are not finished
   * yet: they cannot be read without running them, but what they start is
   * recorded between the script and its output. `starts`: before it.
   */
  scripts: Map<string, { starts: number; at: number | null; calls: number }>
}

/** `["bash", "-lc", "git status"]` → `git status`; any other list of words, quoted. */
function commandOf(v: unknown): string | undefined {
  if (typeof v === 'string') return v
  const argv = list(v).filter((w): w is string => typeof w === 'string')
  if (argv.length === 0) return undefined
  if (argv.length >= 3 && /(?:^|[\\/])(?:ba|z|da|k)?sh(?:\.exe)?$/i.test(argv[0]) && /^-[a-z]*c$/.test(argv[1])) return argv[2]
  if (argv.length >= 3 && /(?:^|[\\/])(?:pwsh|powershell)(?:\.exe)?$/i.test(argv[0]) && /^-c(?:ommand)?$/i.test(argv[argv.length - 2])) return argv[argv.length - 1]
  return argv.map((w) => (/^[\w@%+=:,./-]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`)).join(' ')
}

/** The folder of a command: a path, perhaps from the folder of the session on, or since some version a `file://` address. */
function folder(v: unknown, session: string | undefined): string | undefined {
  const s = text(v)
  if (!s) return session
  try {
    if (s.startsWith('file://')) return fileURLToPath(s)
  } catch {
    return session
  }
  return session === undefined || path.isAbsolute(s) || /^[A-Za-z]:[\\/]/.test(s) ? s : path.join(session, s)
}

/** Names of the shell tool in different versions. */
const CODEX_SHELL_RE = /^(?:shell|exec_command|shell_command|local_shell|container\.exec)$/

const CODEX_DENIED_RE = /\bblocked by PreToolUse hook\b/
const CODEX_REFUSED_RE = /^(?:exec command rejected|rejected|patch rejected)\b.{0,80}\b(?:by|user|approval)\b/i

/**
 * A call is there as the model wrote it (`response_item`), and, when it was
 * started, as what ran (`event_msg` / `item_completed`), under the same id.
 * What a hook stopped has only the first. The hook gets that id as
 * `tool_use_id` (measured with 0.179.0, 2026-12-25). A script that calls
 * tools has ids of its own for each of them, in the second form only.
 */
function readCodexRow(row: Row, file: CodexFile, o: Reading): void {
  const p = record(row.payload)
  if (row.type === 'session_meta') {
    file.session = text(p.id) ?? file.session
    file.cwd = text(p.cwd) ?? file.cwd
    file.version = text(p.cli_version) ?? file.version
    file.subagent = p.thread_source === 'subagent' || record(p.source).subagent !== undefined
    return
  }
  if (row.type === 'turn_context') {
    file.cwd = text(p.cwd) ?? file.cwd
    return
  }
  const make = (id: string, tool: string, input: Record<string, unknown>, cwd = file.cwd): LoggedCall => ({
    agent: 'codex',
    session: file.session,
    id,
    at: time(row.timestamp),
    subagent: file.subagent,
    version: file.version,
    payload: { tool_name: tool, tool_input: input, cwd },
  })
  if (row.type === 'event_msg' && p.type === 'item_completed') {
    const item = record(p.item)
    const id = text(item.id)
    if (!id) return
    let call: LoggedCall | undefined
    if (item.type === 'CommandExecution') {
      // What the person typed, and input for a command that already runs: no hook is asked.
      if (/user_?shell|interaction/i.test(text(item.source) ?? '')) return
      const command = commandOf(item.command)
      if (command !== undefined) call = make(id, 'Bash', { command }, folder(item.cwd, file.cwd))
    } else if (item.type === 'FileChange') {
      // As apply_patch names them, a new name included; what was written is not needed.
      const names = Object.entries(record(item.changes)).flatMap(([name, change]) => [`*** Update File: ${name}`, ...(text(record(change).move_path) ? [`*** Move to: ${text(record(change).move_path)}`] : [])])
      if (names.length > 0) call = make(id, 'apply_patch', { command: names.join('\n') })
    } else if (item.type === 'McpToolCall') call = make(id, `mcp__${text(item.server) ?? ''}__${text(item.tool) ?? ''}`, record(item.arguments))
    else return
    file.started = true
    file.starts++
    if (!call) return o.unreadable(id, time(row.timestamp))
    o.call(call)
    o.result('codex', id, item.status === 'declined' ? 'refused' : 'ran', file.session)
    return
  }
  if (row.type !== 'response_item') return
  const id = text(p.call_id) ?? text(p.id)
  if (p.type === 'web_search_call') return o.other(id ?? `web ${text(row.timestamp)}`, time(row.timestamp))
  if (!id) return
  if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
    const said = words(p.output).trimStart()
    const script = file.scripts.get(id)
    // Less was started than the script asks for: the others were stopped, or never reached.
    if (script && (file.starts - script.starts < script.calls || CODEX_DENIED_RE.test(said))) o.unreadable(id, time(row.timestamp))
    file.scripts.delete(id)
    // Without a start or a no, what became of it is not known.
    if (CODEX_DENIED_RE.test(said.slice(0, 400))) o.result('codex', id, 'denied', file.session)
    else if (CODEX_REFUSED_RE.test(said)) o.result('codex', id, 'refused', file.session)
    else if (!file.started) o.result('codex', id, 'ran', file.session)
  } else if (p.type === 'custom_tool_call') {
    if (p.name === 'apply_patch') o.call(make(id, 'apply_patch', { command: text(p.input) ?? '' }))
    else {
      const calls = (text(p.input) ?? '').match(/\btools\s*(?:\.\s*(?:exec_command|shell\w*|apply_patch|mcp__\w+)\b|\[)/g)?.length ?? 0
      if (calls > 0) file.scripts.set(id, { starts: file.starts, at: time(row.timestamp), calls })
    }
  } else if (p.type === 'local_shell_call') {
    const command = commandOf(record(p.action).command)
    if (command === undefined) o.unreadable(id, time(row.timestamp))
    else o.call(make(id, 'Bash', { command }, folder(record(p.action).working_directory, file.cwd)))
  } else if (p.type === 'function_call') {
    const space = text(p.namespace)
    const name = (space?.startsWith('mcp__') ? space.replace(/_+$/, '') + '__' : '') + (text(p.name) ?? '')
    let input: Row = {}
    try {
      input = record(JSON.parse(text(p.arguments) ?? '{}'))
    } catch {
      return o.unreadable(id, time(row.timestamp))
    }
    if (CODEX_SHELL_RE.test(name)) {
      const command = commandOf(input.cmd ?? input.command)
      if (command === undefined) o.unreadable(id, time(row.timestamp))
      else o.call(make(id, 'Bash', { command }, folder(input.workdir, file.cwd)))
    }
    else if (name.startsWith('mcp__')) o.call(make(id, name, input))
    else if (name === 'apply_patch') o.call(make(id, name, { command: text(input.input) ?? text(input.patch) ?? '' }))
    // Tools of a server, as versions before the `mcp__` names wrote them.
    else if (/__/.test(name)) o.unreadable(id, time(row.timestamp))
    else o.other(id, time(row.timestamp))
  }
}

// ── both ────────────────────────────────────────────────────────────────────

interface Reading {
  report: LogReport
  call: (c: LoggedCall) => void
  result: (agent: LogAgent, id: string, result: LoggedResult, session: string) => void
  /** A call that is there, but not in a form that can be judged. */
  unreadable: (id: string, at: number | null) => void
  /** A call of a kind that no hook of Velar is for, by its name. */
  other: (id: string, at: number | null) => void
}

export function logFolder(agent: LogAgent, home: string = os.homedir(), env: NodeJS.ProcessEnv = process.env): string {
  return agent === 'claude-code' ? path.join(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'projects') : path.join(env.CODEX_HOME || path.join(home, '.codex'), 'sessions')
}

/** Reads the logs of both agents. Never throws for what is in them. */
export function readSessionLogs(options: ReadOptions): LogReport[] {
  const { since, onCall, onResult, only, onRead, maxLineBytes = MAX_LINE_BYTES } = options
  return (['claude-code', 'codex'] as const).filter((agent) => !only || agent === only.agent).map((agent) => {
    const report: LogReport = { agent, found: false, files: 0, unreadableFiles: 0, unreadableLines: 0, unreadableCalls: 0, otherCalls: 0 }
    // A session that is resumed or forked copies the calls before it into a new file.
    const seen = new Set<string>()
    const isNew = (key: string, at: number | null) => !seen.has(key) && !(since !== undefined && at !== null && at < since)
    /** The session of the file being read, for calls that are not understood. */
    let session = () => ''
    // Not judged so far; the record of the start, further down, may still say what it was.
    const unread = new Set<string>()
    const others = new Set<string>()
    const reading: Reading = {
      report,
      call: (c) => {
        const key = callKey(agent, c.session, c.id)
        if (!isNew(key, c.at)) return
        seen.add(key)
        unread.delete(key)
        others.delete(key)
        try {
          onCall(c)
        } catch {
          // One call that cannot be judged must not hide the ones after it.
          report.unreadableCalls++
        }
      },
      unreadable: (id, at) => {
        const key = callKey(agent, session(), id)
        if (isNew(key, at)) unread.add(key)
      },
      other: (id, at) => {
        const key = callKey(agent, session(), id)
        if (isNew(key, at)) others.add(key)
      },
      result: (a, id, result, of) => {
        // What was read before this place may hold the call.
        if (only || seen.has(callKey(a, of, id))) onResult?.(a, id, result, of)
      },
    }
    const files = only ? only.files : logFiles(logFolder(agent, options.home, options.env), report).map((file) => ({ file, from: undefined }))
    for (const { file, from } of files) {
      try {
        // Not written to since then: nothing in it can be newer.
        if (since !== undefined && fs.statSync(file).mtimeMs < since) continue
      } catch {
        report.unreadableFiles++
        continue
      }
      report.files++
      const codex: CodexFile = { session: path.basename(file, '.jsonl'), subagent: false, started: false, starts: 0, scripts: new Map() }
      session = () => codex.session
      const onLine = (line: string) => {
        // Most lines hold no call; reading them as JSON would take most of the time.
        if (agent === 'claude-code' ? !line.includes('"tool_use') && !line.includes('"tool_result"') : !/"(?:session_meta|turn_context|item_completed|custom_tool_call|function_call|local_shell_call|custom_tool_call_output|function_call_output|web_search_call)"/.test(line)) {
          if (line.trim() !== '' && !/^\s*\{[\s\S]*\}\s*$/.test(line)) report.unreadableLines++
          return
        }
        let row: Row
        try {
          row = record(JSON.parse(line))
        } catch {
          report.unreadableLines++
          return
        }
        if (agent === 'claude-code') readClaudeRow(row, reading)
        else readCodexRow(row, codex, reading)
      }
      if (!eachLine(file, maxLineBytes, onLine, () => report.unreadableLines++, from, onRead && ((end) => onRead(file, end)))) report.unreadableFiles++
      for (const [id, script] of codex.scripts) if (codex.starts - script.starts < script.calls) reading.unreadable(id, script.at)
      report.unreadableCalls += unread.size
      report.otherCalls += others.size
      for (const left of [unread, others]) {
        left.forEach((key) => seen.add(key))
        left.clear()
      }
    }
    return report
  })
}
