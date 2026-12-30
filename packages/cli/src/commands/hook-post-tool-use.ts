import fs from 'node:fs'
import path from 'node:path'
import type { AskOutcome } from '@usevelar/shared'
import type { VelarConfig } from '../config'
import { isSelfTestCall } from '../self-test-call'
import { hookHost } from '../hook-host'
import { hideInResult, recordHidden, type OutputHost } from '../output-hiding'
import { totalHidden } from '../secret-output'

export interface PostHookOptions {
  input?: NodeJS.ReadableStream
  cwd?: string
  config?: VelarConfig | null
  /** What is started once a record was written for the dashboard — override in tests. */
  startSender?: (velarDir: string) => void
  now?: number
  /** Which agent runs this hook; omitted = told by the input. */
  host?: OutputHost
  write?: (text: string) => void
}

function readAll(stream: NodeJS.ReadableStream): Promise<string> {
  return new Promise((resolve) => {
    let data = ''
    stream.setEncoding?.('utf8')
    stream.on('data', (c: string) => (data += c))
    stream.on('end', () => resolve(data))
    stream.on('error', () => resolve(data))
  })
}

/** `process.stdout.write` can be cut off when the process ends, and half an answer is none. */
function writeAll(text: string): void {
  const bytes = Buffer.from(text, 'utf8')
  for (let at = 0; at < bytes.length; ) {
    try {
      at += fs.writeSync(1, bytes, at)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EAGAIN') throw err
    }
  }
}

/** ask-evidence.ts; named here so that it need not be loaded to look. */
const PENDING_ASKS_FILE = 'pending-asks.json'
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null)

/**
 * Claude Code PostToolUse / PostToolUseFailure hook (registered by `velar
 * init` with matcher `Bash|PowerShell`), and the same event of Codex, Copilot
 * CLI and Grok Build. Two things:
 *   - keys and passwords in the output are replaced before the model reads
 *     them (output-hiding.ts). This is the only thing written to stdout;
 *   - for Claude Code, records whether a command Velar asked about ran.
 * Always exits 0: the command has run, and there is nothing left to stop.
 */
export async function hookPostToolUseCommand(options: PostHookOptions = {}): Promise<number> {
  try {
    const raw = await readAll(options.input ?? process.stdin)
    let payload: Record<string, unknown> = {}
    try {
      const parsed = raw.trim() === '' ? {} : JSON.parse(raw)
      payload = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
    } catch {
      payload = {}
    }
    if (isSelfTestCall(payload)) return 0
    const host = options.host ?? hookHost(payload)
    const folder = str(payload.cwd) ?? str(payload.workspaceRoot)
    const velarDir = path.join(options.cwd ?? folder ?? process.cwd(), '.velar')
    const { answer, counts } = hideInResult(payload, host)
    // First of all, and whole: a pipe can take less than everything at once.
    if (answer !== null) (options.write ?? writeAll)(answer + '\n')
    const hidden = totalHidden(counts)
    // What the agent does not let Velar change went on to the model, and was not hidden.
    if (hidden > 0 && answer !== null) (await import('../judged-log')).noteHidden(host, payload.session_id ?? payload.sessionId, hidden)
    if (hidden > 0) await recordHidden(velarDir, host, counts, answer === null)

    // Only Claude Code was ever asked about a command. What this needs takes most of
    // the start of a hook, so it is loaded only when an answer is waited for.
    if (host !== 'claude-code' || !fs.existsSync(path.join(velarDir, PENDING_ASKS_FILE))) return 0
    const { classifyPayload } = await import('../classify')
    const { appendLocalAskEvidence, buildAskEvidence, enqueueAskEvidence, hasPendingAsks, resolveAsks } = await import('../ask-evidence')
    const { operation, cwd: payloadCwd } = classifyPayload(payload)
    const projectCwd = options.cwd ?? payloadCwd ?? process.cwd()
    if (!hasPendingAsks(velarDir)) return 0

    const event = str(payload.hook_event_name)
    const outcome: AskOutcome | null = event === 'PostToolUseFailure' ? 'failed' : event === 'PostToolUse' ? 'executed' : null
    const resolved = resolveAsks(
      velarDir,
      outcome ? { toolUseId: str(payload.tool_use_id), command: operation.command ?? null, outcome } : null,
      options.now ?? Date.now(),
    )
    if (resolved.length === 0) return 0
    for (const r of resolved) appendLocalAskEvidence(velarDir, r)

    const { loadConfig } = await import('../config')
    const config = options.config !== undefined ? options.config : loadConfig()
    if (!config) return 0
    const { computeProjectPseudonym, resolvePolicyVersion } = await import('../wire-mapper')
    const { ownCliVersion } = await import('../cli-version')
    const projectName = path.basename(projectCwd) || 'unknown-project'
    const meta = {
      tenantId: config.orgId,
      projectPseudonym: computeProjectPseudonym(config.orgId, projectName),
      policyVersion: resolvePolicyVersion(),
      cliVersion: ownCliVersion(),
    }
    for (const r of resolved) enqueueAskEvidence(velarDir, buildAskEvidence(r, meta))
    ;(options.startSender ?? (await import('../report-sender')).startSender)(velarDir)
  } catch {
    // Observation must never break the host: swallow.
  }
  return 0
}
