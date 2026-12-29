import path from 'node:path'
import { flushReports } from '../src/reporter'
import type { VelarConfig } from '../src/config'

/** For a hook that is called in the process of the test: writes into the queue, starts nothing. */
export const noSender = (): void => {}

/** Sends what the hooks have queued in a project, as send-reports.ts does. */
export function sendQueued(project: string, config: Pick<VelarConfig, 'token' | 'orgId' | 'apiBaseUrl'>, fetchImpl: typeof fetch): Promise<boolean> {
  return flushReports(path.join(project, '.velar'), { apiBaseUrl: 'https://api.test', ...config }, fetchImpl, Date.now() + 10_000)
}
