import { loadConfig, resolveApiBaseUrl, type VelarConfig } from './config'
import { startTimeLimit } from './hook-time-limit'
import { readQueue } from './queue'
import { flushReports, type FetchFn } from './reporter'
import { holdsClaim, LINGER_MS, releaseClaim, SENDER_LIFE_MS, startSender } from './report-sender'

/**
 * The program that sends the records of one project to the dashboard:
 *   node send-reports.js <.velar folder> <name of the claim>
 * Started by the hooks (report-sender.ts), which do not wait for it. It writes
 * nothing to the screen. What it cannot send stays in the queue.
 *
 * It stays for LINGER_MS and looks a second time: the hooks that ran in the
 * meantime started no sender of their own.
 */
export interface SendOptions {
  config?: VelarConfig | null
  fetchImpl?: FetchFn
  lingerMs?: number
  startSender?: (velarDir: string) => void
}

export async function sendReports(velarDir: string, claim: string, options: SendOptions = {}): Promise<void> {
  const startedAt = Date.now()
  const config = options.config !== undefined ? options.config : loadConfig()
  if (!config) return
  const reporterConfig = { apiBaseUrl: resolveApiBaseUrl(config), token: config.token, orgId: config.orgId }
  const send = async () => holdsClaim(velarDir, claim) && (await flushReports(velarDir, reporterConfig, options.fetchImpl ?? fetch, startedAt + SENDER_LIFE_MS - 3_000))

  if (!(await send())) return
  await new Promise((resolve) => setTimeout(resolve, (options.lingerMs ?? LINGER_MS) - (Date.now() - startedAt)))
  if (!(await send())) return
  releaseClaim(velarDir)
  // From a hook that came after the second look and still saw the claim.
  if (readQueue(velarDir).some((e) => e.tenantId === config.orgId)) (options.startSender ?? startSender)(velarDir)
}

if (require.main === module) {
  // Not process.exit: it waits for a name server that does not answer.
  startTimeLimit(() => process.kill(process.pid, 'SIGKILL'), { answerWithinMs: SENDER_LIFE_MS, endAfterMs: SENDER_LIFE_MS + 1_000 })
  const [velarDir, claim] = process.argv.slice(2)
  if (velarDir && claim) sendReports(velarDir, claim).catch(() => {})
}
