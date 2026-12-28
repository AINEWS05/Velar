/**
 * The calls with which Velar tries its own hook out (`init`, `doctor`, `test`,
 * `verify`). They are judged like any other and leave no record.
 *
 * Until 0.6.0 the variable alone was the sign. An agent could be started with
 * `VELAR_HOOK_SELF_TEST=1`: Velar went on stopping, but wrote nothing down, and
 * nothing in the output of commands would have been hidden. So the call itself has to
 * carry the name that only Velar gives a session. An agent takes no such name
 * from outside: it makes an id of its own.
 */
export const SELF_TEST_SESSION = 'velar-self-test'
export const VERIFY_SESSION = 'velar-verify'

export function isSelfTestCall(payload: unknown, env: NodeJS.ProcessEnv = process.env): boolean {
  return env.VELAR_HOOK_SELF_TEST === '1' && hasOwnSession(payload)
}

/** Cursor calls it `conversation_id`. */
function hasOwnSession(payload: unknown): boolean {
  if (payload === null || typeof payload !== 'object') return false
  const p = payload as Record<string, unknown>
  const id = p.session_id ?? p.sessionId ?? p.conversation_id
  return typeof id === 'string' && (id === SELF_TEST_SESSION || id === VERIFY_SESSION || id.startsWith(`${VERIFY_SESSION}-`))
}
