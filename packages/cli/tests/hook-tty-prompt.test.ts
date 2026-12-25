import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

/**
 * Velar no longer prompts on the terminal (2026-12-25): even with a real
 * pseudo-terminal attached — where 0.4.7 asked `Allow? [y/N]` — the hook
 * must stop the operation at once, whatever is typed. (SECURITY_HARDENING
 * #16 has the history: a refused prompt could end with exit 1, 0 or a
 * SIGINT death, none of which blocks the operation.)
 *
 * Linux/macOS only: the pty comes from Python's `pty` module
 * (tests/fixtures/pty-run.py). Where that is unavailable the whole block is
 * skipped and the reason is printed, so a skip is never silent.
 */
const dist = path.resolve(__dirname, '../dist/index.js')
const ptyRun = path.resolve(__dirname, 'fixtures/pty-run.py')

function ptySkipReason(): string | null {
  if (process.platform === 'win32') return 'Windows has no pty here'
  if (!fs.existsSync(dist)) return 'dist/ is not built'
  const py = spawnSync('python3', ['-c', 'import pty, os; pid, fd = pty.fork()\nif pid == 0: os._exit(0)\nos.waitpid(pid, 0)'], { encoding: 'utf8', timeout: 10_000 })
  if (py.error || py.status !== 0) return `python3 with a working pty module is not available (${py.error?.message ?? py.stderr.trim()})`
  return null
}

const skipReason = ptySkipReason()
if (skipReason) console.warn(`[hook-tty-prompt] SKIPPED: ${skipReason}`)

interface PtyResult {
  exit: number | null
  signal: number | null
  sawPrompt: boolean
  output: string
}

function typeOnTerminal(keys: string): PtyResult {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-pty-'))
  try {
    const input = path.join(home, 'in.json')
    fs.writeFileSync(
      input,
      JSON.stringify({ session_id: 's', transcript_path: '', cwd: home, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'rm -rf ~' } }),
    )
    const env = { ...process.env, HOME: home, USERPROFILE: home }
    delete env.VELAR_HOOK_SELF_TEST
    const res = spawnSync('python3', [ptyRun, input, Buffer.from(keys).toString('hex'), 'Allow?', process.execPath, dist, 'hook', 'pre-tool-use'], {
      cwd: home,
      env,
      encoding: 'utf8',
      timeout: 45_000,
    })
    if (res.status !== 0) throw new Error(`pty-run failed: ${res.error?.message ?? res.stderr}`)
    return JSON.parse(res.stdout.trim().split('\n').pop()!)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
}

describe.skipIf(skipReason !== null)('a critical operation with a terminal attached (dist)', () => {
  for (const [key, keys] of [['y', 'y\r'], ['Enter', '\r'], ['Ctrl+D (EOF)', '\x04']]) {
    it(`typing ${key} changes nothing: no prompt, exit 2`, { timeout: 60_000 }, () => {
      const r = typeOnTerminal(keys)
      expect(r.sawPrompt, r.output).toBe(false)
      expect({ exit: r.exit, signal: r.signal }, r.output).toEqual({ exit: 2, signal: null })
      expect(r.output).toMatch(/Velar blocked this operation \(rm-rf-risky-path\)/)
      expect(r.output).not.toMatch(/y\/N|approved|at .*\(node:/)
    })
  }
})
