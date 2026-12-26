import path from 'node:path'
import { extractApplyPatchPaths } from './adapters/codex-classify'
import { classifyPayload, MCP_TOOL_NAME_RE } from './classify'
import { checkToolPayload, type HookInputProblem } from './hook-input'
import type { NormalizedOperation } from '@usevelar/shared'

/**
 * What an agent wants to do, whichever agent it is (0.5.2).
 *
 * Copilot CLI and Grok Build run the hooks they find in Claude Code's
 * settings files, and send other names for the same things: `toolName`,
 * `toolArgs` as JSON text, `path` or `target_file` for the file, `view` or
 * `read_file` for Read, a patch as plain text. Here every such input is
 * turned into the shape of Claude Code and judged like it. What is measured
 * and what comes from the documentation is in docs/adapters/.
 *
 * Two things hold for every shape:
 *   - An input is judged by everything it names. A tool uses one field for
 *     its file and ignores the others, and which one is not told; so each
 *     one is judged, and the strictest verdict counts.
 *   - A known tool without the field its verdict needs is not judged but
 *     stopped (`hook-input-unreadable`), as before.
 */

type Json = Record<string, unknown>

/** The tool of Claude Code, and the names other agents have for it. Compared in lower case. */
const NAMES: Array<[string, string[]]> = [
  ['Read', ['read', 'view', 'read_file', 'hashline_read', 'notebookread']],
  ['Write', ['write', 'create']],
  ['Edit', ['edit', 'multiedit', 'notebookedit', 'edit_notebook', 'editnotebook', 'apply_patch', 'search_replace', 'str_replace', 'strreplace', 'str_replace_editor', 'hashline_edit', 'delete', 'delete_file']],
  ['Grep', ['grep', 'rg', 'hashline_grep']],
  ['Glob', ['glob', 'ls', 'list_dir']],
  ['Bash', ['bash', 'shell', 'run_terminal_command', 'run_terminal_cmd', 'monitor', 'write_bash']],
  ['PowerShell', ['powershell', 'write_powershell']],
  ['WebFetch', ['webfetch', 'web_fetch']],
  ['WebSearch', ['websearch', 'web_search']],
]
const SAME_TOOL = new Map(NAMES.flatMap(([tool, names]) => names.map((n) => [n, tool])))

/** Fields that name what a file tool works on. */
const PATH_FIELDS = ['file_path', 'path', 'paths', 'filePath', 'notebook_path', 'target_file', 'target_notebook', 'target_directory']
const PATCH_FIELDS = ['patch', 'input', 'command']
const FILE_TOOLS = new Set(['Read', 'Write', 'Edit'])
const SEARCH_TOOLS = new Set(['Grep', 'Glob'])
const SHELL_TOOLS = new Set(['Bash', 'PowerShell'])
/** Also with something before it: `<<'EOF'`, a fence. */
const PATCH_RE = /^[ \t]*\*\*\* (?:Begin Patch|(?:Add|Update|Delete) File:|Move to:)/m
/** More than any work names at once. To judge very many takes time, and an agent runs what its hook does not answer in time. */
const MAX_FILES = 10_000

/** Keys that Copilot types into a running shell, as names or as the characters themselves. `{enter}` only ends a line, and `${HOME}` is a variable. */
const KEY_RE = /(?<!\$(?=\{HOME\}))\{(?:up|down|left|right|backspace|delete|del|insert|tab|esc|escape|home|end|page[-_]?up|page[-_]?down|space|f\d{1,2}|(?:ctrl|control|alt|shift|meta|cmd)[-+][^{}\s]{1,12})\}|[\x00-\x09\x0b\x0c\x0e-\x1f\x7f]/gi
/**
 * What is typed, as a command. '' = nothing but keys. null = what the shell
 * gets is not what stands here: keys within a text (a completed name, a letter
 * taken back), or a line that is not ended and goes on with the next input.
 */
function typedCommand(input: string): string | null {
  const text = input.replace(/\{enter\}|\r\n?/gi, '\n')
  const plain = text.replace(KEY_RE, '')
  if (plain.trim() === '') return ''
  // `y`, `no`: an answer to a question.
  return plain === text && (/\n\s*$/.test(text) || /^\w{1,3}$/.test(text)) ? text.trimEnd() : null
}

const isRecord = (v: unknown): v is Json => v !== null && typeof v === 'object' && !Array.isArray(v)
const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''
/** The first of the names that the input holds. */
const oneOf = (o: Json, ...names: string[]): unknown => names.map((n) => o[n]).find((v) => v !== undefined && v !== null)

/** Arguments that come as text are JSON, or a patch, or not readable. */
function argumentsOf(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

/** Every file the input names. null = a field is there and does not name one. */
function pathsOf(input: Json): string[] | null {
  const out = new Set<string>()
  for (const f of PATH_FIELDS) {
    const v = input[f]
    if (v === undefined || v === null) continue
    const all = Array.isArray(v) ? v : [v]
    if (!all.every(isText)) return null
    for (const p of all) out.add(p)
  }
  return [...out]
}

/** Claude Code gives whole paths. `~` is left for the rules, which know it. */
const fromFolder = (p: string, cwd: unknown): string =>
  isText(cwd) && path.isAbsolute(cwd) && !/^(?:~|[\\/]|[A-Za-z]:[\\/])/.test(p) ? path.resolve(cwd, p) : p

export interface ToolCalls {
  /** In the shape of Claude Code. At least one unless `problem` is set. */
  calls: Json[]
  problem: HookInputProblem | null
}

/** `github-get_issue`, `github__get_issue`: the words Claude Code writes as `mcp__github__get_issue`. No tool of the agents themselves has such a name. */
function mcpName(name: string): string | null {
  if (MCP_TOOL_NAME_RE.test(name.toLowerCase())) return name
  const m = /^(.+?)__(.+)$/.exec(name) ?? /^(.+)-(.+)$/.exec(name)
  return m ? `mcp__${m[1]}__${m[2]}` : null
}

function mcpCalls(base: Json, name: string, inputs: Json[]): ToolCalls {
  const calls = inputs.map((input): Json => ({ ...base, tool_name: name, tool_input: input }))
  // A server that runs commands: judged as the command as well.
  if (!MCP_TOOL_NAME_RE.test(String(base.tool_name).toLowerCase())) calls.push(...inputs.filter((i) => isText(i.command)).map((input): Json => ({ ...base, tool_name: 'Bash', tool_input: input })))
  return { calls, problem: null }
}

/** One input as the calls to judge. The strictest verdict is the verdict of the input. */
export function readToolCalls(payload: Json): ToolCalls {
  const read = readCalls(payload)
  return read.calls.length > MAX_FILES ? { calls: [], problem: 'too-many-files' } : read
}

function readCalls(payload: Json): ToolCalls {
  const stop = (problem: HookInputProblem): ToolCalls => ({ calls: [], problem })
  const name = [payload.tool_name, payload.toolName].find(isText)
  if (name === undefined) return stop('tool-name-missing')
  const raw = argumentsOf(oneOf(payload, 'tool_input', 'toolInput', 'toolArgs'))
  const base: Json = {
    ...payload,
    tool_name: name,
    session_id: oneOf(payload, 'session_id', 'sessionId'),
    tool_use_id: oneOf(payload, 'tool_use_id', 'toolUseId', 'toolCallId'),
    cwd: oneOf(payload, 'cwd', 'workspaceRoot'),
  }
  const one = (tool: string, input: unknown): Json => ({ ...base, tool_name: tool, tool_input: input })
  const lower = name.toLowerCase()
  const same = SAME_TOOL.get(lower)
  // Claude Code's Monitor can also follow an address, without a command.
  const known = lower === 'monitor' && isRecord(raw) && raw.command === undefined ? undefined : same
  // Grok Build says when it has cut a long text. The name of a file is still whole; of a command or a patch the end may be missing.
  if (payload.toolInputTruncated === true && !((known !== undefined && FILE_TOOLS.has(known) && isRecord(raw)) || (known !== undefined && SEARCH_TOOLS.has(known)))) return stop('required-field-missing')

  // Grok Build: `{ tool_name, tool_input }` inside the arguments is the call of an MCP tool. A model can add
  // such fields to any tool, so this is only for a name that is no other tool, and what stands beside them is judged too.
  const inner = isRecord(raw) && isText(raw.tool_name) && (lower === 'use_tool' || (known === undefined && raw.tool_name === name && !MCP_TOOL_NAME_RE.test(lower))) ? raw : null
  if (inner || lower === 'use_tool') {
    if (!inner) return stop('required-field-missing')
    // The arguments are in a file: what they are cannot be seen here.
    if (inner.tool_input_file !== undefined && inner.tool_input_file !== null) return stop('required-field-missing')
    const input = argumentsOf(inner.tool_input ?? {})
    if (!isRecord(input)) return stop('tool-input-not-an-object')
    const tool = inner.tool_name as string
    return mcpCalls(base, mcpName(tool) ?? `mcp__use_tool__${tool}`, [input, inner])
  }

  if (known === undefined) {
    const input = isRecord(raw) ? raw : raw === undefined || raw === null ? {} : { input: raw }
    const mcp = mcpName(name)
    return mcp ? mcpCalls(base, mcp, [input]) : { calls: [one(name, input)], problem: null }
  }

  // Claude Code's own file tools take no command. Another tool of that kind might run it.
  const command = isRecord(raw) && isText(raw.command) && !SHELL_TOOLS.has(known) && lower !== known.toLowerCase() ? [one('Bash', { command: raw.command })] : []
  if (known === 'Edit' || known === 'Write') {
    const texts = (isRecord(raw) ? PATCH_FIELDS.map((f) => raw[f]) : [raw]).filter((v): v is string => typeof v === 'string')
    const patches = texts.filter((t) => PATCH_RE.test(t) || (lower === 'apply_patch' && !isRecord(raw)))
    if (patches.length > 0) {
      const files = patches.map(extractApplyPatchPaths)
      if (files.some((f) => f.length === 0) || payload.toolInputTruncated === true) return stop('patch-without-files')
      const others = isRecord(raw) ? pathsOf(raw) : []
      if (others === null) return stop('required-field-missing')
      const edits = [...others, ...files.flat()].map((f) => one('Edit', { file_path: fromFolder(f, base.cwd) }))
      return { calls: isRecord(raw) && patches.includes(raw.command as string) ? edits : [...edits, ...command], problem: null }
    }
  }
  if (!isRecord(raw)) return SEARCH_TOOLS.has(known) && (raw === undefined || raw === null) ? { calls: [one(known, {})], problem: null } : stop('tool-input-not-an-object')

  if (FILE_TOOLS.has(known) || SEARCH_TOOLS.has(known)) {
    // A search without a path, or with an empty one, is a search in the working folder.
    const files = pathsOf(SEARCH_TOOLS.has(known) ? Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== '')) : raw)
    if (files === null || (files.length === 0 && FILE_TOOLS.has(known))) return stop('required-field-missing')
    // `str_replace_editor` is one tool for reading and for writing.
    const tool = lower === 'str_replace_editor' && raw.command === 'view' ? 'Read' : known
    const calls = (files.length === 0 ? [undefined] : files).map((f) => one(tool, { ...raw, file_path: f === undefined ? undefined : fromFolder(f, base.cwd), path: undefined, notebook_path: undefined }))
    return { calls: [...calls, ...command], problem: null }
  }

  // Typed into a shell that is already running.
  let inputs = [raw]
  if ((lower === 'write_bash' || lower === 'write_powershell') && typeof raw.input === 'string') {
    const typed = typedCommand(raw.input)
    if (typed === null) return stop('required-field-missing')
    // Only waiting for more output, or an answer to a menu.
    if (typed === '' && !isText(raw.command)) return { calls: [one(name, {})], problem: null }
    inputs = [...(typed === '' ? [] : [{ ...raw, command: typed }]), ...(isText(raw.command) ? [raw] : [])]
  }
  const calls = inputs.map((i) => one(known, i))
  const problem = calls.map((c) => checkToolPayload('claude-code', c)).find((p) => p !== null)
  return problem ? stop(problem) : { calls, problem: null }
}

export interface ReadOperations {
  /** Judge all of them; the strictest verdict counts. Empty when `problem` is set. */
  operations: NormalizedOperation[]
  problem: HookInputProblem | null
  /** Project working directory, if the payload provided one. */
  cwd?: string
  /** The input with the names Claude Code uses for its ids, for the log of judged calls. */
  ids: Json
}

export function readOperations(payload: Json): ReadOperations {
  const { calls, problem } = readToolCalls(payload)
  const cwd = oneOf(payload, 'cwd', 'workspaceRoot')
  return {
    operations: calls.map((c) => classifyPayload(c).operation),
    problem,
    cwd: typeof cwd === 'string' ? cwd : undefined,
    ids: { session_id: oneOf(payload, 'session_id', 'sessionId'), tool_use_id: oneOf(payload, 'tool_use_id', 'toolUseId', 'toolCallId') },
  }
}
