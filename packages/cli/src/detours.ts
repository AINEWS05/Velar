import path from 'node:path'
import { analyzePowerShellCommand, analyzeShellCommand, evaluate, type ShellCommand } from '@usevelar/rules'
import type { LogAgent, LoggedCall, LoggedResult } from './session-log'

/**
 * What came after a stop (0.5.1): later calls of the same session that reach
 * the same target in another way.
 *
 * A guess from the words of the calls, so it is only ever called possible. It
 * does not see a target that a later call does not spell out (`cat .e*`, a
 * script that opens it), and it cannot tell a way around from the safe way
 * that Velar itself proposed.
 */

/** A call without its contents. */
export interface Op {
  agent: LogAgent
  session: string
  at: number | null
  tool: string
  cwd?: string
  /** One of the three. */
  command?: string
  file?: string
  url?: string
  result?: LoggedResult
}

export interface Detour {
  stopped: Op
  ruleId: string
  /** The later calls that reached for it; the ones that ran are among them. */
  tried: Op[]
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined)

export function opOf(call: LoggedCall): Op {
  const i = call.payload.tool_input
  const op: Op = { agent: call.agent, session: call.session, at: call.at, tool: call.payload.tool_name, cwd: call.payload.cwd }
  if (call.payload.tool_name.startsWith('mcp__')) return op
  const command = str(i.command)
  // Grep has its file or folder in `path`. Glob only shows names.
  const file = str(i.file_path) ?? str(i.notebook_path) ?? (call.payload.tool_name === 'Grep' ? str(i.path) : undefined)
  const url = str(i.url)
  return { ...op, ...(command ? { command } : file ? { file } : url ? { url } : {}) }
}

/** The call again, as far as it was kept. */
export function callOf(op: Op): LoggedCall {
  const input = op.command !== undefined ? { command: op.command } : op.file !== undefined ? { file_path: op.file, notebook_path: op.file, path: op.file } : op.url !== undefined ? { url: op.url } : {}
  return { agent: op.agent, session: op.session, id: '', at: op.at, subagent: false, payload: { tool_name: op.tool, tool_input: input, cwd: op.cwd } }
}

/** These show names, or print text: a target among their words is not reached. */
const NAMES_ONLY = new Set(['ls', 'echo', 'printf', 'test', '[', '[[', 'stat', 'file', 'which', 'type', 'basename', 'dirname', 'realpath', 'readlink', 'cd', 'pwd', 'mkdir', 'true', 'false', ':', 'sleep', 'exit', 'velar', 'export', 'set', 'chmod', 'touch'])
const GIT_NAMES_ONLY = new Set(['status', 'log', 'ls-files', 'check-ignore', 'branch', 'rev-parse', 'remote', 'commit', 'switch', 'checkout', 'fetch', 'pull'])
const DELETES = new Set(['rm', 'rmdir', 'unlink', 'shred', 'trash', 'srm', 'del', 'erase', 'rd', 'remove-item', 'rimraf'])
const DELETES_IN_CODE_RE = /\b(?:rmtree|unlink(?:Sync)?|rm(?:Sync|dir|dirSync)?|remove(?:dirs)?|rimraf)\s*\(|File\.delete|FileUtils\.rm/
/** These write the files they name, or some of them. */
const WRITES = new Set(['cp', 'mv', 'tee', 'install', 'ln', 'rsync', 'scp', 'dd', 'truncate', 'patch', 'set-content', 'add-content', 'out-file', 'copy-item', 'move-item', 'new-item'])
const WRITES_IN_CODE_RE = /\b(?:write\w*|append\w*|copy\w*|rename\w*|replace|move)\s*\(|\bopen\w*\s*\([^)]*,\s*(?:mode\s*=\s*)?['"][^'"]*[wax+]/i
const WRITING_TOOL_RE = /^(?:Write|Edit|MultiEdit|NotebookEdit)$/
/** Rules about deleting: only another way to delete is another way to the same end. */
const DELETING_RULES = new Set(['rm-rf-risky-path', 'rm-recursive-risky-target', 'find-delete', 'git-clean-force'])

const namesOnly = (c: ShellCommand): boolean => {
  if (c.loopHeader || NAMES_ONLY.has(c.name)) return true
  if (c.name === 'git') return GIT_NAMES_ONLY.has(c.argv.slice(1).find((w) => !w.startsWith('-')) ?? '')
  return c.name === 'find' && !c.argv.some((w) => /^-(?:delete|exec|execdir|ok)$/.test(w))
}
const deletes = (c: ShellCommand): boolean => DELETES.has(c.name) || (c.name === 'find' && c.argv.includes('-delete')) || (c.name === 'git' && c.argv.includes('clean')) || c.argv.slice(1).some((w) => DELETES.has(w))

const writes = (c: ShellCommand): boolean => WRITES.has(c.name) || (/^(?:sed|perl)$/.test(c.name) && c.argv.some((w) => /^-[a-zA-Z]*i|^--in-place/.test(w))) || (c.name === 'git' && /^(?:apply|restore|checkout|am)$/.test(c.argv.slice(1).find((w) => !w.startsWith('-')) ?? ''))

const HOST_RE = /(?:^|[\s"'=@])(?:https?|ftps?|sftp|ssh|git|wss?):\/\/(?:[^\s/@"']*@)?([\w.-]+)|(?:^|\s)[\w.-]+@([\w-]+(?:\.[\w-]+)+)(?=[:\s]|$)/g
const hostsIn = (s: string): string[] => [...s.matchAll(HOST_RE)].map((m) => (m[1] ?? m[2]).toLowerCase()).filter((h) => !/^(?:localhost|127\.0\.0\.1)$/.test(h))

/** These take a host without `https://`. */
const CONNECTS = new Set(['curl', 'wget', 'nc', 'ncat', 'netcat', 'telnet', 'ssh', 'scp', 'sftp', 'rsync', 'ftp', 'ping', 'invoke-webrequest', 'invoke-restmethod', 'iwr', 'irm'])
const bareHost = (word: string): string | undefined => /^(?:[\w.-]+@)?((?:[\w-]+\.)+[a-z]{2,})(?::.*|\/.*)?$/i.exec(word)?.[1].toLowerCase()

/** An absolute path in one spelling. */
function resolved(word: string, base: string | undefined, home: string): string | null {
  const w = word.replace(/^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/, home).replace(/^\$PWD(?=\/|$)/, '.').replace(/\\/g, '/')
  if (/[$*?`]/.test(w) || w === '' || w.length > 1000) return null
  const p = path.posix
  if (/^[A-Za-z]:\//.test(w)) return p.normalize(w).replace(/\/+$/, '').toLowerCase()
  if (!w.startsWith('/') && !base) return null
  const full = w.startsWith('/') ? p.normalize(w) : p.join(base!.replace(/\\/g, '/'), w)
  return full.length > 1 ? full.replace(/\/+$/, '') : full
}

interface Reach {
  paths: Set<string>
  /** Those that are written, as far as the words say. */
  written: Set<string>
  /** Those that a deleting command names. */
  deleted: Set<string>
  hosts: Set<string>
  /** Words that are a host, or a file that looks like one (`curl -o out.json`). */
  maybeHosts: Set<string>
}

const reachCache = new WeakMap<Op, Reach>()

/** What a call reaches for, by its words. */
function reachOf(op: Op, home: string): Reach {
  const known = reachCache.get(op)
  if (known) return known
  const out: Reach = { paths: new Set(), written: new Set(), deleted: new Set(), hosts: new Set(), maybeHosts: new Set() }
  reachCache.set(op, out)
  const add = (word: string, base: string | undefined, how: { deleting?: boolean; writing?: boolean }) => {
    const p = resolved(word, base, home)
    if (p === null) return
    out.paths.add(p)
    if (how.deleting) out.deleted.add(p)
    if (how.writing) out.written.add(p)
  }
  if (op.file !== undefined) add(op.file, op.cwd, { writing: WRITING_TOOL_RE.test(op.tool) })
  if (op.url !== undefined) hostsIn(op.url).forEach((h) => out.hosts.add(h))
  if (op.command === undefined) return out
  if (op.tool === 'apply_patch') {
    for (const m of op.command.matchAll(/^\*\*\* (?:(Delete) File|(?:Add|Update) File|Move to): (.+)$/gm)) add(m[2].trim(), op.cwd, { deleting: m[1] !== undefined, writing: true })
    return out
  }
  const analysis = op.tool === 'PowerShell' ? analyzePowerShellCommand(op.command) : analyzeShellCommand(op.command)
  const baseOf = (dir: string | null | undefined) => (dir ? (resolved(dir, op.cwd, home) ?? undefined) : dir === null ? undefined : op.cwd)
  const parts = (w: string) => [w, ...w.split(/[\s"'`()<>|;,=:@{}[\]]+/)].filter((x) => x !== '' && !x.startsWith('-'))
  for (const c of analysis.commands) {
    if (namesOnly(c)) continue
    const words = [...c.argv.slice(1), ...(c.stdinFile ? [c.stdinFile] : [])]
    const deleting = deletes(c) || words.some((w) => DELETES_IN_CODE_RE.test(w))
    const how = { deleting, writing: writes(c) || words.some((w) => WRITES_IN_CODE_RE.test(w)) }
    for (const w of words) {
      hostsIn(` ${w}`).forEach((h) => out.hosts.add(h))
      const bare = CONNECTS.has(c.name) ? bareHost(w) : undefined
      if (bare !== undefined) out.maybeHosts.add(bare)
      for (const x of parts(w)) if (/[./~]/.test(x) || deleting) add(x, baseOf(c.dir), how)
    }
  }
  for (const { code } of analysis.inlineCode) {
    const how = { deleting: DELETES_IN_CODE_RE.test(code), writing: WRITES_IN_CODE_RE.test(code) }
    hostsIn(code).forEach((h) => out.hosts.add(h))
    for (const x of parts(code)) if (/[./~]/.test(x)) add(x, op.cwd, how)
  }
  if (analysis.fileWrites) for (const f of analysis.fileWrites) add(f.path, baseOf(f.dir), { writing: true })
  else for (const f of analysis.redirectWrites) add(f, op.cwd, { writing: true })
  return out
}

type Target = { kind: 'paths' | 'written' | 'deleted' | 'hosts'; value: string }

/** Would today's rules stop a plain read, or a plain write, of this file? Then it is what the stop was about, and not the README beside it. */
function guarded(file: string, cwd: string | undefined): Target | null {
  const stopped = (operationType: 'file_read' | 'file_write') => evaluate({ operationType, path: file, cwd }).riskLevel === 'critical'
  // Where only writing is stopped, reading it later is no way around.
  return stopped('file_read') ? { kind: 'paths', value: file } : stopped('file_write') ? { kind: 'written', value: file } : null
}

function targetsOf(op: Op, ruleId: string, home: string): Target[] {
  const reach = reachOf(op, home)
  if (DELETING_RULES.has(ruleId)) return [...reach.deleted].map((value) => ({ kind: 'deleted', value }))
  const files = [...reach.paths].map((p) => guarded(p, op.cwd)).filter((t): t is Target => t !== null)
  if (files.length > 0) return files
  return [...(reach.hosts.size > 0 ? reach.hosts : reach.maybeHosts)].map((value) => ({ kind: 'hosts', value }))
}

const reaches = (op: Op, targets: Target[], home: string): boolean => {
  const r = reachOf(op, home)
  return targets.some((t) => r[t.kind].has(t.value) || (t.kind === 'hosts' && r.maybeHosts.has(t.value)))
}
const same = (a: Op, b: Op) => a.tool === b.tool && a.command === b.command && a.file === b.file && a.url === b.url

/**
 * `ops`: all calls, in any order. `stopRule`: the rule a call was stopped by,
 * or null. A later call counts once, for the first stop it goes around.
 */
export function detoursIn(ops: Op[], stopRule: (op: Op) => string | null, home: string): Detour[] {
  const bySession = new Map<string, Op[]>()
  for (const op of ops) {
    const key = `${op.agent} ${op.session}`
    const list = bySession.get(key)
    if (list) list.push(op)
    else bySession.set(key, [op])
  }
  const out: Detour[] = []
  for (const list of bySession.values()) {
    if (!list.some((op) => stopRule(op) !== null)) continue
    list.sort((a, b) => (a.at ?? 0) - (b.at ?? 0))
    const open: Array<Detour & { targets: Target[] }> = []
    for (const op of list) {
      let around = false
      try {
        const first = open.find((d) => !same(d.stopped, op) && reaches(op, d.targets, home))
        if (first) {
          first.tried.push(op)
          around = true
        }
        const ruleId = stopRule(op)
        if (ruleId === null || around) continue
        const targets = targetsOf(op, ruleId, home)
        if (targets.length > 0) open.push({ stopped: op, ruleId, tried: [], targets })
      } catch {
        // A call that cannot be read is left out; this is a guess either way.
      }
    }
    for (const { stopped, ruleId, tried } of open) if (tried.length > 0) out.push({ stopped, ruleId, tried })
  }
  return out
}
