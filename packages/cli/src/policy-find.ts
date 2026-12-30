import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Policy } from './policy'

/**
 * Whether there is a velar.yaml to go by (0.8.0). Every hook asks this, and most
 * projects have none: then this small file is all that is loaded.
 */
export const POLICY_FILE = 'velar.yaml'

const MAX_LEVELS = 60

/** The folder and those above it, the nearest first. */
export function foldersUp(start: string): string[] {
  const out: string[] = []
  for (let dir = path.resolve(start); out.length < MAX_LEVELS; dir = path.dirname(dir)) {
    out.push(dir)
    if (path.dirname(dir) === dir) break
  }
  return out
}

/** Also one that cannot be read: that is to be said, not passed over. */
export function hasPolicyFile(folder: string): boolean {
  try {
    fs.lstatSync(path.join(folder, POLICY_FILE))
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EACCES'
  }
}

/**
 * The policy for work in `folder`; null = there is none, and Velar's own rules
 * are all. `home`: where the confirmed ones are noted.
 */
export async function policyFor(folder: string, home: string = os.homedir()): Promise<Policy | null> {
  if (!foldersUp(folder).some(hasPolicyFile) && !fs.existsSync(path.join(home, '.velar', 'policy-trust.jsonl'))) return null
  // First: whether what was confirmed is still there.
  ;(await import('./policy-watch')).watchPolicy(folder, home)
  return (await import('./policy')).loadPolicy(folder, { home })
}

/** The project of a Claude Code session is where it was started: `cwd` moves with every `cd`. The other agents leave the variable as they inherit it. */
export const projectOf = (host: string, cwd: string, env: NodeJS.ProcessEnv = process.env): string => (host === 'claude-code' && env.CLAUDE_PROJECT_DIR) || cwd
