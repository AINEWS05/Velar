import path from 'node:path'
import { hideSecretsIn, totalHidden, type SecretCounts } from './secret-output'

/**
 * Keys and passwords in what a command printed are replaced before the model
 * reads it (0.7.0). What each agent lets a hook do after a command, and what
 * was measured: docs/adapters/output.md.
 *
 * This is not a gate. The command has already run, its output is on the screen
 * and in the agent's own files, and an agent passes the original on when the
 * hook fails or takes too long.
 */
export type OutputHost = 'claude-code' | 'codex' | 'copilot-cli' | 'grok-build'

type Json = Record<string, unknown>
const isRecord = (v: unknown): v is Json => v !== null && typeof v === 'object' && !Array.isArray(v)

/** Where the agents put the result, their own names first. */
const RESULT_FIELDS = ['toolResult', 'tool_result', 'tool_response']
const MAX_DEPTH = 12

/** Every text in a value, in order. */
function textsOf(value: unknown, depth = 0): string[] {
  if (typeof value === 'string') return [value]
  if (depth > MAX_DEPTH || value === null || typeof value !== 'object') return []
  return Object.values(value).flatMap((v) => textsOf(v, depth + 1))
}

/** The same value with other texts, in the order of textsOf(). */
function withTexts(value: unknown, texts: string[], depth = 0): unknown {
  if (typeof value === 'string') return texts.shift()
  if (depth > MAX_DEPTH || value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map((v) => withTexts(v, texts, depth + 1))
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withTexts(v, texts, depth + 1)]))
}

export const HIDDEN_CONTEXT =
  'Velar replaced keys or passwords in this output with "[hidden by Velar: <kind>]". The files themselves are unchanged: do not write these notes into a file, and do not print the values in another form. If a value is needed, ask the user to use it themselves.'

/** The answer that makes the agent pass on `result` in place of the original. null = this agent has no way to. */
function answerFor(host: OutputHost, result: unknown): Json | null {
  switch (host) {
    case 'claude-code':
      return { hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput: result, additionalContext: HIDDEN_CONTEXT } }
    case 'grok-build':
      return { hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput: result, additionalContext: HIDDEN_CONTEXT } }
    case 'copilot-cli': {
      const text = isRecord(result) ? (result.textResultForLlm ?? result.text_result_for_llm) : result
      // What the result was stays: a command that failed must not look like one that worked.
      const type = isRecord(result) ? (result.resultType ?? result.result_type) : undefined
      return typeof text === 'string' ? { modifiedResult: { resultType: typeof type === 'string' ? type : 'success', textResultForLlm: text }, additionalContext: HIDDEN_CONTEXT } : null
    }
    case 'codex':
      // Codex has no field for another output. The reason of a "block" takes the place of the result; the command has run all the same.
      return { decision: 'block', reason: `${HIDDEN_CONTEXT}\nThe command has run. Its output:\n${typeof result === 'string' ? result : JSON.stringify(result)}` }
  }
}

export interface HiddenOutput {
  /** For stdout. null: nothing to hide, or no way to. */
  answer: string | null
  counts: SecretCounts
}

/** Looks at the result in the input of a hook that runs after a command. */
export function hideInResult(payload: Json, host: OutputHost): HiddenOutput {
  const failed = payload.hook_event_name === 'PostToolUseFailure' || payload.hookEventName === 'post_tool_use_failure'
  const field = RESULT_FIELDS.find((f) => payload[f] !== undefined && payload[f] !== null)
  const result = failed ? payload.error : field === undefined ? undefined : payload[field]
  if (result === undefined || result === null) return { answer: null, counts: {} }
  const { texts, counts } = hideSecretsIn(textsOf(result))
  if (totalHidden(counts) === 0) return { answer: null, counts }
  // After a failed call only Grok Build takes another text.
  if (failed && host !== 'grok-build') return { answer: null, counts }
  const next = withTexts(result, texts)
  const answer = failed ? { hookSpecificOutput: { hookEventName: 'PostToolUseFailure', updatedToolOutput: next } } : answerFor(host, next)
  return { answer: answer === null ? null : JSON.stringify(answer), counts }
}

/**
 * That something was hidden, and of which kind. Never a value, a part of one,
 * its length, the command or the folder. The file stays on this machine:
 * nothing reads it but `velar report`.
 */
export async function recordHidden(velarDir: string, host: OutputHost, counts: SecretCounts, passedOn: boolean, now: Date = new Date()): Promise<void> {
  // Loaded only now: most outputs hold nothing, and this hook runs after every command.
  const { appendRecord } = await import('./record-chain')
  appendRecord(path.join(velarDir, HIDDEN_LOG), { timestamp: now.toISOString(), agentName: host, kinds: counts, passedOn })
}
export const HIDDEN_LOG = 'hidden.jsonl'
