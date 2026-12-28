import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { removalIsForPeople, startedByAgent } from '../src/agent-shell'
import { isSelfTestCall } from '../src/self-test-call'
import { notInAnAgent } from './fixtures/not-in-an-agent'

/**
 * Removing Velar is for a person in a terminal (2026-12-27). The rules stop the
 * line; the command itself refuses inside an agent, for the scripts that a line
 * does not show. The built CLI runs in a temporary HOME and project.
 */
const ENTRY = path.resolve(__dirname, '..', 'dist', 'index.js')
/** What the commands of each agent find in their environment (docs/adapters/starts.md). */
const MARKS = [{ CLAUDECODE: '1' }, { CODEX_THREAD_ID: 'x' }, { COPILOT_CLI: '1' }, { GROK_AGENT: '1' }, { AI_AGENT: 'some-agent' }]

let root: string
let project: string
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-agent-shell-'))
  project = path.join(root, 'project')
  fs.mkdirSync(project)
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }))

function velar(args: string[], env: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, [ENTRY, ...args], { cwd: project, encoding: 'utf8', env: { ...notInAnAgent(), HOME: root, USERPROFILE: root, VELAR_LANG: 'ja', ...env }, timeout: 40_000 })
  return { code: r.status, out: r.stdout + r.stderr }
}
const settings = () => fs.readFileSync(path.join(project, '.claude', 'settings.local.json'), 'utf8')

describe('velar uninstall', { timeout: 120_000 }, () => {
  it('changes nothing inside an agent, and removes the hook in a terminal', () => {
    expect(velar(['init']).code).toBe(0)
    const before = settings()
    expect(before).toContain('pre-tool-use')
    for (const mark of MARKS) {
      const r = velar(['uninstall'], mark)
      expect(r.code, JSON.stringify(mark)).toBe(1)
      expect(r.out).toContain('取り外しは人がターミナルで行います')
      expect(settings()).toBe(before)
    }
    expect(velar(['uninstall', '--target', 'copilot'], MARKS[0]).code).toBe(1)
    expect(velar(['uninstall', '--target', 'cursor'], MARKS[0]).code).toBe(1)
    // The rest works inside an agent.
    expect(velar(['explain', 'ls'], MARKS[0]).code).toBe(0)

    expect(velar(['uninstall']).code).toBe(0)
    const left = fs.existsSync(path.join(project, '.claude', 'settings.local.json')) ? settings() : ''
    expect(left).not.toContain('pre-tool-use')
  })

  it('the marks', () => {
    for (const mark of MARKS) expect(startedByAgent(mark)).toBe(true)
    expect(startedByAgent({})).toBe(false)
    expect(startedByAgent({ CLAUDECODE: '' })).toBe(false)
    expect(startedByAgent(notInAnAgent())).toBe(false)
    expect(removalIsForPeople('en')).toContain('done by a person, in a terminal')
  })
})

describe("Velar's own test calls", () => {
  const ON = { VELAR_HOOK_SELF_TEST: '1' }

  it('need the variable and the name of the session', () => {
    expect(isSelfTestCall({ session_id: 'velar-self-test' }, ON)).toBe(true)
    expect(isSelfTestCall({ sessionId: 'velar-self-test' }, ON)).toBe(true)
    expect(isSelfTestCall({ conversation_id: 'velar-verify-1' }, ON)).toBe(true)
    expect(isSelfTestCall({ session_id: 'velar-self-test' }, {})).toBe(false)
    for (const payload of [null, {}, { session_id: '6f0c' }, { session_id: 'velar-self-test-2' }, { session_id: ['velar-self-test'] }, { tool_input: { session_id: 'velar-self-test' } }]) expect(isSelfTestCall(payload, ON)).toBe(false)
  })
})
