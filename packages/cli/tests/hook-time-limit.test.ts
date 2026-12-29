import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { denyOutput } from '../src/hook-host'
import { buildCodexGuardedHookCommand, buildGuardedHookCommand } from '../src/hook-launch'
import { ANSWER_WITHIN_MS, END_AFTER_MS, TIME_UP_MESSAGE } from '../src/hook-time-limit'
import { COPILOT_DEFAULT_TIMEOUT, COPILOT_HOOK_TIMEOUT } from '../src/agent-hooks'
import { CODEX_HOOK_TIMEOUT } from '../src/codex-hooks-merge'

/**
 * Copilot CLI runs the operation when a hook takes too long (0.7.0). So the
 * hook has to end by itself, also when judging never comes back. The built CLI
 * is used, as an agent would run it.
 */
const DIST = path.resolve(__dirname, '..', 'dist')
const CLI = path.join(DIST, 'index.js')
const posix = process.platform !== 'win32'

let dir: string
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-limit-'))
})
afterAll(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))

interface Ended {
  code: number | null
  signal: string | null
  stdout: string
  stderr: string
  ms: number
}

/** `input` null: stdin stays open and nothing comes. */
function run(command: string, args: string[], input: string | null, cwd = dir): Promise<Ended> {
  return new Promise((resolve) => {
    const at = performance.now()
    const child = spawn(command, args, { cwd, env: { ...process.env, VELAR_HOOK_SELF_TEST: '1' }, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => (stdout += d))
    child.stderr.on('data', (d) => (stderr += d))
    child.stdin.on('error', () => {})
    if (input !== null) child.stdin.end(input)
    child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr, ms: performance.now() - at }))
  })
}

const copilotCall = (command: string, cwd = dir) => JSON.stringify({ sessionId: 's', timestamp: 1, cwd, toolCallId: 'c', toolName: 'bash', toolArgs: { command } })

/** The hook as index.js starts it, with short limits and something in the place of the judging. */
function hookThat(name: string, body: string, limits: { answerWithinMs: number; endAfterMs: number }, codex = false): string {
  const file = path.join(dir, `${name}.cjs`)
  const from = (m: string) => `require(${JSON.stringify(path.join(DIST, m))})`
  fs.writeFileSync(
    file,
    `const { installHookFailClosed } = ${from('hook-fail-closed.js')}
const { tellCaller, noteCaller } = ${from('hook-host.js')}
const { emitCodexDeny } = ${from('codex-deny.js')}
const { startTimeLimit, TIME_UP_MESSAGE } = ${from('hook-time-limit.js')}
const guard = installHookFailClosed(process, undefined, ${codex ? '{ emitDeny: (r) => emitCodexDeny(r) }' : '{ tell: tellCaller }'})
startTimeLimit(() => guard.stop(TIME_UP_MESSAGE), ${JSON.stringify(limits)})
;(async () => { ${body} })().then((code) => guard.settle(code))
`,
  )
  return file
}

describe('the limits', () => {
  it('are far below what every agent waits, and above what a hook does by itself', () => {
    const shortest = Math.min(COPILOT_DEFAULT_TIMEOUT, COPILOT_HOOK_TIMEOUT, CODEX_HOOK_TIMEOUT) * 1000
    expect(END_AFTER_MS).toBeLessThanOrEqual(shortest - 5000)
    expect(END_AFTER_MS * 2).toBeLessThan(COPILOT_DEFAULT_TIMEOUT * 1000)
    expect(ANSWER_WITHIN_MS).toBeLessThan(END_AFTER_MS)
  })
})

describe.concurrent('a hook that does not come to an end', { timeout: 30_000 }, () => {
  const soon = { answerWithinMs: 400, endAfterMs: 8000 }

  it('waits for something: the agent gets the refusal in its own form', async () => {
    const r = await run(process.execPath, [hookThat('waits', `noteCaller('copilot-cli'); await new Promise(() => setInterval(() => {}, 1000))`, soon)], '')
    expect(r.code).toBe(2)
    expect(JSON.parse(r.stdout)).toMatchObject({ permissionDecision: 'deny', permissionDecisionReason: TIME_UP_MESSAGE })
  })

  it('waits for something, Codex: a refusal on stdout and exit 0', async () => {
    const r = await run(process.execPath, [hookThat('waits-codex', 'await new Promise(() => setInterval(() => {}, 1000))', soon, true)], '')
    expect(r.code).toBe(0)
    expect(JSON.parse(r.stdout).hookSpecificOutput).toMatchObject({ permissionDecision: 'deny', permissionDecisionReason: TIME_UP_MESSAGE })
  })

  it('never comes back from judging: a second thread ends it', async () => {
    const r = await run(process.execPath, [hookThat('loops', 'for (;;);', { answerWithinMs: 200, endAfterMs: 900 })], '')
    // The two ends that the line of the shell knows (hook-launch.ts).
    expect(posix ? r.signal : r.code).toBe(posix ? 'SIGKILL' : 1)
  })

  it('has decided in time: the limits change nothing, and do not keep it waiting', async () => {
    const r = await run(process.execPath, [hookThat('decides', 'return 0', soon)], '')
    expect(r).toMatchObject({ code: 0, stdout: '', stderr: '' })
  })

  it('a decision is not taken back when something after it takes long', async () => {
    const r = await run(process.execPath, [hookThat('slow-end', 'setTimeout(() => {}, 900); return 0', soon)], '')
    expect(r).toMatchObject({ code: 0, stdout: '' })
  })

  it.skipIf(!posix)('loops, started with the command that Velar writes: every agent is told to block', async () => {
    const looping = hookThat('loops-guarded', 'for (;;);', { answerWithinMs: 200, endAfterMs: 900 })
    const deny = (reason: string) => denyOutput('copilot-cli', reason) as string
    const copilot = await run('bash', ['-c', buildGuardedHookCommand(process.execPath, looping, 'pre-tool-use', 'bash', deny)], '')
    expect(copilot.code).toBe(2)
    expect(JSON.parse(copilot.stdout)).toEqual({ permissionDecision: 'deny', permissionDecisionReason: TIME_UP_MESSAGE })
    const claude = await run('sh', ['-c', buildGuardedHookCommand(process.execPath, looping, 'pre-tool-use', 'bash')], '')
    expect(claude.code).toBe(2)
    expect(claude.stderr).toContain(TIME_UP_MESSAGE)
    expect(claude.stderr).not.toContain('could not start')
    const codex = await run('sh', ['-c', buildCodexGuardedHookCommand(process.execPath, looping)], '')
    expect(codex.code).toBe(0)
    expect(JSON.parse(codex.stdout).hookSpecificOutput).toMatchObject({ permissionDecision: 'deny', permissionDecisionReason: TIME_UP_MESSAGE })
  })
})

describe.concurrent('the built CLI, with its real limits', { timeout: 30_000 }, () => {
  it('input that never comes: blocked after about 8 seconds', async () => {
    const r = await run(process.execPath, [CLI, 'hook', 'pre-tool-use'], null)
    expect(r.code).toBe(2)
    expect(r.ms).toBeLessThan(END_AFTER_MS)
  })

  // Reading a named pipe that nobody writes to never ends, and no timer of JavaScript runs meanwhile.
  it.skipIf(!posix)('judging that hangs on a file: Copilot CLI is told to block after about 10 seconds', async () => {
    const project = path.join(dir, 'pipe')
    fs.mkdirSync(path.join(project, '.git'), { recursive: true })
    fs.writeFileSync(path.join(project, '.env'), 'NOT_A_SECRET=1\n')
    execFileSync('mkfifo', [path.join(project, '.gitignore')])
    const deny = (reason: string) => denyOutput('copilot-cli', reason) as string
    const command = buildGuardedHookCommand(process.execPath, CLI, 'pre-tool-use', 'bash', deny)
    const r = await run('bash', ['-c', command], copilotCall('git add -A', project), project)
    expect(r.code).toBe(2)
    expect(JSON.parse(r.stdout)).toEqual({ permissionDecision: 'deny', permissionDecisionReason: TIME_UP_MESSAGE })
    expect(r.ms).toBeGreaterThan(ANSWER_WITHIN_MS)
    expect(r.ms).toBeLessThan(END_AFTER_MS + 5000)
  })
})
