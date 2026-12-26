/**
 * Hook input that Velar cannot read is denied, never judged (2026-12-20).
 *
 * Before this, every PreToolUse hook (Claude Code, Codex, Cursor) treated an
 * empty stdin, text that is not JSON, or JSON that is not an object as `{}`
 * — which classified as an operation with nothing to match and was allowed.
 * The same for a Bash call whose `command` is not a string, or a Read with
 * no `file_path`: no evidence, so default-allow. If an agent changed its
 * payload shape, every operation would have passed silently.
 *
 * What is denied here:
 *   - stdin empty, unreadable, not JSON, or JSON that is not an object
 *   - `tool_name` missing, not a string, or empty
 *   - a KNOWN tool whose deciding field is missing, empty or of the wrong
 *     type (per host, below)
 * Unknown tool names (a future built-in, an MCP tool) are NOT denied here:
 * they keep going to the rules, where unclassified-tool-default /
 * mcp-unknown-tool-default warn.
 *
 * Nothing from the input is logged: the event carries only the rule id
 * (and the classified operation shape that classify*() derives, which for an
 * unreadable input holds no command and no path).
 */

import { chooseLanguage, type Language } from './language'

export const HOOK_INPUT_UNREADABLE_RULE_ID = 'hook-input-unreadable'

const HOOK_INPUT_UNREADABLE_MESSAGE_JA = 'Velar がエージェントからの入力を読めなかったため止めました。Velar を最新にするか、velar doctor を実行してください。'
const HOOK_INPUT_UNREADABLE_MESSAGE_EN = "Velar stopped this operation because it could not read the agent's input. Update Velar, or run velar doctor."

export const hookInputUnreadableMessage = (language: Language = chooseLanguage().language): string =>
  language === 'ja' ? HOOK_INPUT_UNREADABLE_MESSAGE_JA : HOOK_INPUT_UNREADABLE_MESSAGE_EN

export type HookInputProblem =
  | 'stdin-unreadable'
  | 'stdin-empty'
  | 'not-json'
  | 'not-an-object'
  | 'tool-name-missing'
  | 'tool-input-not-an-object'
  | 'required-field-missing'
  | 'patch-without-files'
  | 'too-many-files'

export type ParsedHookInput = { ok: true; payload: Record<string, unknown> } | { ok: false; problem: HookInputProblem }

/** stdin text (null = reading it failed) → the payload object, or why it cannot be used. */
export function parseHookStdin(raw: string | null): ParsedHookInput {
  if (raw === null) return { ok: false, problem: 'stdin-unreadable' }
  if (raw.trim() === '') return { ok: false, problem: 'stdin-empty' }
  let v: unknown
  try {
    v = JSON.parse(raw)
  } catch {
    return { ok: false, problem: 'not-json' }
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { ok: false, problem: 'not-an-object' }
  return { ok: true, payload: v as Record<string, unknown> }
}

const nonEmptyString = (v: unknown): boolean => typeof v === 'string' && v.trim() !== ''

/**
 * The field each known tool is judged on. A tool listed here whose field is
 * missing / empty / not a string is denied; any other tool name passes
 * through to the rules.
 */
const REQUIRED: Record<'claude-code' | 'codex', Record<string, string[]>> = {
  'claude-code': {
    bash: ['command'],
    powershell: ['command'],
    read: ['file_path'],
    write: ['file_path'],
    edit: ['file_path'],
    multiedit: ['file_path'],
    notebookedit: ['notebook_path'],
  },
  codex: {
    // Codex sends tool_name verbatim: 'Bash', 'apply_patch' (whose tool_input.command holds the patch).
    bash: ['command'],
    apply_patch: ['command'],
  },
}

/** The PreToolUse payload of Claude Code or Codex, checked for the fields its decision needs. */
export function checkToolPayload(host: 'claude-code' | 'codex', payload: Record<string, unknown>): HookInputProblem | null {
  if (!nonEmptyString(payload.tool_name)) return 'tool-name-missing'
  const fields = REQUIRED[host][(payload.tool_name as string).toLowerCase()]
  if (!fields) return null
  const input = payload.tool_input
  if (!input || typeof input !== 'object' || Array.isArray(input)) return 'tool-input-not-an-object'
  for (const f of fields) if (!nonEmptyString((input as Record<string, unknown>)[f])) return 'required-field-missing'
  // A Codex patch with no `*** Add/Update/Delete File:` / `*** Move to:` line names nothing Velar can judge (2026-12-20).
  if (host === 'codex' && (payload.tool_name as string).toLowerCase() === 'apply_patch' && !/^[ \t]*\*\*\* (?:(?:Add|Update|Delete) File|Move to): \S/m.test((input as Record<string, unknown>).command as string)) {
    return 'patch-without-files'
  }
  return null
}

/** Reads a whole stream as UTF-8; resolves null instead of rejecting when the read fails. */
export function readStdinText(stream: NodeJS.ReadableStream): Promise<string | null> {
  return new Promise((resolve) => {
    let data = ''
    try {
      stream.setEncoding?.('utf8')
    } catch {
      // keep reading raw chunks
    }
    stream.on('data', (chunk: string | Buffer) => {
      data += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    })
    stream.on('end', () => resolve(data))
    stream.on('error', () => resolve(null))
  })
}
