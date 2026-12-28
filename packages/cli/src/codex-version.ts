import type { SpawnSyncOptions } from 'node:child_process'
import path from 'node:path'
import { spawnCommand, spawnCommandSync, type SpawnFn } from './safe-spawn'
import { atLeast } from './claude-code-version'

/**
 * What the installed Codex supports, and whether it runs Velar's hook
 * (2026-12-25).
 *
 * - `onFailure`: release notes of 0.173.0 (2026-12-02): "Supported
 *   synchronous command and MCP tool hooks can set `onFailure` to `block`. A
 *   failed `PreToolUse` check then prevents the tool from running."
 *   (https://github.com/openai/codex/releases/tag/rust-v0.173.0, PR #62831:
 *   the default `continue` keeps the old behaviour). The hooks page does not
 *   mention it yet. Measured with 0.179.0 on Linux: exit 1, a command that
 *   cannot start, a timeout and unreadable output all stop the call with
 *   `block`, and run it without (docs/design/codex-hook-verification.md).
 * - Codex keeps a hash of every hook a person has reviewed. A hook that is
 *   new or changed in any way — a new Velar version, `onFailure`, `timeout` —
 *   is skipped until it is reviewed again.
 *
 * As with Claude Code, a field is written only when the installed version is
 * known to support it.
 */
export const CODEX_MIN_ON_FAILURE = '0.173.0'

/** `codex --version` prints "codex-cli 0.179.0". A pre-release or anything else is not a version we trust. */
export function parseCodexVersion(output: string): string | null {
  const m = /^\s*codex(?:-cli)?\s+(\d+\.\d+\.\d+)\s*$/m.exec(output)
  return m ? m[1] : null
}

/** Runs `codex --version` (never through a shell). null when it is not installed, fails, or prints something unexpected. */
export function detectCodexVersion(spawn: SpawnFn = spawnCommandSync, env: NodeJS.ProcessEnv = process.env): string | null {
  const options: SpawnSyncOptions = { encoding: 'utf8', timeout: 10_000, env, stdio: ['ignore', 'pipe', 'pipe'] }
  try {
    const r = spawn('codex', ['--version'], options)
    if (r.error || r.status !== 0) return null
    return parseCodexVersion(String(r.stdout ?? ''))
  } catch {
    return null
  }
}

export const codexSupportsOnFailure = (version: string | null): boolean => atLeast(version, CODEX_MIN_ON_FAILURE)

/**
 * 'not-loaded': Codex does not see the hook at all (the folder itself is not
 * trusted, or hooks are turned off). null: Codex could not be asked.
 */
export type CodexHookTrust = 'trusted' | 'managed' | 'untrusted' | 'modified' | 'disabled' | 'not-loaded'

const TRUST_STATES: readonly string[] = ['trusted', 'managed', 'untrusted', 'modified']

/** Reads the answer to `hooks/list`. */
export function trustFromHooksList(result: unknown, isOurs: (hook: { command?: unknown }) => boolean): CodexHookTrust | null {
  const entries = (result as { data?: unknown } | null)?.data
  if (!Array.isArray(entries)) return null
  const hooks = entries.flatMap((e): Array<Record<string, unknown>> => (Array.isArray(e?.hooks) ? e.hooks : []))
  const ours = hooks.find((h) => h && typeof h === 'object' && isOurs(h))
  if (!ours) return 'not-loaded'
  if (typeof ours.trustStatus !== 'string' || !TRUST_STATES.includes(ours.trustStatus)) return null
  return ours.enabled === false ? 'disabled' : (ours.trustStatus as CodexHookTrust)
}

/**
 * Asks the installed Codex (`codex app-server`, method `hooks/list`) whether
 * it will run this project's hook. Starts no conversation and changes no
 * setting.
 */
export async function readCodexHookTrust(cwd: string, isOurs: IsOurs, options: AskOptions = {}): Promise<CodexHookTrust | null> {
  return (await readCodexHookTrusts(cwd, [isOurs], options))?.[0] ?? null
}

type IsOurs = (hook: { command?: unknown }) => boolean
interface AskOptions {
  timeoutMs?: number
  env?: NodeJS.ProcessEnv
  spawn?: typeof spawnCommand
}

/** The same for several hooks with one question. null = Codex could not be asked at all. */
export function readCodexHookTrusts(cwd: string, which: IsOurs[], options: AskOptions = {}): Promise<Array<CodexHookTrust | null> | null> {
  const dir = path.resolve(cwd)
  return new Promise((resolve) => {
    const child = (options.spawn ?? spawnCommand)('codex', ['app-server'], { cwd: dir, env: options.env ?? process.env, stdio: ['pipe', 'pipe', 'ignore'] })
    if (!child || !child.stdin || !child.stdout) return resolve(null)
    let done = false
    const finish = (r: Array<CodexHookTrust | null> | null) => {
      if (done) return
      done = true
      clearTimeout(timer)
      child.kill()
      resolve(r)
    }
    const timer = setTimeout(() => finish(null), options.timeoutMs ?? 10_000)
    child.on('error', () => finish(null))
    child.on('exit', () => finish(null))
    child.stdin.on('error', () => finish(null))
    const send = (message: unknown) => child.stdin!.write(JSON.stringify(message) + '\n')
    let buffered = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      buffered += chunk
      for (let k = buffered.indexOf('\n'); k >= 0; k = buffered.indexOf('\n')) {
        const line = buffered.slice(0, k)
        buffered = buffered.slice(k + 1)
        let m: { id?: unknown; method?: unknown; result?: unknown; error?: unknown }
        try {
          m = JSON.parse(line)
        } catch {
          continue
        }
        if (m === null || typeof m !== 'object' || m.method !== undefined) continue
        if (m.error !== undefined) return finish(null)
        if (m.id === 0) {
          send({ method: 'initialized' })
          send({ id: 1, method: 'hooks/list', params: { cwds: [dir] } })
        } else if (m.id === 1) return finish(which.map((isOurs) => trustFromHooksList(m.result, isOurs)))
      }
    })
    send({ id: 0, method: 'initialize', params: { clientInfo: { name: 'velar', version: '0' } } })
  })
}
