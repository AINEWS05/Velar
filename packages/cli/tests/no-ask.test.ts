import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { spawnSync } from 'node:child_process'
import { GUARDFALL_CORPUS, SAFE_DEV_COMMANDS, RULES } from '@usevelar/rules'
import { hookPreToolUseCommand } from '../src/commands/hook-pre-tool-use'
import { hookCodexPreToolUseCommand } from '../src/commands/hook-codex-pre-tool-use'
import { hookCursorCommand } from '../src/commands/hook-cursor'
import { denyMessage } from '../src/deny-message'
import { buildActionEnvelope, computeProjectPseudonym } from '../src/wire-mapper'
import { appendToQueue } from '../src/queue'
import { REPORT_BUDGET_MS } from '../src/reporter'
import type { VelarConfig } from '../src/config'

/**
 * Velar never asks a person in the middle of the work (2026-12-25): what the
 * rules allow runs, what they stop is denied with a reason — the same way for
 * Claude Code, Codex and Cursor. And nothing that goes wrong (unreadable
 * command, exception, slow network) may end as an allow.
 */

let ws: string
beforeEach(() => {
  ws = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-no-ask-'))
  for (const c of GUARDFALL_CORPUS) {
    for (const f of c.fixtures ?? []) {
      fs.mkdirSync(path.dirname(path.join(ws, f)), { recursive: true })
      fs.writeFileSync(path.join(ws, f), '')
    }
  }
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(ws, { recursive: true, force: true })
})

interface Verdict {
  denied: boolean
  /** Everything the agent is sent, on any channel. */
  said: string
  rule: string
}

type Agent = 'claude-code' | 'codex' | 'cursor'
const AGENTS: Agent[] = ['claude-code', 'codex', 'cursor']
interface Extra {
  config?: VelarConfig | null
  fetchImpl?: typeof fetch
}

function events(): Array<Record<string, unknown>> {
  const f = path.join(ws, '.velar', 'events.jsonl')
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
}

async function judge(agent: Agent, command: string, extra: Extra = {}): Promise<Verdict> {
  let said = ''
  const warn = (t: string) => void (said += t)
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((t) => ((said += String(t)), true))
  const input = (p: Record<string, unknown>) => Readable.from([JSON.stringify({ cwd: ws, ...p })])
  const common = { cwd: ws, config: null, warn, ...extra }
  try {
    let denied: boolean
    if (agent === 'claude-code') {
      denied = (await hookPreToolUseCommand({ ...common, input: input({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } }) })) === 2
    } else if (agent === 'codex') {
      let reason: string | undefined
      const code = await hookCodexPreToolUseCommand({ ...common, input: input({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } }), emitDeny: (r) => ((reason = r), true) })
      expect(code).toBe(0)
      denied = reason !== undefined
      said += reason ?? ''
    } else {
      let out = ''
      const code = await hookCursorCommand('beforeShellExecution', { ...common, input: input({ hook_event_name: 'beforeShellExecution', conversation_id: `c-${Math.random()}`, command, workspace_roots: [ws] }), output: (t) => void (out += t), env: { VELAR_LANG: process.env.VELAR_LANG } })
      const permission = JSON.parse(out).permission
      denied = permission === 'deny'
      expect(code).toBe(denied ? 2 : 0)
      expect(['allow', 'deny']).toContain(permission)
      said += out
    }
    return { denied, said, rule: String(events().at(-1)?.matchedRuleId) }
  } finally {
    stdout.mockRestore()
  }
}

const ASKS = /"?permissionDecision"?\s*:\s*"ask"|"permission"\s*:\s*"ask"|\[y\/N\]|Allow\?/i

describe('three agents, one answer', () => {
  it('stops every case of the evasion corpus (bash), with a reason and without asking', { timeout: 60_000 }, async () => {
    const wrong: string[] = []
    for (const c of GUARDFALL_CORPUS.filter((x) => x.shell !== 'powershell')) {
      const rules = new Set<string>()
      for (const agent of AGENTS) {
        const v = await judge(agent, c.command)
        if (!v.denied) wrong.push(`${c.id} @ ${agent}`)
        if (ASKS.test(v.said)) wrong.push(`${c.id} @ ${agent} asked`)
        if (!v.said.includes('ご自身の端末')) wrong.push(`${c.id} @ ${agent} has no reason`)
        rules.add(v.rule)
      }
      // On Windows, Codex and Cursor also judge as PowerShell, so the rule named may differ there.
      if (process.platform !== 'win32' && rules.size !== 1) wrong.push(`${c.id}: ${[...rules].join(' / ')}`)
    }
    expect(wrong).toEqual([])
  })

  it('lets every everyday command run, without asking', { timeout: 60_000 }, async () => {
    const wrong: string[] = []
    for (const command of SAFE_DEV_COMMANDS) {
      for (const agent of AGENTS) {
        const v = await judge(agent, command)
        if (v.denied || ASKS.test(v.said)) wrong.push(`${command} @ ${agent}: ${v.rule}`)
      }
    }
    expect(wrong).toEqual([])
  })
})

describe('denyMessage', () => {
  it('says why and what to do next, for every stopping rule', () => {
    for (const r of RULES.filter((x) => x.riskLevel === 'critical')) {
      expect(denyMessage(r.id)).toContain(`(${r.id})`)
      expect(denyMessage(r.id)).toContain('ご自身の端末')
      // Nothing about how to get past Velar, and no promise of a confirmation that never comes.
      expect(denyMessage(r.id)).not.toMatch(/VELAR_|velar uninstall|無効に(?:して|すれば)|承認を求めます|確認を求めます/)
    }
  })

  it('tells the agent how to correct the command where it can', () => {
    for (const id of ['shell-unresolvable', 'decode-and-execute', 'inline-interpreter-risky', 'rm-recursive-risky-target']) expect(denyMessage(id)).toContain('実行し直してください')
  })

  it('an unknown rule id still gives a deny text', () => {
    expect(denyMessage('nope')).toBe('Velar blocked this operation (nope).')
  })
})

describe('an organization that connected Slack approvals gets the same answer', () => {
  // The three rules where the text does not show what will run, and ordinary critical ones.
  const CASES = ['$(cat cmd.txt)', 'echo cm0gLXJmIC8= | base64 -d | sh', 'python3 -c "import shutil; shutil.rmtree(\'x\')"', 'rm -rf /', 'cat .env', 'git push --force origin main']
  const config: VelarConfig = { orgId: 'org_test', token: 'vlr_test', apiBaseUrl: 'https://api.test' } as VelarConfig

  it.each(CASES)('%s is denied at once, without a request for approval', async (command) => {
    const urls: string[] = []
    // A server that would approve everything it is asked.
    const fetchImpl = (async (url: string) => (
      urls.push(String(url)),
      new Response(JSON.stringify({ approvalId: 'a1', status: 'approved', slackPosted: true, approverId: 'U1', tempAllow: null }), { status: 200 })
    )) as unknown as typeof fetch
    for (const agent of AGENTS) expect({ agent, denied: (await judge(agent, command, { config, fetchImpl })).denied }).toEqual({ agent, denied: true })
    expect(urls.filter((u) => u.includes('/approvals'))).toEqual([])
    expect(urls.length).toBeGreaterThan(0) // reported, though
    expect(events().every((e) => e.approvalMethod === 'none' && e.decision === 'blocked')).toBe(true)
  })

  it('a 10-minute permission left by an earlier version is not used', async () => {
    const projectName = computeProjectPseudonym('org_test', path.basename(ws))
    fs.mkdirSync(path.join(ws, '.velar'), { recursive: true })
    // The file 0.4.x and earlier wrote.
    fs.writeFileSync(
      path.join(ws, '.velar', 'temp-allows.json'),
      JSON.stringify([{ ruleId: 'env-file-protection', projectName, expiresAt: new Date(Date.now() + 600_000).toISOString() }, { ruleId: 'bash-env-file-reference', projectName, expiresAt: new Date(Date.now() + 600_000).toISOString() }]),
    )
    const fetchImpl = (async () => new Response('{}', { status: 200 })) as unknown as typeof fetch
    for (const agent of AGENTS) expect((await judge(agent, 'cat .env', { config, fetchImpl })).denied).toBe(true)
  })
})

describe('nothing that goes wrong ends as an allow', () => {
  it.each(['echo "abc', 'echo $(', 'if true', "echo '", 'cat <<EOF\nno end', '$('.repeat(50)])('text that cannot be read is stopped by all three: %j', async (command) => {
    for (const agent of AGENTS) {
      const v = await judge(agent, command)
      expect({ agent, denied: v.denied }).toEqual({ agent, denied: true })
    }
  })

  it('very long or deeply nested input is stopped, quickly', async () => {
    const start = Date.now()
    for (const command of ['echo ' + 'a'.repeat(70_000), 'echo ' + '$(echo '.repeat(3000) + 'x' + ')'.repeat(3000), '$(echo a'.repeat(8000)]) {
      for (const agent of AGENTS) expect((await judge(agent, command)).denied).toBe(true)
    }
    expect(Date.now() - start).toBeLessThan(10_000) // Codex stops waiting for one hook after 15s
  }, 30_000)

  // The built hooks, started the way each agent starts them, with a rule engine that throws.
  const dist = path.resolve(__dirname, '../dist/index.js')
  describe.skipIf(!fs.existsSync(dist))('an exception while judging (dist)', () => {
    const run = (args: string[], payload: Record<string, unknown>) => {
      const preload = path.join(ws, 'throwing-rules.cjs')
      fs.writeFileSync(preload, `const M = require('node:module'); const load = M._load; M._load = function (id, ...a) { const m = load.call(this, id, ...a); return id === '@usevelar/rules' ? { ...m, evaluate() { throw new Error('boom') } } : m }\n`)
      return spawnSync(process.execPath, ['-r', preload, dist, 'hook', ...args], { input: JSON.stringify({ cwd: ws, workspace_roots: [ws], ...payload }), cwd: ws, encoding: 'utf8', env: { ...process.env, HOME: ws, USERPROFILE: ws } })
    }
    const bash = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' } }

    it('Claude Code: exit 2', () => {
      const r = run(['pre-tool-use'], bash)
      expect({ status: r.status, stdout: r.stdout }, r.stderr).toEqual({ status: 2, stdout: '' })
      expect(r.stderr).toContain('boom')
    })

    it('Codex: the JSON deny', () => {
      const r = run(['codex-pre-tool-use'], bash)
      expect(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision, r.stderr).toBe('deny')
    })

    it('Cursor: exit 2 and no "allow" on stdout', () => {
      const r = run(['cursor', 'beforeShellExecution'], { hook_event_name: 'beforeShellExecution', command: 'ls' })
      expect(r.status, r.stderr).toBe(2)
      expect(r.stdout).not.toContain('"allow"')
    })
  })

  it('a long report queue on a slow connection does not use up the host’s time limit before the deny (Codex)', async () => {
    const velarDir = path.join(ws, '.velar')
    const config = { orgId: 'org_test', token: 'vlr_test', apiBaseUrl: 'https://api.test' } as VelarConfig
    for (let i = 0; i < 40; i++) {
      appendToQueue(
        velarDir,
        buildActionEnvelope({ tenantId: 'org_test', velarDir, projectName: 'p', agentName: 'codex', operation: { operationType: 'bash', command: `ls ${i}` }, matchedRuleId: 'default-allow', riskLevel: 'allow', decision: 'allowed', approvalMethod: 'none', requestedAt: Date.now(), durationMs: 1, resultStatus: 'decided' }),
      )
    }
    let now = Date.now()
    const start = now
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    // Every request succeeds, after one second.
    const fetchImpl = (async () => ((now += 1000), new Response('{}', { status: 200 }))) as unknown as typeof fetch
    expect((await judge('codex', 'rm -rf /', { config, fetchImpl })).denied).toBe(true)
    expect(now - start).toBeLessThan(REPORT_BUDGET_MS + 5000)
  })
})

describe('what a "command output as a value" record holds', () => {
  const SECRET = 'hunter2-internal-host'
  const command = `X=$(git log --author=${SECRET} -1); echo "$X" ${SECRET}`

  it('the local log and the report carry the rule and digests — no command, no folder name', async () => {
    const bodies: string[] = []
    const fetchImpl = (async (_url: string, init?: RequestInit) => (bodies.push(String(init?.body)), new Response('{}', { status: 200 }))) as unknown as typeof fetch
    const config = { orgId: 'org_test', token: 'vlr_test', apiBaseUrl: 'https://api.test' } as VelarConfig
    for (const agent of AGENTS) {
      const v = await judge(agent, command, { config, fetchImpl })
      expect(v).toMatchObject({ denied: false, rule: 'command-output-as-value' })
      expect(v.said).not.toContain(SECRET)
    }
    const log = fs.readFileSync(path.join(ws, '.velar', 'events.jsonl'), 'utf8')
    expect(events().every((e) => e.riskLevel === 'warn' && e.decision === 'warned')).toBe(true)
    for (const text of [log, ...bodies]) {
      expect(text).not.toContain(SECRET)
      expect(text).not.toContain('git log')
    }
    const sent = bodies.filter((b) => b.includes('command-output-as-value')).map((b) => JSON.parse(b))
    expect(sent.length).toBe(3)
    for (const b of sent) {
      expect(JSON.stringify(b)).not.toContain(path.basename(ws))
      expect(b.projectPseudonym).toBe(computeProjectPseudonym('org_test', path.basename(ws)))
    }
  })
})
