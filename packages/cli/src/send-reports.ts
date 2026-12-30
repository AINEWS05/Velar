import { loadConfig, resolveApiBaseUrl, type VelarConfig } from './config'
import { startTimeLimit } from './hook-time-limit'
import { readQueue } from './queue'
import { flushReports, SEND_TIMEOUT_MS, type FetchFn } from './reporter'
import { keepClaim, LINGER_MS, releaseClaim, SENDER_LIFE_MS, startSender } from './report-sender'

/**
 * The program that sends the records of one project to the dashboard:
 *   node send-reports.js <.velar folder> <name of the claim>
 * Started by the hooks (report-sender.ts), which do not wait for it. It writes
 * nothing to the screen. What it cannot send stays in the queue.
 *
 * It stays for LINGER_MS and looks a second time: the hooks that ran in the
 * meantime started no sender of their own.
 *
 * It reads the login again before each step: when a person has deleted it
 * (connected.ts), or logged in to another account, it sends nothing more.
 */
/** Nothing new is sent after this, so that an answer always has its full time. */
export const LAST_START_MS = SENDER_LIFE_MS - SEND_TIMEOUT_MS - 5_000

export interface SendOptions {
  config?: VelarConfig | null
  fetchImpl?: FetchFn
  lingerMs?: number
  startSender?: (velarDir: string) => void
}

export async function sendReports(velarDir: string, claim: string, options: SendOptions = {}): Promise<void> {
  const startedAt = Date.now()
  const login = () => (options.config !== undefined ? options.config : loadConfig())
  const config = login()
  if (!config) return
  const reporterConfig = { apiBaseUrl: resolveApiBaseUrl(config), token: config.token, orgId: config.orgId }
  const goOn = () => {
    const now = login()
    return now?.token === config.token && now.orgId === config.orgId && now.apiBaseUrl === config.apiBaseUrl && keepClaim(velarDir, claim)
  }
  const send = () => (goOn() ? flushReports(velarDir, reporterConfig, options.fetchImpl ?? fetch, startedAt + LAST_START_MS, goOn) : 'failed')

  let end = await send()
  if (end === 'done') {
    await new Promise((resolve) => setTimeout(resolve, (options.lingerMs ?? LINGER_MS) - (Date.now() - startedAt)))
    end = await send()
  }
  // The claim stays, and the next try is not before CLAIM_MS is over.
  if (end === 'failed') return
  releaseClaim(velarDir)
  // The time was up, or it is from a hook that came after the second look and still saw the claim.
  if (readQueue(velarDir).some((e) => e.tenantId === config.orgId)) (options.startSender ?? startSender)(velarDir)
}

if (require.main === module) {
  // Not process.exit: it waits for a name server that does not answer.
  startTimeLimit(() => process.kill(process.pid, 'SIGKILL'), { answerWithinMs: SENDER_LIFE_MS, endAfterMs: SENDER_LIFE_MS + 1_000 })
  const [velarDir, claim] = process.argv.slice(2)
  if (velarDir && claim) sendReports(velarDir, claim).catch(() => {})
}
