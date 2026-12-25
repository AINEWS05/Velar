import fs from 'node:fs'
import path from 'node:path'
import { spawnCommandSync, type SpawnFn } from '../safe-spawn'

export type { SpawnFn }

/**
 * Thin wrapper that launches the real `claude` CLI as a child process.
 * Phase 1 does no cloud reporting here — this command only checks that
 * `velar init` has run, then hands control straight to `claude`.
 */
export function runClaudeCommand(
  args: string[],
  cwd: string = process.cwd(),
  spawn: SpawnFn = spawnCommandSync,
): number {
  const settingsPath = path.join(cwd, '.claude', 'settings.json')
  if (!fs.existsSync(settingsPath)) {
    console.error('✖ Velar is not initialized in this project. Run `velar init` first.')
    return 1
  }

  // No shell: args go through as an array. On Windows `claude` is usually an
  // npm `.cmd` shim, which spawnCommandSync resolves to the real claude.exe
  // (or refuses) instead of letting cmd.exe re-parse user-supplied args.
  const result = spawn('claude', args, { stdio: 'inherit', cwd })

  const err = result.error as NodeJS.ErrnoException | undefined
  if (err) {
    if (err.code === 'ENOENT') {
      console.error(
        '✖ `claude` command not found. Install Claude Code first: https://docs.claude.com/claude-code',
      )
    } else {
      console.error(`✖ Failed to launch claude: ${err.message}`)
    }
    return 1
  }

  return result.status ?? 1
}
