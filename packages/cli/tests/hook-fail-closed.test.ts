import { describe, it, expect } from 'vitest'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { installHookFailClosed, failClosedSignals, HOOK_DENY_EXIT_CODE, whenTimeIsUp } from '../src/hook-fail-closed'
import { isHookInvocation } from '../src/index'

/**
 * SECURITY_HARDENING #16 (2026-12-13): a gating hook must end on exit 2
 * (the only code Claude Code / Codex / Cursor treat as "block") unless it
 * explicitly decided to allow. Exit 1, a signal, or a process that just ends
 * used to let the operation through.
 */

class FakeProcess extends EventEmitter {
  exitCode: number | string | null | undefined = undefined
  platform: NodeJS.Platform
  exits: number[] = []
  constructor(platform: NodeJS.Platform = 'linux') {
    super()
    this.platform = platform
  }
  exit(code?: number) {
    this.exits.push(code ?? -1)
    this.exitCode = code
  }
}

function setup(platform: NodeJS.Platform = 'linux') {
  const proc = new FakeProcess(platform)
  const messages: string[] = []
  const guard = installHookFailClosed(proc, (m) => messages.push(m))
  return { proc, guard, messages }
}

describe('the time is up', () => {
  it('notes it once and denies; not after a decision, and a note that fails changes nothing', () => {
    let noted = 0
    whenTimeIsUp(() => {
      noted++
      throw new Error('the disk is full')
    })
    const decided = setup()
    decided.guard.settle(0)
    decided.guard.stop('too late')
    expect([noted, decided.proc.exitCode, decided.proc.exits]).toEqual([0, 0, []])
    const { proc, guard, messages } = setup()
    guard.stop('too late')
    guard.stop('too late')
    expect([noted, proc.exits, messages]).toEqual([1, [HOOK_DENY_EXIT_CODE], ['⚠ too late\n']])
    whenTimeIsUp(() => {})
  })
})

describe('installHookFailClosed with emitDeny (Codex)', () => {
  function setupCodex(ok = true) {
    const proc = new FakeProcess('linux')
    const reasons: string[] = []
    const guard = installHookFailClosed(proc, () => {}, { emitDeny: (r) => (reasons.push(r), ok) })
    return { proc, guard, reasons }
  }

  it('an allow writes no deny and exits 0', () => {
    const { proc, guard, reasons } = setupCodex()
    guard.settle(0)
    proc.emit('exit')
    expect(proc.exitCode).toBe(0)
    expect(reasons).toHaveLength(0)
  })

  it('a crash writes the deny and exits 0', () => {
    const { proc, reasons } = setupCodex()
    proc.emit('uncaughtException', new Error('boom'))
    expect(proc.exits).toEqual([0])
    expect(reasons[0]).toMatch(/crashed/)
  })

  it('a decision that never arrives writes the deny and exits 0', () => {
    const { proc, reasons } = setupCodex()
    proc.emit('exit')
    expect(proc.exitCode).toBe(0)
    expect(reasons[0]).toMatch(/ended before reaching a decision/)
  })

  it('a non-zero decision (crash in main) writes the deny and exits 0', () => {
    const { proc, guard, reasons } = setupCodex()
    guard.settle(2)
    expect(proc.exitCode).toBe(0)
    expect(reasons).toHaveLength(1)
  })

  it('when stdout cannot be written, it stays exit 2', () => {
    const { proc } = setupCodex(false)
    proc.emit('SIGTERM')
    expect(proc.exits).toEqual([2])
  })
})

describe('installHookFailClosed (fake process)', () => {
  it('starts as a deny before anything has been decided', () => {
    const { proc } = setup()
    expect(proc.exitCode).toBe(HOOK_DENY_EXIT_CODE)
  })

  it('only an explicit decision of 0 allows', () => {
    const { proc, guard } = setup()
    guard.settle(0)
    proc.emit('exit')
    expect(proc.exitCode).toBe(0)
  })

  it('any other decision (including exit 1, a non-blocking error to Claude Code) ends as 2', () => {
    for (const code of [1, 2, 3, 127]) {
      const { proc, guard } = setup()
      guard.settle(code)
      proc.emit('exit')
      expect(proc.exitCode).toBe(2)
    }
  })

  it('an uncaught exception denies — even after an allow was decided', () => {
    const { proc, guard, messages } = setup()
    guard.settle(0)
    proc.emit('uncaughtException', new Error('ERR_STREAM_DESTROYED'))
    expect(proc.exits).toEqual([2])
    expect(proc.exitCode).toBe(2)
    expect(messages.join('')).toMatch(/blocking by default/)
    expect(messages.join('')).toMatch(/ERR_STREAM_DESTROYED/)
  })

  it('an unhandled rejection denies', () => {
    const { proc, messages } = setup()
    proc.emit('unhandledRejection', 'nope')
    expect(proc.exits).toEqual([2])
    expect(messages.join('')).toMatch(/blocking by default/)
  })

  it.each(['SIGINT', 'SIGTERM', 'SIGHUP'])('%s denies (POSIX)', (sig) => {
    const { proc, messages } = setup('linux')
    proc.emit(sig)
    expect(proc.exits).toEqual([2])
    expect(messages.join('')).toContain(sig)
  })

  it.each(['SIGINT', 'SIGBREAK', 'SIGHUP'])('%s denies (Windows)', (sig) => {
    const { proc } = setup('win32')
    proc.emit(sig)
    expect(proc.exits).toEqual([2])
  })

  it('listens to the signals each platform can deliver', () => {
    expect(failClosedSignals('linux')).toEqual(['SIGINT', 'SIGTERM', 'SIGHUP'])
    expect(failClosedSignals('darwin')).toEqual(['SIGINT', 'SIGTERM', 'SIGHUP'])
    expect(failClosedSignals('win32')).toEqual(['SIGINT', 'SIGBREAK', 'SIGHUP'])
  })

  it('a decision that never arrives (process just ends) denies, with a warning', () => {
    const { proc, messages } = setup()
    proc.emit('exit')
    expect(proc.exitCode).toBe(2)
    expect(messages.join('')).toMatch(/ended before reaching a decision/)
  })

  it('a decision arriving after a crash cannot lower the exit code', () => {
    const { proc, guard } = setup()
    proc.emit('uncaughtException', new Error('x'))
    guard.settle(0)
    expect(proc.exitCode).toBe(2)
  })

  it('only gating hooks are guarded', () => {
    expect(isHookInvocation(['hook', 'pre-tool-use'])).toBe(true)
    expect(isHookInvocation(['hook', 'codex-pre-tool-use'])).toBe(true)
    expect(isHookInvocation(['hook', 'cursor', 'beforeShellExecution'])).toBe(true)
    expect(isHookInvocation(['hook', 'post-tool-use'])).toBe(false)
    expect(isHookInvocation(['init'])).toBe(false)
  })
})

// The same guarantees against the BUILT CLI, the way the agents start it.
// The fault is injected with `node -r <preload>`, which runs before the CLI
// installs its guard; timers it schedules fire after.
const dist = path.resolve(__dirname, '../dist/index.js')

const HOOKS: { name: string; args: string[]; safe: string; critical: string }[] = [
  {
    name: 'pre-tool-use',
    args: ['hook', 'pre-tool-use'],
    safe: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' } }),
    critical: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'rm -rf ~' } }),
  },
  {
    name: 'codex-pre-tool-use',
    args: ['hook', 'codex-pre-tool-use'],
    safe: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' } }),
    critical: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'rm -rf ~' } }),
  },
  {
    name: 'cursor beforeShellExecution',
    args: ['hook', 'cursor', 'beforeShellExecution'],
    safe: JSON.stringify({ hook_event_name: 'beforeShellExecution', command: 'ls' }),
    critical: JSON.stringify({ hook_event_name: 'beforeShellExecution', command: 'rm -rf ~' }),
  },
]

/**
 * A deny as each host reads it: exit 2 for Claude Code and Cursor; for Codex,
 * JSON permissionDecision "deny" on stdout and exit 0 (codex-deny.ts,
 * fix/codex-deny-protocol).
 */
function expectDenied(hookName: string, res: { status: number | null; stdout: string; stderr: string }) {
  if (hookName === 'codex-pre-tool-use') {
    expect(res.status, res.stderr).toBe(0)
    const lines = String(res.stdout).trim().split('\n').filter(Boolean)
    expect(lines, res.stderr).toHaveLength(1)
    expect(JSON.parse(lines[0]).hookSpecificOutput.permissionDecision).toBe('deny')
  } else {
    expect(res.status, res.stderr).toBe(2)
  }
}

describe.skipIf(!fs.existsSync(dist))('hook process exit codes (dist)', () => {
  function run(args: string[], input: string, preload?: string) {
    const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-failclosed-'))
    try {
      const pre: string[] = []
      if (preload) {
        const p = path.join(proj, 'preload.cjs')
        fs.writeFileSync(p, preload)
        pre.push('-r', p)
      }
      const res = spawnSync(process.execPath, [...pre, dist, ...args], {
        input,
        cwd: proj,
        encoding: 'utf8',
        timeout: 20_000,
        env: { ...process.env, HOME: proj, USERPROFILE: proj },
      })
      return res
    } finally {
      fs.rmSync(proj, { recursive: true, force: true })
    }
  }

  for (const hook of HOOKS) {
    describe(hook.name, () => {
      it('control: a safe operation is allowed (0, nothing on stdout)', () => {
        const res = run(hook.args, hook.safe)
        expect(res.status).toBe(0)
        if (hook.name === 'codex-pre-tool-use') expect(res.stdout).toBe('')
      })

      it('an uncaught exception denies (2), even for a safe operation', () => {
        const res = run(hook.args, hook.safe, `setTimeout(() => { throw new Error('injected crash') }, 0)\n`)
        expectDenied(hook.name, res)
        expect(res.stderr).toMatch(/blocking by default/)
      })

      it('an unhandled rejection denies (2)', () => {
        const res = run(hook.args, hook.safe, `setTimeout(() => { Promise.reject(new Error('injected rejection')) }, 0)\n`)
        expectDenied(hook.name, res)
        expect(res.stderr).toMatch(/blocking by default/)
      })

      it('a decision that never arrives (stdin never ends, nothing keeps the process alive) denies (2)', () => {
        const preload =
          `const { Readable } = require('node:stream');\n` +
          `const never = new Readable({ read() {} });\n` +
          `Object.defineProperty(process, 'stdin', { get: () => never });\n`
        const res = run(hook.args, hook.safe, preload)
        expectDenied(hook.name, res)
        expect(res.stderr).toMatch(/ended before reaching a decision/)
      })
    })
  }

  it('Codex: a critical operation is denied as JSON on stdout + exit 0, for Bash too', () => {
    const res = run(HOOKS[1].args, HOOKS[1].critical)
    expectDenied('codex-pre-tool-use', res)
    expect(res.stderr).toMatch(/Velar blocked this operation/)
  })

  // Windows has no SIGTERM/SIGINT delivery to a child via kill() (it is
  // TerminateProcess), so this half is POSIX-only.
  describe.skipIf(process.platform === 'win32')('signals (POSIX)', () => {
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
      it(`${sig} while the hook is waiting denies (2) instead of dying by the signal`, async () => {
        const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-failclosed-'))
        try {
          const child = spawn(process.execPath, [dist, 'hook', 'pre-tool-use'], {
            cwd: proj,
            env: { ...process.env, HOME: proj, USERPROFILE: proj },
            stdio: ['pipe', 'ignore', 'pipe'],
          })
          let stderr = ''
          child.stderr.on('data', (d) => (stderr += d))
          // stdin stays open: the hook is still waiting for its payload.
          await new Promise((r) => setTimeout(r, 800))
          child.kill(sig)
          const [code, signal] = await new Promise<[number | null, string | null]>((r) => child.on('exit', (c, s) => r([c, s])))
          expect({ code, signal }, stderr).toEqual({ code: 2, signal: null })
          expect(stderr).toContain(sig)
        } finally {
          fs.rmSync(proj, { recursive: true, force: true })
        }
      })
    }
  })
})
