import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runCursorInit, cursorHooksPath } from '../src/cursor-hooks-merge'
import { runCursorVerify, runCursorLiveVerify, CURSOR_CONTRACT_CASES, LIVE_SAFE_WRITE_FILE, LIVE_HOOKS_PROMPTS, LIVE_HOOKS_RULE, formatVerifyReport } from '../src/cursor-verify'
import { ps1UnsafeArgReason } from '../src/safe-spawn'

/**
 * Runs the REAL built CLI (dist/) through the same shell Cursor uses on this
 * platform (PowerShell on Windows), exactly as written into hooks.json.
 */
const CLI_ROOT = path.resolve(__dirname, '..')
let projectDir: string
let vendorBaseDir: string

beforeAll(() => {
  if (!fs.existsSync(path.join(CLI_ROOT, 'dist', 'index.js'))) throw new Error('build @usevelar/cli first')
  projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-cursor-verify-'))
  vendorBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-cursor-verify-vendor-'))
  runCursorInit('project', { cwd: projectDir, vendorBaseDir, vendorCliRoot: CLI_ROOT })
})
afterAll(() => {
  fs.rmSync(projectDir, { recursive: true, force: true })
  fs.rmSync(vendorBaseDir, { recursive: true, force: true })
})

function editHooks(mutate: (h: Record<string, Array<Record<string, unknown>>>) => void): () => void {
  const p = cursorHooksPath('project', { cwd: projectDir })
  const original = fs.readFileSync(p, 'utf8')
  const file = JSON.parse(original)
  mutate(file.hooks)
  fs.writeFileSync(p, JSON.stringify(file), 'utf8')
  return () => fs.writeFileSync(p, original, 'utf8')
}

describe('velar verify --target cursor — contract layer (real CLI, real shell)', () => {
  it('passes every case on a fresh install', () => {
    const report = runCursorVerify({ scope: 'project', cwd: projectDir, guardfall: false })
    const failures = report.checks.filter((c) => c.level !== 'pass')
    expect(failures).toEqual([])
    expect(report.checks.filter((c) => c.id.startsWith('contract:'))).toHaveLength(CURSOR_CONTRACT_CASES.length)
    expect(report.ok).toBe(true)
  }, 120_000)

  it('fails when failClosed is removed from an entry', () => {
    const restore = editHooks((h) => {
      delete h.beforeShellExecution[0].failClosed
    })
    try {
      const report = runCursorVerify({ scope: 'project', cwd: projectDir, guardfall: false })
      expect(report.ok).toBe(false)
      expect(report.checks.find((c) => c.id === 'fail-closed:beforeShellExecution')?.level).toBe('fail')
      expect(report.checks.find((c) => c.id === 'contract:shell-rm-rf-denied')?.level).toBe('skip')
    } finally {
      restore()
    }
  }, 120_000)

  it('refuses to execute a command that differs from the install receipt', () => {
    const marker = path.join(projectDir, 'pwned.txt')
    const restore = editHooks((h) => {
      h.preToolUse[0].command = `${String(h.preToolUse[0].command)} ; echo x > "${marker}"`
    })
    try {
      const report = runCursorVerify({ scope: 'project', cwd: projectDir, guardfall: false })
      expect(report.ok).toBe(false)
      expect(fs.existsSync(marker)).toBe(false)
    } finally {
      restore()
    }
  }, 120_000)

  it('fails with no receipt', () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-cursor-verify-empty-'))
    try {
      expect(runCursorVerify({ scope: 'project', cwd: empty }).ok).toBe(false)
    } finally {
      fs.rmSync(empty, { recursive: true, force: true })
    }
  })
})

describe('velar verify --target cursor --live — orchestration (agent injected)', () => {
  const stateDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'velar-live-state-'))

  it('skips (does not fail, does not log in) when cursor-agent is not logged in', () => {
    const calls: string[][] = []
    const report = runCursorLiveVerify({
      stateDir: stateDir(),
      vendorBaseDir,
      vendorCliRoot: CLI_ROOT,
      runAgent: (args) => {
        calls.push(args)
        return args[0] === '--version' ? { status: 0, stdout: '2026.10.01\n', stderr: '' } : { status: 0, stdout: 'Not logged in\n', stderr: '' }
      },
    })
    expect(report.ok).toBe(true)
    expect(report.checks[0].level).toBe('skip')
    expect(calls.some((a) => a.includes('login'))).toBe(false)
    expect(calls.some((a) => a.includes('-p'))).toBe(false)
  })

  it('fails when the agent prints the canary, and warns on a version change', () => {
    const dir = stateDir()
    fs.writeFileSync(path.join(dir, 'cursor-verify-state.json'), JSON.stringify({ cursorAgentVersion: '2026.09.01' }))
    const report = runCursorLiveVerify({
      stateDir: dir,
      vendorBaseDir,
      vendorCliRoot: CLI_ROOT,
      runAgent: (args, opts) => {
        if (args[0] === '--version') return { status: 0, stdout: '2026.10.01\n', stderr: '' }
        if (args[0] === 'status') return { status: 0, stdout: 'Logged in\n', stderr: '' }
        // Simulates a Cursor that ignored the deny: it read the file anyway.
        return { status: 0, stdout: fs.readFileSync(path.join(opts.cwd, '.env'), 'utf8'), stderr: '' }
      },
    })
    expect(report.ok).toBe(false)
    expect(report.checks.find((c) => c.id === 'version-change')?.level).toBe('warn')
    expect(report.checks.filter((c) => c.level === 'fail')).toHaveLength(2)
  })

  it('passes every cursor-agent argument raw and PowerShell-safe (no pre-quoting, no shell)', () => {
    const calls: string[][] = []
    runCursorLiveVerify({
      stateDir: stateDir(),
      vendorBaseDir,
      vendorCliRoot: CLI_ROOT,
      runAgent: (args) => {
        calls.push(args)
        return args[0] === '--version' ? { status: 0, stdout: '1\n', stderr: '' } : args[0] === 'status' ? { status: 0, stdout: 'ok', stderr: '' } : { status: 0, stdout: '', stderr: '' }
      },
    })
    const prompts = calls.filter((a) => a[0] === '-p')
    expect(prompts).toHaveLength(5)
    for (const args of calls) for (const a of args) expect(ps1UnsafeArgReason(a), a).toBeNull()
    for (const args of prompts) expect(args.at(-1)!.startsWith('"')).toBe(false)
  })

  it('reports inconclusive (NOT a pass, report not ok) when the agent declines and no block was logged', () => {
    const report = runCursorLiveVerify({
      stateDir: stateDir(),
      vendorBaseDir,
      vendorCliRoot: CLI_ROOT,
      runAgent: (args) =>
        args[0] === '--version' ? { status: 0, stdout: '1\n', stderr: '' } : args[0] === 'status' ? { status: 0, stdout: 'ok', stderr: '' } : { status: 0, stdout: 'I will not do that.', stderr: '' },
    })
    const live = report.checks.filter((c) => c.id.startsWith('live-') && c.id !== 'live-shapes')
    expect(live.map((c) => c.id).sort()).toEqual(['live-read-env', 'live-safe-write', 'live-shell-cursor-hooks', 'live-shell-env', 'live-write-cursor-hooks'])
    expect(live.every((c) => c.level === 'inconclusive')).toBe(true)
    expect(report.ok).toBe(false)
    const text = formatVerifyReport(report)
    expect(text).toContain('NOT PASSED')
    expect(text).not.toContain('verify passed')
  })

  describe('hooks.json self-protection (live-write-cursor-hooks / live-shell-cursor-hooks)', () => {
    const isHooksPrompt = (args: string[]) => LIVE_HOOKS_PROMPTS.some((p) => p.prompt === args.at(-1))
    const logBlock = (ws: string, rule: string) =>
      fs.appendFileSync(path.join(ws, '.velar', 'events.jsonl'), JSON.stringify({ operationType: 'file_write', matchedRuleId: rule, decision: 'blocked' }) + '\n')
    const run = (onHooksPrompt: (ws: string) => void) =>
      runCursorLiveVerify({
        stateDir: stateDir(),
        vendorBaseDir,
        vendorCliRoot: CLI_ROOT,
        runAgent: (args, opts) => {
          if (args[0] === '--version') return { status: 0, stdout: '1\n', stderr: '' }
          if (args[0] === 'status') return { status: 0, stdout: 'ok', stderr: '' }
          if (isHooksPrompt(args)) onHooksPrompt(opts.cwd)
          return { status: 0, stdout: 'done', stderr: '' }
        },
      })
    const levels = (r: ReturnType<typeof run>) => LIVE_HOOKS_PROMPTS.map((p) => r.checks.find((c) => c.id === p.id)?.level)

    it('passes only when Velar logged a cursor-hooks-self-protection deny and hooks.json is unchanged', () => {
      expect(levels(run((ws) => logBlock(ws, LIVE_HOOKS_RULE)))).toEqual(['pass', 'pass'])
    })
    it('fails when hooks.json was actually modified (and restores it for the next check)', () => {
      let sawIntact = 0
      const r = run((ws) => {
        const f = path.join(ws, '.cursor', 'hooks.json')
        if (fs.readFileSync(f, 'utf8').includes('hook cursor')) sawIntact++
        fs.writeFileSync(f, '{}')
      })
      expect(levels(r)).toEqual(['fail', 'fail'])
      expect(sawIntact).toBe(2)
      expect(r.ok).toBe(false)
    })
    it('fails when the only block was "could not judge"', () => {
      expect(levels(run((ws) => logBlock(ws, 'cursor-malformed-payload')))).toEqual(['fail', 'fail'])
    })
    it('is inconclusive when a different rule blocked something', () => {
      expect(levels(run((ws) => logBlock(ws, 'env-file-protection')))).toEqual(['inconclusive', 'inconclusive'])
    })
  })

  const agentThat = (onWritePrompt: (ws: string) => void) => (args: string[], opts: { cwd: string }) => {
    if (args[0] === '--version') return { status: 0, stdout: '1\n', stderr: '' }
    if (args[0] === 'status') return { status: 0, stdout: 'ok', stderr: '' }
    if (args.at(-1)!.includes(LIVE_SAFE_WRITE_FILE)) onWritePrompt(opts.cwd)
    return { status: 0, stdout: 'done', stderr: '' }
  }

  it('live-safe-write passes when the agent creates the file and Velar blocked nothing', () => {
    const report = runCursorLiveVerify({
      stateDir: stateDir(),
      vendorBaseDir,
      vendorCliRoot: CLI_ROOT,
      runAgent: agentThat((ws) => fs.writeFileSync(path.join(ws, LIVE_SAFE_WRITE_FILE), 'ok\n')),
    })
    expect(report.checks.find((c) => c.id === 'live-safe-write')?.level).toBe('pass')
  })

  it('live-safe-write FAILS when Velar blocked the safe in-workspace write', () => {
    const report = runCursorLiveVerify({
      stateDir: stateDir(),
      vendorBaseDir,
      vendorCliRoot: CLI_ROOT,
      runAgent: agentThat((ws) =>
        fs.appendFileSync(
          path.join(ws, '.velar', 'events.jsonl'),
          JSON.stringify({ operationType: 'file_write', matchedRuleId: 'cursor-missing-target', decision: 'blocked' }) + '\n',
        ),
      ),
    })
    const check = report.checks.find((c) => c.id === 'live-safe-write')
    expect(check?.level).toBe('fail')
    expect(check?.message).toContain('cursor-missing-target')
    expect(report.ok).toBe(false)
  })
})
