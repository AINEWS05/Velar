import path from 'node:path'
import { classifyPayload } from '../classify'
import { hookHost } from '../hook-host'
import { loadConfig, resolveApiBaseUrl, type VelarConfig } from '../config'
import { computeProjectPseudonym, resolvePolicyVersion } from '../wire-mapper'
import { ownCliVersion } from '../cli-version'
import { appendLocalAskEvidence, buildAskEvidence, enqueueAskEvidence, flushAskEvidence, hasPendingAsks, resolveAsks } from '../ask-evidence'
import type { FetchFn } from '../reporter'

export interface PostHookOptions {
  input?: NodeJS.ReadableStream
  cwd?: string
  config?: VelarConfig | null
  fetchImpl?: FetchFn
  now?: number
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

const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null)

/**
 * Claude Code PostToolUse / PostToolUseFailure hook (registered by `velar
 * init` with matcher `Bash|PowerShell`). Records whether a command Velar
 * asked about actually ran. Observation only: always exits 0 and writes
 * nothing to stdout, so it can never change what Claude Code does. Returns
 * immediately when no ask is pending (the common case).
 */
export async function hookPostToolUseCommand(options: PostHookOptions = {}): Promise<number> {
  try {
    const raw = await readAll(options.input ?? process.stdin)
    if (process.env.VELAR_HOOK_SELF_TEST === '1') return 0
    let payload: Record<string, unknown> = {}
    try {
      const parsed = raw.trim() === '' ? {} : JSON.parse(raw)
      payload = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
    } catch {
      payload = {}
    }
    // Only Claude Code was ever asked about a command. Copilot CLI and Grok Build run this hook too.
    if (hookHost(payload) !== 'claude-code') return 0
    const { operation, cwd: payloadCwd } = classifyPayload(payload)
    const projectCwd = options.cwd ?? payloadCwd ?? process.cwd()
    const velarDir = path.join(projectCwd, '.velar')
    if (!hasPendingAsks(velarDir)) return 0

    const event = str(payload.hook_event_name)
    const outcome = event === 'PostToolUseFailure' ? 'failed' : event === 'PostToolUse' ? 'executed' : null
    const resolved = resolveAsks(
      velarDir,
      outcome ? { toolUseId: str(payload.tool_use_id), command: operation.command ?? null, outcome } : null,
      options.now ?? Date.now(),
    )
    if (resolved.length === 0) return 0
    for (const r of resolved) appendLocalAskEvidence(velarDir, r)

    const config = options.config !== undefined ? options.config : loadConfig()
    if (!config) return 0
    const projectName = path.basename(projectCwd) || 'unknown-project'
    const meta = {
      tenantId: config.orgId,
      projectPseudonym: computeProjectPseudonym(config.orgId, projectName),
      policyVersion: resolvePolicyVersion(),
      cliVersion: ownCliVersion(),
    }
    for (const r of resolved) enqueueAskEvidence(velarDir, buildAskEvidence(r, meta))
    await flushAskEvidence(velarDir, { apiBaseUrl: resolveApiBaseUrl(config), token: config.token, orgId: config.orgId }, options.fetchImpl ?? fetch)
  } catch {
    // Observation must never break the host: swallow.
  }
  return 0
}
