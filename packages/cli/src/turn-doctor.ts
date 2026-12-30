import path from 'node:path'
import { AGENT_FILES, HOOK_AGENTS } from './agent-hooks'
import { isVelarCodexHookHandler, isVelarCodexTurnEndHookHandler } from './codex-hooks-merge'
import type { CodexHookTrust } from './codex-version'
import type { DoctorCheck } from './doctor'
import type { Language } from './language'
import { isVelarHookCommand, isVelarTurnEndCommand, readJsonObjectIfValid } from './settings-merge'
import { summaryIsOn } from './turn-setting'

const CODEX_FILE = '.codex/hooks.json'
const FILES = ['.claude/settings.local.json', '.claude/settings.json', CODEX_FILE, ...HOOK_AGENTS.map((a) => AGENT_FILES[a].file)]

type Json = Record<string, unknown>

/** Every handler in the file, whatever its event. Copilot CLI has them straight under it, the others in groups. */
function handlersIn(file: string): Json[] {
  try {
    const hooks = readJsonObjectIfValid(file)?.parsed.hooks
    return Object.values((hooks ?? {}) as Json)
      .flatMap((list): unknown[] => (Array.isArray(list) ? list : []))
      .flatMap((entry): unknown[] => ((entry as Json | null)?.hooks as unknown[] | undefined) ?? [entry])
      .filter((h): h is Json => h !== null && typeof h === 'object')
  } catch {
    // Said by the check of the hook itself.
    return []
  }
}
const commandOf = (h: Json) => h.command ?? h.bash ?? h.powershell
const checksOperations = (h: Json) => isVelarHookCommand(commandOf(h)) || isVelarCodexHookHandler(h)
const speaksAtTheEnd = (h: Json) => isVelarTurnEndCommand(commandOf(h)) || isVelarCodexTurnEndHookHandler(h)

/**
 * `velar doctor` for the lines at the end of a reply (0.8.0): on or off, and
 * whether each file with Velar's hook has the one for it. Operations are checked
 * either way, so this is never a failure.
 */
export function turnEndChecks(cwd: string, language: Language, codexTrust: CodexHookTrust | null): DoctorCheck[] {
  const id = 'reply-summary'
  const ja = language === 'ja'
  const say = (level: DoctorCheck['level'], j: string, e: string): DoctorCheck[] => [{ id, level, message: ja ? j : e }]
  const files = FILES.map((name) => ({ name, handlers: handlersIn(path.join(cwd, ...name.split('/'))) })).filter((f) => f.handlers.some(checksOperations))
  if (files.length === 0) return []
  if (!summaryIsOn(cwd)) return say('pass', '返事の終わりの表示: 切ってあります。出すには velar init --summary on。', 'Lines at the end of a reply: switched off. To have them: velar init --summary on.')
  const without = files.filter((f) => !f.handlers.some(speaksAtTheEnd)).map((f) => f.name)
  if (without.length > 0) {
    const list = without.join(', ')
    return say('warn', `返事の終わりの表示: ${list} に、そのためのフックがありません。velar init をもう一度実行してください。`, `Lines at the end of a reply: ${list} has no hook for them. Run velar init again.`)
  }
  if (files.some((f) => f.name === CODEX_FILE) && codexTrust !== 'trusted' && codexTrust !== 'managed') {
    return codexTrust === null
      ? say('warn', '返事の終わりの表示: 入っています。Codex がこのフックを信頼しているかは、Codex に聞けませんでした。', 'Lines at the end of a reply: on. Codex could not be asked whether it trusts the hook for them.')
      : say('warn', '返事の終わりの表示: 入っていますが、Codex ではまだ出ません。Codex で /hooks を開いて、Velar のフックを信頼してください。', 'Lines at the end of a reply: on, but not in Codex yet. Open /hooks in Codex and trust the Velar hooks.')
  }
  return say('pass', '返事の終わりの表示: 入っています(止めたものと隠したものがある時だけ出ます)。切るには velar init --summary off。', 'Lines at the end of a reply: on (only when something was stopped or hidden). To switch them off: velar init --summary off.')
}
