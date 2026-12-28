import path from 'node:path'
import { statusLevel } from '../agent-status'
import { runDoctor } from '../doctor'
import { loadConfig, resolveApiBaseUrl } from '../config'
import { recordLifecycleMilestone } from '../lifecycle'

const ICON = { pass: '✔', warn: '⚠', fail: '✖' } as const

export async function doctorCommand(cwd: string = process.cwd()): Promise<number> {
  const result = await runDoctor(cwd)

  // The four agents first, a line each; what stands behind them follows.
  for (const agent of result.agents) console.log(`${agent.state === 'absent' ? '－' : ICON[statusLevel(agent)]} ${agent.line}`)
  console.log('')
  for (const check of result.checks) {
    console.log(`${ICON[check.level]} ${check.message}`)
  }
  console.log('')
  console.log(result.ok ? '✔ Velar doctor: all checks passed.' : '✖ Velar doctor: one or more checks failed — see above.')

  if (result.ok) {
    const config = loadConfig()
    await recordLifecycleMilestone(
      path.join(cwd, '.velar'),
      'doctor_pass',
      { tenantId: config?.orgId, projectName: path.basename(cwd) },
      config ? { reporterConfig: { apiBaseUrl: resolveApiBaseUrl(config), token: config.token, orgId: config.orgId } } : {},
    )
  }

  return result.ok ? 0 : 1
}
