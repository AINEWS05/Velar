import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { NormalizedOperation, OperationType } from '@usevelar/shared'
import type { Language } from '../language'

/**
 * Cursor hook adapter — payload classification.
 *
 * Source of every field name used here: Cursor's official docs
 * (https://cursor.com/docs/agent/hooks, read 2026-11-27). Anything the docs
 * did not state is marked 未確認 in docs/adapters/cursor.md and handled
 * fail-closed below (deny), never guessed into an allow.
 *
 * Zero-knowledge contract (same as classify.ts): only classification
 * metadata is read. In particular `beforeReadFile` delivers the FILE
 * CONTENT in its `content` field — that field is never read, copied,
 * logged, or hashed here. `subagentStart`'s `task` (prompt text) and
 * `preToolUse`'s `agent_message` are likewise never touched.
 */

/** The five Cursor events Velar registers for. Anything else reaching `velar hook cursor <event>` is denied. */
export const CURSOR_GATED_EVENTS = [
  'beforeShellExecution',
  'beforeMCPExecution',
  'beforeReadFile',
  'preToolUse',
  'subagentStart',
] as const
export type CursorGatedEvent = (typeof CURSOR_GATED_EVENTS)[number]

export function isCursorGatedEvent(value: unknown): value is CursorGatedEvent {
  return typeof value === 'string' && (CURSOR_GATED_EVENTS as readonly string[]).includes(value)
}

/**
 * How Velar reached its verdict for this payload, before the rule engine
 * runs. `evaluate` = hand to @usevelar/rules like every other adapter.
 * `deny` = the payload itself was not something Velar can safely judge
 * (malformed, unknown tool, missing target) — denied without consulting the
 * rules, per the "明示しなければ拒否" default. `allow` = an explicitly
 * allowed shape that the rule engine has no rules for (subagentStart).
 */
export type CursorPreVerdict =
  | { kind: 'evaluate' }
  | { kind: 'deny'; ruleId: string; reason: Record<Language, string> }
  | { kind: 'allow'; ruleId: string }

export interface ClassifiedCursorPayload {
  event: CursorGatedEvent | null
  operation: NormalizedOperation
  /** Extra operations evaluated alongside `operation` — beforeReadFile's `attachments[].file_path`. The strictest verdict across all of them wins. */
  extraOperations: NormalizedOperation[]
  preVerdict: CursorPreVerdict
  /** Workspace root used for the project-local .velar/ log (normalized; see normalizeCursorPath). */
  projectDir?: string
  /** Every usable workspace root, normalized, in payload order (empty if none). */
  workspaceRoots: string[]
  /** `cursor_version` from the common input, if it looks like a version string. */
  cursorVersion?: string
  /** Same logical action seen by two events (e.g. preToolUse Shell + beforeShellExecution) share this key — used only to avoid double-LOGGING, never to skip enforcement. null when the payload has no conversation/generation id. */
  dedupeKey: string | null
}

/**
 * Cursor tool names Velar knows how to classify, for `preToolUse`.
 * Shell/Read/Write/Grep/Delete/Task/MCP:<tool> are listed in Cursor's hooks
 * docs (matcher section); WebFetch/WebSearch appear in the third-party hooks
 * tool-name mapping table. A tool_name outside this set is denied by default.
 */
export const KNOWN_CURSOR_TOOLS = ['Shell', 'Read', 'Write', 'Grep', 'Delete', 'Task', 'WebFetch', 'WebSearch'] as const

const MCP_PREFIX = 'MCP:'
const SELF_PROTECT_REASON: Record<Language, string> = {
  en: 'This would modify a Cursor hooks.json, which is where Velar is registered. An agent must not be able to unregister its own monitor; edit it yourself outside the agent if you really mean to.',
  ja: 'Velar が登録されている Cursor の hooks.json を変える操作です。エージェントが自分の監視を外せないように止めます。本当に変える時は、エージェントの外で、ご自身で編集してください。',
}

/** The payload lacks the field the decision needs. */
const missing = (what: string, field: string, got?: string): Record<Language, string> => ({
  en: `${what} without ${field}${got ? ` (${got})` : ''}, so Velar cannot tell what it would do.`,
  ja: `${what} に ${field} が無いため、何をする操作か確かめられません${got ? `(${got})` : ''}。`,
})
const TEXT_MAX_LEN = 8192
/** tool_input field names tried for a file target. Cursor's docs do not document per-tool tool_input shapes (未確認) — see docs/adapters/cursor.md. */
const PATH_FIELDS = ['file_path', 'path', 'target_file', 'filePath', 'file'] as const

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

function asString(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v : undefined
}

function classifyCommand(command: string): OperationType {
  const trimmed = command.trim()
  if (/^git\b/i.test(trimmed)) return 'git'
  if (/\b(vercel|netlify)\s+deploy\b|\bnpm\s+publish\b|\bdocker\s+push\b/i.test(trimmed)) return 'deploy'
  return 'bash'
}

function pickPath(toolInput: Record<string, unknown>): string | undefined {
  for (const field of PATH_FIELDS) {
    const value = asString(toolInput[field])
    if (value) return value
  }
  return undefined
}

/** Deterministic JSON with sorted keys, bounded — so preToolUse's object tool_input and beforeMCPExecution's JSON-string tool_input canonicalize identically. */
function canonicalJson(value: unknown): string | undefined {
  const sortKeys = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sortKeys)
    if (v && typeof v === 'object') {
      return Object.fromEntries(
        Object.keys(v as Record<string, unknown>)
          .sort()
          .map((k) => [k, sortKeys((v as Record<string, unknown>)[k])]),
      )
    }
    return v
  }
  try {
    const text = JSON.stringify(sortKeys(value))
    if (!text) return undefined
    return text.length > TEXT_MAX_LEN ? text.slice(0, TEXT_MAX_LEN) : text
  } catch {
    return undefined
  }
}

function parseMcpToolInput(raw: unknown): unknown {
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw)
    } catch {
      return raw
    }
  }
  return raw ?? {}
}

/** Builds an mcp_tool_call operation. The name is reshaped to Claude Code's `mcp__<server>__<tool>` form so @usevelar/rules' existing mcp-* rules apply unchanged ("同じルール"). */
function mcpOperation(server: string | undefined, tool: string, toolInput: unknown): NormalizedOperation {
  return {
    operationType: 'mcp_tool_call',
    mcpToolName: `mcp__${(server ?? 'cursor').toLowerCase()}__${tool.toLowerCase()}`,
    mcpToolInputText: canonicalJson(parseMcpToolInput(toolInput)),
  }
}

function denyOperation(originalToolName: string | undefined): NormalizedOperation {
  return { operationType: 'unclassified', originalToolName }
}

/**
 * Cursor IDE on Windows sends `workspace_roots` as `/c:/Users/me/proj`
 * (observed 2026-11-29 in Cursor's own hooks log), while tool_input paths
 * arrive as `C:\Users\me\proj\file`. Joining the former as-is produced
 * `C:\c:\…\.velar`, the log mkdir threw, and the hook crashed into a deny
 * for EVERY action. Normalize both forms (and file:// URIs) to one native
 * absolute path before using them.
 */
export function normalizeCursorPath(p: string, platform: NodeJS.Platform = process.platform): string {
  let v = p.trim()
  if (/^file:\/\//i.test(v)) {
    try {
      v = fileURLToPath(v, { windows: platform === 'win32' })
    } catch {
      // leave as-is; containment checks treat it as opaque
    }
  }
  if (platform !== 'win32') return path.posix.normalize(v)
  if (/^\/[A-Za-z]:([\\/]|$)/.test(v)) v = v.slice(1)
  v = path.win32.normalize(v)
  return /^[a-z]:/.test(v) ? v[0]!.toUpperCase() + v.slice(1) : v
}

function isAbsoluteFor(p: string, platform: NodeJS.Platform): boolean {
  return platform === 'win32' ? /^([A-Za-z]:\\|\\\\)/.test(p) : path.posix.isAbsolute(p)
}

function resolveWorkspaceRoots(payload: Record<string, unknown>, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  const raw = Array.isArray(payload.workspace_roots) ? payload.workspace_roots : []
  const fromPayload = raw.filter((r): r is string => typeof r === 'string' && r.length > 0)
  const fallback = [asString(env.CURSOR_PROJECT_DIR), asString(payload.cwd)].filter((r): r is string => !!r)
  return (fromPayload.length > 0 ? fromPayload : fallback).map((r) => normalizeCursorPath(r, platform)).filter((r) => isAbsoluteFor(r, platform))
}

/** True when target is root or inside it (case-insensitive on Windows). */
export function isInside(root: string, target: string, platform: NodeJS.Platform = process.platform): boolean {
  const lib = platform === 'win32' ? path.win32 : path.posix
  const a = platform === 'win32' ? root.toLowerCase() : root
  const b = platform === 'win32' ? target.toLowerCase() : target
  const rel = lib.relative(a, b)
  return rel === '' || (!rel.startsWith('..') && !lib.isAbsolute(rel))
}

/** Cursor's own hooks.json files (project, user, enterprise). Writing one could unregister Velar. */
const CURSOR_HOOKS_FILE_RE = /(^|[\\/])\.cursor[\\/]hooks\.json$|(^|[\\/])ProgramData[\\/]Cursor[\\/]hooks\.json$|\/Library\/Application Support\/Cursor\/hooks\.json$|^\/etc\/cursor\/hooks\.json$/i
const CURSOR_HOOKS_MENTION_RE = /\.cursor[\\/]+hooks\.json|Cursor[\\/]+hooks\.json/i

/** Key names and JSON types only, never values. Used in deny messages and debug recording. */
export function describeShape(value: unknown, depth = 0): unknown {
  if (value === null) return 'null'
  if (Array.isArray(value)) return depth >= 3 ? 'array' : value.length === 0 ? [] : [describeShape(value[0], depth + 1)]
  if (typeof value === 'object') {
    if (depth >= 3) return 'object'
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((k) => [k, describeShape((value as Record<string, unknown>)[k], depth + 1)]),
    )
  }
  return typeof value
}

function typeName(v: unknown): string {
  return Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v
}

function keysSummary(toolInput: Record<string, unknown>): string {
  const keys = Object.keys(toolInput).sort()
  if (keys.length === 0) return 'tool_input was empty'
  return 'tool_input keys: ' + keys.map((k) => k + '(' + typeName(toolInput[k]) + ')').join(', ')
}

function dedupeKeyFor(payload: Record<string, unknown>, operation: NormalizedOperation): string | null {
  const conversationId = asString(payload.conversation_id)
  const generationId = asString(payload.generation_id)
  if (!conversationId || !generationId) return null
  // For MCP the server name is only known on beforeMCPExecution, so the key
  // uses the tool part alone — preToolUse's `MCP:<tool>` and
  // beforeMCPExecution's `tool_name` then collide as intended.
  const mcpTool = operation.mcpToolName?.split('__').slice(2).join('__')
  const target = operation.command ?? operation.path ?? (mcpTool ? `${mcpTool}|${operation.mcpToolInputText ?? ''}` : '')
  return createHash('sha256')
    .update(`${conversationId}|${generationId}|${operation.operationType}|${target}`)
    .digest('hex')
    .slice(0, 32)
}

export function classifyCursorPayload(
  eventArg: string | undefined,
  raw: unknown,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): ClassifiedCursorPayload {
  const payload = asRecord(raw)
  const event = isCursorGatedEvent(eventArg) ? eventArg : null
  const workspaceRoots = resolveWorkspaceRoots(payload, env, platform)
  const projectDir = workspaceRoots[0]
  /** Absolute, normalized form of a payload path (relative → against the first workspace root). */
  const absolutize = (p: string): string => {
    const n = normalizeCursorPath(p, platform)
    if (isAbsoluteFor(n, platform) || !projectDir) return n
    return (platform === 'win32' ? path.win32 : path.posix).join(projectDir, n)
  }
  const rawVersion = asString(payload.cursor_version)
  const cursorVersion = rawVersion && /^[0-9A-Za-z.+-]{1,64}$/.test(rawVersion) ? rawVersion : undefined
  const base = { event, projectDir, workspaceRoots, cursorVersion, extraOperations: [] as NormalizedOperation[] }
  // Which shell Cursor runs a command in on Windows is not documented (PowerShell by default, Git Bash / WSL
  // possible): judge both there ('auto'). The working folder lets wildcards be expanded (in memory only, never logged).
  const shellOf = (): NormalizedOperation['shellDialect'] => (platform === 'win32' ? 'auto' : 'bash')
  const shellCwd = asString(payload.cwd) ?? projectDir

  const deny = (ruleId: string, reason: Record<Language, string>, toolName?: string): ClassifiedCursorPayload => ({
    ...base,
    operation: denyOperation(toolName),
    preVerdict: { kind: 'deny', ruleId, reason },
    dedupeKey: null,
  })

  if (!event) return deny('cursor-unknown-event', { en: `Velar is not registered for Cursor event "${eventArg ?? ''}".`, ja: `Velar は Cursor のイベント「${eventArg ?? ''}」に登録されていません。` })
  if (Object.keys(payload).length === 0) return deny('cursor-malformed-payload', { en: 'The hook input is empty or not JSON.', ja: 'フックへの入力が空か、JSON ではありません。' })

  const done = (operation: NormalizedOperation, extraOperations: NormalizedOperation[] = []): ClassifiedCursorPayload => ({
    ...base,
    operation,
    extraOperations,
    preVerdict: { kind: 'evaluate' },
    dedupeKey: dedupeKeyFor(payload, operation),
  })

  switch (event) {
    case 'beforeShellExecution': {
      const command = asString(payload.command)
      if (!command) return deny('cursor-missing-target', missing('beforeShellExecution', 'command'), 'Shell')
      if (CURSOR_HOOKS_MENTION_RE.test(command)) return deny('cursor-hooks-self-protection', SELF_PROTECT_REASON, 'Shell')
      return done({ operationType: classifyCommand(command), command, shellDialect: shellOf(), cwd: shellCwd })
    }
    case 'beforeMCPExecution': {
      const tool = asString(payload.tool_name)
      if (!tool) return deny('cursor-missing-target', missing('beforeMCPExecution', 'tool_name'), 'MCP')
      return done(mcpOperation(asString(payload.mcp_server_name), tool, payload.tool_input))
    }
    case 'beforeReadFile': {
      // NOTE: payload.content (the file's content) is deliberately never read.
      const filePath = asString(payload.file_path)
      if (!filePath) return deny('cursor-missing-target', missing('beforeReadFile', 'file_path'), 'Read')
      const attachments = Array.isArray(payload.attachments) ? payload.attachments : []
      const extra = attachments
        .map((a) => asString(asRecord(a).file_path))
        .filter((p): p is string => !!p)
        .map((p): NormalizedOperation => ({ operationType: 'file_read', path: p }))
      return done({ operationType: 'file_read', path: absolutize(filePath) }, extra.map((o) => ({ ...o, path: o.path ? absolutize(o.path) : o.path })))
    }
    case 'subagentStart': {
      // NOTE: payload.task (the subagent's prompt) is deliberately never read.
      const subagentType = asString(payload.subagent_type)
      if (!subagentType) return deny('cursor-malformed-payload', missing('subagentStart', 'subagent_type'), 'subagentStart')
      return {
        ...base,
        operation: { operationType: 'unclassified', originalToolName: 'subagentStart', isSubagent: true, agentType: subagentType },
        preVerdict: { kind: 'allow', ruleId: 'cursor-subagent-start' },
        dedupeKey: null,
      }
    }
    case 'preToolUse': {
      const toolName = asString(payload.tool_name)
      const toolInput = asRecord(payload.tool_input)
      if (!toolName) return deny('cursor-malformed-payload', missing('preToolUse', 'tool_name'))
      if (toolName.startsWith(MCP_PREFIX)) {
        const tool = toolName.slice(MCP_PREFIX.length)
        if (!tool) return deny('cursor-missing-target', missing('preToolUse', 'MCP tool name'), 'MCP')
        return done(mcpOperation(undefined, tool, payload.tool_input))
      }
      switch (toolName) {
        case 'Shell': {
          const command = asString(toolInput.command)
          if (!command) return deny('cursor-missing-target', missing('Shell', 'tool_input.command', keysSummary(toolInput)), 'Shell')
          if (CURSOR_HOOKS_MENTION_RE.test(command)) return deny('cursor-hooks-self-protection', SELF_PROTECT_REASON, 'Shell')
          return done({ operationType: classifyCommand(command), command, shellDialect: shellOf(), cwd: shellCwd })
        }
        case 'Read':
        case 'Write':
        case 'Delete': {
          const filePath = pickPath(toolInput)
          if (!filePath) {
            return deny(
              'cursor-missing-target',
              {
                en: `${toolName} tool call without a recognisable file path. Velar looks for one of ${PATH_FIELDS.join(', ')}, but ${keysSummary(toolInput)}. Denied until Velar supports this input shape.`,
                ja: `${toolName} の呼び出しに、読み取れるファイルのパスがありません(探す項目: ${PATH_FIELDS.join(', ')}。${keysSummary(toolInput)})。Velar がこの形に対応するまで止めます。`,
              },
              toolName,
            )
          }
          const target = absolutize(filePath)
          if (toolName !== 'Read') {
            if (CURSOR_HOOKS_FILE_RE.test(target)) return deny('cursor-hooks-self-protection', SELF_PROTECT_REASON, toolName)
            if (workspaceRoots.length === 0) {
              return deny('cursor-missing-workspace', {
                en: `${toolName}: Cursor sent no usable workspace_roots, so Velar cannot tell whether the target is inside the workspace.`,
                ja: `${toolName}: Cursor から使える workspace_roots が届かないため、対象がワークスペースの中かどうかを確かめられません。`,
              }, toolName)
            }
            if (!isAbsoluteFor(target, platform) || !workspaceRoots.some((r) => isInside(r, target, platform))) {
              return deny('cursor-write-outside-workspace', {
                en: `The target of this ${toolName} is outside the open workspace folder(s). Velar only allows file writes inside the workspace.`,
                ja: `${toolName} の対象が、開いているワークスペースの外にあります。ファイルの書き込みは、ワークスペースの中だけにしてください。`,
              }, toolName)
            }
          }
          return done({ operationType: toolName === 'Read' ? 'file_read' : 'file_write', path: target })
        }
        case 'Grep':
          // Path is optional for a search (defaults to the workspace).
          {
            const p = pickPath(toolInput)
            return done({ operationType: 'file_read', path: p ? absolutize(p) : undefined, contentSearch: { in: absolutize(p ?? '.'), files: asString(toolInput.glob) } })
          }
        case 'WebFetch':
          return done({ operationType: 'unclassified', originalToolName: 'WebFetch', webTargetText: asString(toolInput.url) })
        case 'WebSearch':
          return done({ operationType: 'unclassified', originalToolName: 'WebSearch', webTargetText: asString(toolInput.query) })
        case 'Task':
          // Spawning is gated separately by subagentStart; the subagent's own tool calls are hooked individually.
          return done({ operationType: 'unclassified', originalToolName: 'Task' })
        default:
          return deny('cursor-unknown-tool', {
            en: `Velar does not know the Cursor tool "${toolName}". Denied until Velar can judge it.`,
            ja: `Velar が知らない Cursor のツール「${toolName}」です。判定できるようになるまで止めます。`,
          }, undefined)
      }
    }
  }
}
