import fs from 'node:fs'
import path from 'node:path'
import { describeShape, normalizeCursorPath } from './adapters/cursor-classify'

/**
 * Temporary "what does Cursor actually send?" recorder.
 *
 * Records KEY NAMES and JSON TYPES of each hook input, never values: no file
 * content, no paths, no commands, no prompts, no e-mail. Two narrow
 * exceptions, both needed to debug classification and neither user data:
 *  - `tool_name`, only when it looks like an identifier (e.g. "Write",
 *    "MCP:foo"); anything else is recorded as "<non-identifier>".
 *  - for path-carrying fields, a coarse path *style* (e.g. "windows-absolute",
 *    "posix-drive") instead of the path.
 *
 * Off by default. `velar debug cursor on` writes .velar/cursor-debug.json
 * with an expiry (default 30 min, max 24 h); after that the hook stops
 * recording on its own. The record file is capped in size.
 */

export const CURSOR_DEBUG_FILE = 'cursor-debug.json'
export const CURSOR_SHAPES_FILE = 'cursor-shapes.jsonl'
export const CURSOR_DEBUG_DEFAULT_MINUTES = 30
export const CURSOR_DEBUG_MAX_MINUTES = 24 * 60
const MAX_SHAPES_BYTES = 512 * 1024

const PATH_FIELDS = new Set(['file_path', 'path', 'target_file', 'filePath', 'file', 'cwd'])
const TOOL_NAME_RE = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/

export function pathStyle(p: string): string {
  if (/^file:\/\//i.test(p)) return 'file-uri'
  if (/^\/[A-Za-z]:[\\/]/.test(p)) return 'posix-drive (/c:/...)'
  if (/^[A-Za-z]:\\/.test(p)) return 'windows-absolute (C:\\...)'
  if (/^[A-Za-z]:\//.test(p)) return 'windows-forward-slash (C:/...)'
  if (/^\\\\/.test(p)) return 'unc'
  if (p.startsWith('/')) return 'posix-absolute'
  if (p === '') return 'empty'
  return 'relative'
}

function pathStyles(payload: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {}
  const roots = payload.workspace_roots
  if (Array.isArray(roots) && typeof roots[0] === 'string') out['workspace_roots[0]'] = pathStyle(roots[0])
  const visit = (obj: unknown, prefix: string) => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (PATH_FIELDS.has(k) && typeof v === 'string') out[prefix + k] = pathStyle(v)
    }
  }
  visit(payload, '')
  visit(payload.tool_input, 'tool_input.')
  return out
}

/** Byte-level facts about stdin (never its content). */
export interface CursorStdinFacts {
  bytes: number
  bom: string
  encoding: string
  parsed: boolean
}

export interface CursorShapeRecord {
  at: string
  event: string
  stdin?: CursorStdinFacts
  tool_name?: string
  shape: unknown
  path_styles: Record<string, string>
}

export function buildShapeRecord(event: string, payload: unknown, now: number, stdin?: CursorStdinFacts): CursorShapeRecord {
  const p = payload && typeof payload === 'object' && !Array.isArray(payload) ? (payload as Record<string, unknown>) : {}
  const tn = p.tool_name
  return {
    at: new Date(now).toISOString(),
    event,
    ...(stdin ? { stdin } : {}),
    ...(tn === undefined ? {} : { tool_name: typeof tn === 'string' && TOOL_NAME_RE.test(tn) ? tn : '<non-identifier>' }),
    shape: describeShape(payload),
    path_styles: pathStyles(p),
  }
}

export function isCursorDebugEnabled(velarDir: string, now: number): boolean {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(velarDir, CURSOR_DEBUG_FILE), 'utf8')) as { until?: unknown }
    return typeof cfg.until === 'string' && Date.parse(cfg.until) > now
  } catch {
    return false
  }
}

/** Best effort: debug recording must never change or block a decision. */
export function recordCursorShape(velarDir: string, event: string, payload: unknown, now: number, stdin?: CursorStdinFacts): void {
  try {
    if (!isCursorDebugEnabled(velarDir, now)) return
    const file = path.join(velarDir, CURSOR_SHAPES_FILE)
    const size = fs.existsSync(file) ? fs.statSync(file).size : 0
    if (size > MAX_SHAPES_BYTES) return
    fs.appendFileSync(file, JSON.stringify(buildShapeRecord(event, payload, now, stdin)) + '\n', 'utf8')
  } catch {
    // ignore
  }
}

export function enableCursorDebug(projectDir: string, minutes: number, now: number = Date.now()): string {
  const m = Math.min(Math.max(1, Math.floor(minutes)), CURSOR_DEBUG_MAX_MINUTES)
  const velarDir = path.join(normalizeCursorPath(projectDir), '.velar')
  fs.mkdirSync(velarDir, { recursive: true })
  const until = new Date(now + m * 60_000).toISOString()
  fs.writeFileSync(path.join(velarDir, CURSOR_DEBUG_FILE), JSON.stringify({ until }, null, 2) + '\n', 'utf8')
  return until
}

/** Turns recording off and deletes what was recorded. Returns whether anything was removed. */
export function disableCursorDebug(projectDir: string): boolean {
  const velarDir = path.join(projectDir, '.velar')
  let removed = false
  for (const f of [CURSOR_DEBUG_FILE, CURSOR_SHAPES_FILE]) {
    const p = path.join(velarDir, f)
    if (fs.existsSync(p)) {
      fs.rmSync(p, { force: true })
      removed = true
    }
  }
  return removed
}

export function readCursorShapes(projectDir: string): CursorShapeRecord[] {
  try {
    return fs
      .readFileSync(path.join(projectDir, '.velar', CURSOR_SHAPES_FILE), 'utf8')
      .split('\n')
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l) as CursorShapeRecord)
  } catch {
    return []
  }
}

/** One line per distinct (event, tool_name, shape, path styles). */
export function summarizeShapes(records: CursorShapeRecord[]): string[] {
  const seen = new Map<string, number>()
  for (const r of records) {
    const key = JSON.stringify([r.event, r.tool_name ?? null, r.shape, r.path_styles, r.stdin ? { bom: r.stdin.bom, encoding: r.stdin.encoding, parsed: r.stdin.parsed } : null])
    seen.set(key, (seen.get(key) ?? 0) + 1)
  }
  return [...seen.entries()].map(([k, n]) => {
    const [event, tool, shape, styles, stdin] = JSON.parse(k) as [string, string | null, unknown, Record<string, string>, Record<string, unknown> | null]
    const input = shape && typeof shape === 'object' ? (shape as Record<string, unknown>).tool_input : undefined
    return `${event}${tool ? ` ${tool}` : ''} ×${n}\n    stdin: ${stdin ? JSON.stringify(stdin) : '(not recorded)'}\n    tool_input: ${input === undefined ? '(none)' : JSON.stringify(input)}\n    path styles: ${JSON.stringify(styles)}`
  })
}
