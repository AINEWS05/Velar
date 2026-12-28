import { describe, it, expect } from 'vitest'
import {
  CAPABILITY_MANIFEST,
  getAdapterCapability,
  isCurrentlySupported,
  currentlySupportedAdapterIds,
  type ManifestActionType,
} from '../src/capability-manifest'

const ALL_ACTION_TYPES: ManifestActionType[] = ['file_read', 'file_write', 'bash', 'git', 'deploy']

describe('capability manifest', () => {
  it('every adapter declares a capability for every action type', () => {
    for (const adapter of CAPABILITY_MANIFEST) {
      for (const actionType of ALL_ACTION_TYPES) {
        expect(adapter.hostEnforcement[actionType]).toBeDefined()
      }
    }
  })

  it('every adapter declares rule recognition for every action type, separately from host enforcement', () => {
    for (const adapter of CAPABILITY_MANIFEST) {
      for (const actionType of ALL_ACTION_TYPES) {
        expect(['structured', 'text', 'none']).toContain(adapter.ruleRecognition[actionType])
      }
    }
  })

  it('claude-code: file tools are structured, Bash/git/deploy are text-match only and the limit is documented', () => {
    const cc = getAdapterCapability('claude-code')
    expect(cc.ruleRecognition.file_read).toBe('structured')
    expect(cc.ruleRecognition.file_write).toBe('structured')
    for (const t of ['bash', 'git', 'deploy'] as const) expect(cc.ruleRecognition[t]).toBe('text')
    expect(cc.recognitionNotes?.bash).toMatch(/サンドボックスではありません/)
  })

  it('host enforcement never implies recognition: a "block" host with text-only recognition is not "structured"', () => {
    const cc = getAdapterCapability('claude-code')
    expect(cc.hostEnforcement.bash).toBe('block')
    expect(cc.ruleRecognition.bash).not.toBe('structured')
  })

  it('every adapter has a unique id', () => {
    const ids = CAPABILITY_MANIFEST.map((a) => a.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('getAdapterCapability throws for an unknown id', () => {
    expect(() => getAdapterCapability('not-a-real-adapter' as never)).toThrow()
  })

  it('claude-code is GA and can block every action type', () => {
    const claudeCode = getAdapterCapability('claude-code')
    expect(claudeCode.status).toBe('GA')
    for (const actionType of ALL_ACTION_TYPES) {
      expect(claudeCode.hostEnforcement[actionType]).toBe('block')
    }
  })

  it('cursor is Planned and unsupported for every action type today', () => {
    const adapter = getAdapterCapability('cursor')
    expect(adapter.status).toBe('Planned')
    for (const actionType of ALL_ACTION_TYPES) {
      expect(adapter.hostEnforcement[actionType]).toBe('unsupported')
    }
  })

  it.each([
    ['copilot', /^Copilot CLI \d+\.\d+\.\d+, Linux \(WSL2\), \d{4}-\d{2}-\d{2}$/],
    ['grok-build', /^Grok Build \d+\.\d+\.\d+, Linux \(WSL2\), \d{4}-\d{2}-\d{2}$/],
  ] as const)('%s is GA, with the version, system and day it was measured with', (id, measured) => {
    const a = getAdapterCapability(id)
    expect(a.status).toBe('GA')
    expect(a.measuredOn).toMatch(measured)
    for (const t of ALL_ACTION_TYPES) expect(a.hostEnforcement[t]).toBe('block')
  })

  it('copilot: what cannot be fixed is said', () => {
    expect(getAdapterCapability('copilot').notes?.bash).toMatch(/時間内（.*30 秒）に答えないと、Copilot CLI は操作を実行する/)
    // What is left of it, after Velar's own limit.
    expect(getAdapterCapability('copilot').notes?.bash).toMatch(/残るのは/)
  })

  it('codex is GA: what was measured to block, and where (packages/cli/docs/design/codex-hook-verification.md)', () => {
    const codex = getAdapterCapability('codex')
    expect(codex.status).toBe('GA')
    expect(codex.hostEnforcement.file_write).toBe('block')
    for (const t of ['bash', 'git', 'deploy'] as const) expect(codex.hostEnforcement[t]).toBe('block')
    expect(codex.hostEnforcement.mcp_tool_call).toBe('observe')
    expect(codex.hostEnforcement.file_read).toBe('unsupported')
    // A level without its version, OS and date would claim more than was measured.
    expect(codex.measuredOn).toMatch(/^Codex \d+\.\d+\.\d+, Linux \(WSL2\), \d{4}-\d{2}-\d{2}$/)
    expect(codex.notes?.bash).toMatch(/0\.144\.6（Windows.*守られず/)
    expect(codex.notes?.bash).toMatch(/未測定/)
  })

  it('isCurrentlySupported / currentlySupportedAdapterIds agree with each other', () => {
    const supported = currentlySupportedAdapterIds()
    for (const adapter of CAPABILITY_MANIFEST) {
      expect(supported.includes(adapter.id)).toBe(isCurrentlySupported(adapter.id))
    }
    expect(supported).toEqual(['claude-code', 'codex', 'copilot', 'grok-build'])
  })
})
