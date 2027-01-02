import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { spawnCommand } from './safe-spawn'

/** Opaque, unguessable id for a single browser-pairing attempt — never a credential itself, only a lookup key the server treats as pending until an authenticated browser approves it. */
export function generateSessionId(): string {
  return randomBytes(32).toString('hex')
}

/**
 * Best-effort "open the default browser". Never throws and never blocks —
 * the caller always prints the URL too, since headless/SSH/CI environments
 * have no browser to open regardless of exit code.
 */
export function openBrowser(url: string): void {
  try {
    // Only ever hand a plain http(s) URL to the OS opener.
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return
    const platform = process.platform
    const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT ?? 'C:\Windows'
    const child =
      platform === 'win32'
        ? // Not `cmd /c start "" <url>`: cmd.exe would treat `&` in the query
          // string as a command separator. rundll32's URL handler takes the
          // URL as a plain argument with no shell parsing.
          spawn(path.win32.join(systemRoot, 'System32', 'rundll32.exe'), ['url.dll,FileProtocolHandler', parsed.href], { stdio: 'ignore', detached: true, windowsHide: true })
        : spawnCommand(platform === 'darwin' ? 'open' : 'xdg-open', [url], { stdio: 'ignore', detached: true })
    if (!child) return
    child.on('error', () => {
      // No browser opener available on this system — the printed URL is the fallback.
    })
    child.unref()
  } catch {
    // Same as above: printed URL is the fallback.
  }
}

export interface PairingApproval {
  token: string
  orgId: string
}

export type PollOutcome = PairingApproval | 'denied' | 'expired' | 'timeout'

interface PollResponse {
  success: boolean
  status?: 'pending' | 'approved' | 'denied' | 'expired'
  token?: string
  orgId?: string
}

const DEFAULT_POLL_INTERVAL_MS = 2000
const DEFAULT_POLL_TIMEOUT_MS = 5 * 60_000

/**
 * Polls `GET {apiBaseUrl}/api/cli-auth/{sessionId}` until approved, denied,
 * expired, or timed out. Network hiccups are swallowed and retried — only
 * the overall deadline ends the loop.
 *
 * The name of this computer is not sent (2026-12-25). Only with
 * `velar login --device-name <text>` does each poll carry `?host=<text>` —
 * deliberately not in the URL the browser is opened to, so it never ends up
 * in browser history or gets pasted along with the login link. It only labels
 * the token in the user's own dashboard, and never affects an auth decision.
 */
export async function pollForApproval(
  apiBaseUrl: string,
  sessionId: string,
  options: { intervalMs?: number; timeoutMs?: number; onTick?: () => void; deviceName?: string } = {},
): Promise<PollOutcome> {
  const intervalMs = options.intervalMs ?? DEFAULT_POLL_INTERVAL_MS
  const timeoutMs = options.timeoutMs ?? DEFAULT_POLL_TIMEOUT_MS
  const deadline = Date.now() + timeoutMs
  const pollUrl = `${apiBaseUrl}/api/cli-auth/${sessionId}${options.deviceName ? `?host=${encodeURIComponent(options.deviceName)}` : ''}`

  while (Date.now() < deadline) {
    options.onTick?.()
    try {
      const res = await fetch(pollUrl)
      if (res.ok) {
        const json = (await res.json()) as PollResponse
        if (json.status === 'approved' && json.token && json.orgId) {
          return { token: json.token, orgId: json.orgId }
        }
        if (json.status === 'denied') return 'denied'
        if (json.status === 'expired') return 'expired'
      }
    } catch {
      // Transient network error — keep polling until the deadline.
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
  return 'timeout'
}
