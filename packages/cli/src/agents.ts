import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getAdapterCapability, type AdapterId, type AdapterStatus } from '@usevelar/shared'
import { parseClaudeCodeVersion } from './claude-code-version'
import { parseCodexVersion } from './codex-version'
import { isRunnableFile } from './hook-launch'
import { planWindowsLaunch, spawnCommand } from './safe-spawn'

/**
 * The four agents that `velar init` sets up by itself and `velar doctor` has a
 * line for (0.7.0). Whether one is supported is in the capability manifest
 * only (@usevelar/shared); nothing here says it again.
 */
export type AgentId = Exclude<AdapterId, 'cursor'>

export interface Agent {
  id: AgentId
  label: string
  /** The program, as one types it. */
  command: string
  /** Its name in `.velar/events.jsonl` (hook-host.ts). */
  logName: string
  /** What `<command> --version` prints → the version. */
  parseVersion: (output: string) => string | null
}

const versionAfter = (name: RegExp) => (output: string): string | null => new RegExp(String.raw`^\s*${name.source}\s+v?(\d+\.\d+\.\d+)`, 'im').exec(output)?.[1] ?? null

export const AGENTS: readonly Agent[] = [
  { id: 'claude-code', label: 'Claude Code', command: 'claude', logName: 'claude-code', parseVersion: parseClaudeCodeVersion },
  { id: 'codex', label: 'Codex CLI', command: 'codex', logName: 'codex', parseVersion: parseCodexVersion },
  { id: 'copilot', label: 'GitHub Copilot CLI', command: 'copilot', logName: 'copilot-cli', parseVersion: versionAfter(/GitHub Copilot CLI/) },
  { id: 'grok-build', label: 'Grok Build', command: 'grok', logName: 'grok-build', parseVersion: versionAfter(/grok/) },
]

export const agentById = (id: AgentId): Agent => AGENTS.find((a) => a.id === id) as Agent
export const statusOf = (id: AgentId): AdapterStatus => getAdapterCapability(id).status

/** Where the program is, looked up as the shell would; null when it is not on PATH. Runs nothing. */
export function findProgram(command: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
  if (platform === 'win32') {
    const plan = planWindowsLaunch(command, [], env)
    return plan.ok ? plan.file : null
  }
  const home = env.HOME || os.homedir()
  // Claude Code and Grok Build install themselves into ~/.local/bin, which a shell that is not a login shell may not have.
  const folders = [...(env.PATH ?? '').split(':'), path.join(home, '.local', 'bin')]
  return folders.filter((d) => path.isAbsolute(d)).map((d) => path.join(d, command)).find((f) => isRunnableFile(f, platform)) ?? null
}

/**
 * The agents of this machine. Claude Code also runs from an editor or the
 * desktop app, without a program on PATH; then its folder in the home shows it.
 */
export function findAgents(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): AgentId[] {
  const home = (platform === 'win32' ? env.USERPROFILE : env.HOME) || os.homedir()
  return AGENTS.filter((a) => findProgram(a.command, env, platform) !== null || (a.id === 'claude-code' && fs.existsSync(path.join(home, '.claude')))).map((a) => a.id)
}

/** `<command> --version`, never through a shell. null = not there, failed, or printed something else. */
export function readVersion(agent: Agent, timeoutMs = 10_000): Promise<string | null> {
  return new Promise((resolve) => {
    const program = process.platform === 'win32' ? agent.command : findProgram(agent.command)
    const child = program === null ? null : spawnCommand(program, ['--version'], { stdio: ['ignore', 'pipe', 'ignore'] })
    if (!child || !child.stdout) return resolve(null)
    let out = ''
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs)
    child.stdout.on('data', (d) => (out += d))
    child.on('error', () => (clearTimeout(timer), resolve(null)))
    child.on('close', (code) => (clearTimeout(timer), resolve(code === 0 ? agent.parseVersion(out) : null)))
  })
}
