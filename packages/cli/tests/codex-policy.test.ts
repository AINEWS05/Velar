import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { RULES } from '@usevelar/rules'
import {
  CODEX_POLICY_RULES,
  CODEX_POLICY_CHECK_CASES,
  matchesPrefix,
  renderVelarRules,
  renderConfigDiff,
  readConfigValues,
  emitCodexPolicy,
  isCodexConfigLocation,
  runExecpolicyChecks,
  CODEX_PROFILES,
} from '../src/codex-policy'
import { codexExecpolicyChecks } from '../src/guardfall-verify'
import { codexEmitPolicyCommand } from '../src/commands/codex-emit-policy'
import type { SpawnFn } from '../src/safe-spawn'

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-codex-policy-'))
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('generated Codex rules', () => {
  it('every rule maps to an existing Velar rule and its own match / not_match examples hold', () => {
    const ids = new Set(RULES.map((r) => r.id))
    for (const r of CODEX_POLICY_RULES) {
      expect(ids.has(r.velarRuleId)).toBe(true)
      for (const m of r.match) expect(matchesPrefix(r.pattern, m)).toBe(true)
      for (const m of r.notMatch) expect(matchesPrefix(r.pattern, m)).toBe(false)
    }
  })

  it('statically destructive → forbidden; "cannot know what runs" → prompt; nothing is allow', () => {
    const byRule = (id: string) => CODEX_POLICY_RULES.filter((r) => r.velarRuleId === id).map((r) => r.decision)
    expect(byRule('rm-recursive-risky-target').every((d) => d === 'forbidden')).toBe(true)
    expect(byRule('shell-unresolvable').every((d) => d === 'prompt')).toBe(true)
    expect(CODEX_POLICY_RULES.some((r) => (r.decision as string) === 'allow')).toBe(false)
  })

  it('the check cases agree with our own prefix reading of the rules', () => {
    for (const c of CODEX_POLICY_CHECK_CASES) {
      const hits = CODEX_POLICY_RULES.filter((r) => matchesPrefix(r.pattern, c.argv)).map((r) => r.decision)
      const strictest = hits.includes('forbidden') ? 'forbidden' : hits.includes('prompt') ? 'prompt' : 'none'
      expect(strictest, c.argv.join(' ')).toBe(c.expect)
    }
  })

  it('renders Starlark prefix_rule() calls with the documented fields only', () => {
    const text = renderVelarRules('0.5.0')
    expect(text.match(/^prefix_rule\(/gm)).toHaveLength(CODEX_POLICY_RULES.length)
    const fields = new Set([...text.matchAll(/^ {4}(\w+) = /gm)].map((m) => m[1]))
    expect([...fields].sort()).toEqual(['decision', 'justification', 'match', 'not_match', 'pattern'])
  })
})

describe('config.toml diff (shown, never written)', () => {
  it('no file → every proposed key is an addition', () => {
    const d = renderConfigDiff('/x/.codex/config.toml', null)
    expect(d).toContain('(does not exist)')
    expect(d).toContain('+ sandbox_mode = "workspace-write"')
    expect(d).toContain('+ approval_policy = "on-request"')
    expect(d).toContain('[sandbox_workspace_write]')
    expect(d).toContain('+ network_access = false')
  })

  it('shows the current value being replaced, and "already set" for matching ones', () => {
    const toml = 'model = "o3"\nsandbox_mode = "danger-full-access"\napproval_policy = "on-request"\n\n[sandbox_workspace_write]\nnetwork_access = true # yes\n'
    expect(readConfigValues(toml).get('sandbox_workspace_write.network_access')).toBe('true')
    const d = renderConfigDiff('c', toml)
    expect(d).toContain('- sandbox_mode = "danger-full-access"')
    expect(d).toContain('approval_policy = "on-request"    # already set')
    expect(d).toContain('- network_access = true')
  })

  it('--emit-policy writes the rules under .velar and leaves .codex/config.toml byte-identical', () => {
    fs.mkdirSync(path.join(dir, '.codex'), { recursive: true })
    const cfg = path.join(dir, '.codex', 'config.toml')
    fs.writeFileSync(cfg, 'sandbox_mode = "danger-full-access"\n')
    const before = fs.readFileSync(cfg)
    const r = emitCodexPolicy(dir, '0.5.0')
    expect(r.rulesPath).toBe(path.join(dir, '.velar', 'codex-policy', 'velar.rules'))
    expect(fs.existsSync(r.rulesPath)).toBe(true)
    expect(fs.readFileSync(cfg).equals(before)).toBe(true)
    expect(fs.existsSync(path.join(dir, '.codex', 'rules'))).toBe(false)
  })

  it('two profiles: safe and dev differ only in network_access', () => {
    const flat = (id: 'safe' | 'dev') => CODEX_PROFILES[id].lines.map((l) => `${l.table ?? ''}.${l.key}=${l.value}`)
    const safe = flat('safe')
    const dev = flat('dev')
    expect(safe).toEqual(['.sandbox_mode="workspace-write"', '.approval_policy="on-request"', 'sandbox_workspace_write.network_access=false'])
    expect(dev).toEqual(['.sandbox_mode="workspace-write"', '.approval_policy="on-request"', 'sandbox_workspace_write.network_access=true'])
    const d = renderConfigDiff('c', null, 'dev')
    expect(d).toContain('+ network_access = true')
    expect(d).toContain('profile "dev')
  })

  it('--emit-policy returns both diffs; the command prints both, or one with --profile, and rejects an unknown one', () => {
    const r = emitCodexPolicy(dir, '0.5.0')
    expect(r.configDiffs.safe).toContain('+ network_access = false')
    expect(r.configDiffs.dev).toContain('+ network_access = true')
    const both: string[] = []
    expect(codexEmitPolicyCommand(dir, undefined, undefined, (s) => both.push(s))).toBe(0)
    expect(both.join('\n')).toMatch(/\[safe\][\s\S]*\[dev\]/)
    const one: string[] = []
    expect(codexEmitPolicyCommand(dir, undefined, 'dev', (s) => one.push(s))).toBe(0)
    expect(one.join('\n')).not.toContain('[safe]')
    expect(codexEmitPolicyCommand(dir, undefined, 'yolo', () => {})).toBe(1)
    expect(fs.existsSync(path.join(dir, '.codex'))).toBe(false)
  })

  it('refuses to write into a .codex folder (project or home)', () => {
    expect(() => emitCodexPolicy(dir, '0.5.0', '.codex/rules/velar.rules')).toThrow(/refusing/)
    expect(isCodexConfigLocation(path.join(os.homedir(), '.codex', 'rules', 'x.rules'), dir)).toBe(true)
    expect(isCodexConfigLocation('out/velar.rules', dir)).toBe(false)
  })
})

describe('codex execpolicy check integration (fake codex)', () => {
  const fake =
    (impl: (args: string[]) => { status: number | null; stdout?: string; stderr?: string; error?: NodeJS.ErrnoException }): SpawnFn =>
    (_cmd, args) => {
      const r = impl(args)
      return { pid: 1, output: [], stdout: r.stdout ?? '', stderr: r.stderr ?? '', status: r.status, signal: null, error: r.error } as never
    }

  it('codex not installed → skip, never pass', () => {
    const enoent = Object.assign(new Error('not found'), { code: 'ENOENT' })
    const checks = codexExecpolicyChecks(dir, fake(() => ({ status: null, error: enoent })))
    expect(checks.find((c) => c.id === 'codex-execpolicy')?.level).toBe('skip')
  })

  it('a parse failure of the rules file → fail', () => {
    const checks = codexExecpolicyChecks(dir, fake(() => ({ status: 1, stderr: 'Error: failed to parse policy' })))
    expect(checks.find((c) => c.id === 'codex-execpolicy')?.level).toBe('fail')
  })

  it('an unparseable answer counts as wrong, not as a pass', () => {
    const res = runExecpolicyChecks('r', fake(() => ({ status: 0, stdout: 'garbage' })))
    expect(Array.isArray(res) && res.every((r) => !r.ok)).toBe(true)
  })

  it('answers that match the documented-and-observed JSON → pass', () => {
    const answer = (args: string[]) => {
      const argv = args.slice(args.indexOf('--') + 1)
      const c = CODEX_POLICY_CHECK_CASES.find((x) => x.argv.join('\0') === argv.join('\0'))!
      return c.expect === 'none' ? '{"matchedRules":[]}' : JSON.stringify({ matchedRules: [{ prefixRuleMatch: {} }], decision: c.expect })
    }
    const checks = codexExecpolicyChecks(dir, fake((args) => ({ status: 0, stdout: answer(args) })))
    expect(checks.find((c) => c.id === 'codex-execpolicy')?.level).toBe('pass')
    expect(checks.find((c) => c.id === 'codex-policy-installed')?.level).toBe('warn')
  })
})
