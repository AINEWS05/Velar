import fs from 'node:fs'
import path from 'node:path'
import { CODEX_HOOK_TIMEOUT, isVelarCodexHookHandler, isVelarCodexPostHookHandler } from './codex-hooks-merge'
import { CODEX_MIN_ON_FAILURE, codexSupportsOnFailure, detectCodexVersion, readCodexHookTrust, type CodexHookTrust } from './codex-version'
import { CODEX_RECEIPT_FILE_NAME } from './install-receipt'
import type { DoctorCheck } from './doctor'

/** Velar's handler in `.codex/hooks.json`; null when the project has none; a sentence when it should have one and does not. */
function codexHandler(cwd: string): Record<string, unknown> | string | null {
  const file = path.join(cwd, '.codex', 'hooks.json')
  const installed = fs.existsSync(path.join(cwd, '.velar', CODEX_RECEIPT_FILE_NAME))
  let text: string
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return installed ? `${file} is missing or cannot be read, although \`velar codex-init\` was run here.` : null
  }
  let parsed: { hooks?: { PreToolUse?: unknown } } | null
  try {
    parsed = JSON.parse(text)
  } catch {
    return installed || text.includes('codex-pre-tool-use') ? `${file} is not valid JSON, so Codex loads no hook from it.` : null
  }
  const groups = parsed?.hooks?.PreToolUse
  const handlers = Array.isArray(groups) ? groups.flatMap((g): unknown[] => (Array.isArray(g?.hooks) ? g.hooks : [])) : []
  const ours = handlers.find(isVelarCodexHookHandler) as Record<string, unknown> | undefined
  return ours ?? (installed ? `${file} has no Velar hook, although \`velar codex-init\` was run here.` : null)
}

const REVIEW = 'Start `codex` in this project and choose "Trust all and continue", or open /hooks and trust the Velar hooks.'

function trustCheck(trust: CodexHookTrust | null): DoctorCheck {
  const id = 'codex-hook-trust'
  switch (trust) {
    case 'trusted':
    case 'managed':
      return { id, level: 'pass', message: 'Codex trusts the Velar hook and runs it.' }
    case 'modified':
      return { id, level: 'fail', message: `Codex SKIPS the Velar hook: it was changed since you reviewed it (every Velar update changes it). ${REVIEW}` }
    case 'untrusted':
      return { id, level: 'fail', message: `Codex SKIPS the Velar hook: it has not been reviewed yet. ${REVIEW}` }
    case 'disabled':
      return { id, level: 'fail', message: 'The Velar hook is turned off in Codex. Start `codex` in this project, open /hooks and turn it on.' }
    case 'not-loaded':
      return { id, level: 'fail', message: 'Codex does not load the Velar hook in this project: the folder is not trusted yet, or hooks are turned off (`[features] hooks`). Start `codex` here, trust the folder, then open /hooks and trust the Velar hook.' }
    default:
      return { id, level: 'warn', message: `Could not ask Codex whether it trusts the Velar hook. Codex skips a new or changed hook until you review it. ${REVIEW}` }
  }
}

/** The hook after a command only hides keys in its output, so without it operations are still checked: a warning, no failure. */
async function outputHookCheck(cwd: string, known: CodexHookTrust | null | undefined): Promise<DoctorCheck> {
  const id = 'codex-output-hook'
  const warn = (why: string, what: string): DoctorCheck => ({ id, level: 'warn', message: `Keys and passwords in the output of commands are NOT hidden from Codex: ${why} ${what}` })
  let written = false
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(cwd, '.codex', 'hooks.json'), 'utf8')) as { hooks?: { PostToolUse?: unknown } } | null
    const groups = parsed?.hooks?.PostToolUse
    written = Array.isArray(groups) && groups.some((g) => Array.isArray(g?.hooks) && g.hooks.some(isVelarCodexPostHookHandler))
  } catch {
    // Said by codexHandler().
  }
  if (!written) return warn('the hook for it is not there.', 'Run `velar codex-init` again, then review it in Codex.')
  const trust = known !== undefined ? known : await readCodexHookTrust(cwd, isVelarCodexPostHookHandler)
  if (trust === 'trusted' || trust === 'managed') return { id, level: 'pass', message: 'Codex trusts the hook that hides keys and passwords in the output of commands.' }
  return trust === null ? { id, level: 'warn', message: `Could not ask Codex whether it trusts the hook that hides keys and passwords in the output of commands. ${REVIEW}` } : warn('it has not been trusted yet, or was changed or turned off.', REVIEW)
}

/** `velar doctor` for a project with Velar's Codex hook; nothing for any other project. */
export async function codexChecks(cwd: string, known: { version?: string | null; trust?: CodexHookTrust | null; postTrust?: CodexHookTrust | null; platform?: NodeJS.Platform } = {}): Promise<DoctorCheck[]> {
  const handler = codexHandler(cwd)
  if (!handler) return []
  if (typeof handler === 'string') {
    return [{ id: 'codex-hook-registered', level: 'fail', message: `Velar is NOT checking Codex in this project: ${handler} Repair the file if needed, run \`velar codex-init\` again, then review the hook in Codex.` }]
  }
  const version = known.version !== undefined ? known.version : detectCodexVersion()
  const supported = codexSupportsOnFailure(version)
  const written = handler.onFailure === 'block'
  const name = version ? `Codex ${version}` : 'Codex (version unknown)'
  const state = `onFailure: "block": ${written ? 'on' : 'off'}`
  const again = 'Run `velar codex-init` again'
  const checks: DoctorCheck[] = []

  // Written by 0.7.0 and older: PowerShell takes the quoted path for a text and starts nothing (hook-launch.ts).
  if ((known.platform ?? process.platform) === 'win32' && String(handler.commandWindows ?? handler.command).startsWith('"')) {
    checks.push({
      id: 'codex-hook-starts',
      level: 'fail',
      message: `The Velar hook cannot start on Windows: an older Velar (0.7.0 or before) wrote it. ${written ? 'Codex therefore blocks every operation.' : 'Codex therefore runs every operation unchecked.'} ${again}, then review the hook in Codex.`,
    })
  }

  if (version === null) {
    checks.push({ id: 'codex-on-failure', level: 'warn', message: `Could not read the Codex version (\`codex --version\`). ${state}. It needs Codex ${CODEX_MIN_ON_FAILURE} or later.` })
  } else if (supported && written) {
    checks.push({ id: 'codex-on-failure', level: 'pass', message: `${name}; ${state}: if the hook fails or takes too long, the operation is blocked.` })
  } else if (supported) {
    checks.push({ id: 'codex-on-failure', level: 'warn', message: `${name}; ${state}. This version supports it. ${again} to add it, then review the hook in Codex.` })
  } else if (written) {
    checks.push({ id: 'codex-on-failure', level: 'warn', message: `${name}; ${state}, but it needs Codex ${CODEX_MIN_ON_FAILURE} or later. Update Codex, or run \`velar codex-init\` again to remove it.` })
  } else {
    checks.push({ id: 'codex-on-failure', level: 'warn', message: `${name}; ${state}: it needs Codex ${CODEX_MIN_ON_FAILURE} or later. When the hook takes too long, the operation runs. Update Codex, then run \`velar codex-init\` again.` })
  }

  if (written && handler.timeout !== CODEX_HOOK_TIMEOUT) {
    checks.push({
      id: 'codex-hook-timeout',
      level: 'warn',
      message: `The hook has no time limit of ${CODEX_HOOK_TIMEOUT} seconds. ${again}, then review the hook in Codex.`,
    })
  }

  checks.push(trustCheck(known.trust !== undefined ? known.trust : await readCodexHookTrust(cwd, isVelarCodexHookHandler)))
  checks.push(await outputHookCheck(cwd, known.postTrust !== undefined ? known.postTrust : known.trust))
  return checks
}
