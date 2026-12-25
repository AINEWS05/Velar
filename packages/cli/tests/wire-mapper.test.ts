import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { commandDigest } from '../src/ask-evidence'
import {
  computeProjectPseudonym,
  computeCanonicalizedParameterDigest,
  classifyTargetClass,
  classifyEnvironment,
  deriveRiskFactors,
  buildActionEnvelope,
} from '../src/wire-mapper'
import { actionEnvelopeSchema } from '@usevelar/shared'

describe('computeProjectPseudonym', () => {
  it('is stable for the same tenantId + projectName', () => {
    expect(computeProjectPseudonym('org_1', 'acme-corp')).toBe(computeProjectPseudonym('org_1', 'acme-corp'))
  })

  it('differs for a different projectName', () => {
    expect(computeProjectPseudonym('org_1', 'acme-corp')).not.toBe(computeProjectPseudonym('org_1', 'other-corp'))
  })

  it('differs for the same projectName under a different tenantId (no cross-org linkability)', () => {
    expect(computeProjectPseudonym('org_1', 'acme-corp')).not.toBe(computeProjectPseudonym('org_2', 'acme-corp'))
  })

  it('never contains the raw project name as a substring', () => {
    expect(computeProjectPseudonym('org_1', 'acme-corp')).not.toContain('acme-corp')
  })
})

const baseParamsFor = (velarDir: string) => ({
  tenantId: 'org_1',
  velarDir,
  projectName: 'acme-corp',
  agentName: 'claude-code',
  operation: { operationType: 'bash' as const, command: 'rm -rf /tmp' },
  matchedRuleId: 'rm-recursive-risky-target',
  riskLevel: 'critical' as const,
  decision: 'blocked' as const,
  approvalMethod: 'terminal' as const,
  requestedAt: Date.now(),
  durationMs: 1,
  resultStatus: 'decided' as const,
})

describe('computeCanonicalizedParameterDigest — keyed HMAC (0.5.0)', () => {
  let dir: string
  let velarDir: string
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-digest-'))
    velarDir = path.join(dir, '.velar')
  })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('returns null when the operation has neither path nor command', () => {
    expect(computeCanonicalizedParameterDigest({ operationType: 'bash' }, velarDir)).toBeNull()
  })

  it('hashes a path, never returning the raw value; 64 hex (the old unsalted format was 32)', () => {
    const digest = computeCanonicalizedParameterDigest({ operationType: 'file_read', path: '/Users/dev/secret/.env.production' }, velarDir)
    expect(digest).not.toContain('.env.production')
    expect(digest).not.toContain('/Users/dev')
    expect(digest).toMatch(/^[0-9a-f]{64}$/)
  })

  it('is NOT the unsalted SHA-256 a dictionary could reverse', () => {
    const cmd = 'rm -rf /tmp'
    const unsalted = createHash('sha256').update(cmd).digest('hex')
    const unsaltedOld = createHash('sha256').update(cmd.toLowerCase()).digest('hex').slice(0, 32)
    const d = computeCanonicalizedParameterDigest({ operationType: 'bash', command: cmd }, velarDir)
    expect(d).not.toBe(unsalted)
    expect(d?.startsWith(unsaltedOld)).toBe(false)
  })

  it('is stable within a project (whitespace-trimmed) and differs across projects (different key)', () => {
    const a = computeCanonicalizedParameterDigest({ operationType: 'bash', command: 'rm -rf /tmp' }, velarDir)
    expect(computeCanonicalizedParameterDigest({ operationType: 'bash', command: '  rm -rf /tmp  ' }, velarDir)).toBe(a)
    expect(computeCanonicalizedParameterDigest({ operationType: 'bash', command: 'rm -rf /tmp' }, path.join(dir, 'other', '.velar'))).not.toBe(a)
  })

  it('differs for a different command', () => {
    const a = computeCanonicalizedParameterDigest({ operationType: 'bash', command: 'git status' }, velarDir)
    const b = computeCanonicalizedParameterDigest({ operationType: 'bash', command: 'git push' }, velarDir)
    expect(a).not.toBe(b)
  })

  it('equals the ask evidence digest of the same command (an ask can be linked to its event)', () => {
    expect(computeCanonicalizedParameterDigest({ operationType: 'bash', command: 'eval "$X"' }, velarDir)).toBe(commandDigest(velarDir, 'eval "$X"'))
  })

  it('the key stays local: it is a 64-hex file in .velar and never appears in the envelope', () => {
    const env = buildActionEnvelope({ ...baseParamsFor(velarDir) })
    const key = fs.readFileSync(path.join(velarDir, 'fingerprint-salt'), 'utf8').trim()
    expect(key).toMatch(/^[0-9a-f]{64}$/)
    expect(JSON.stringify(env)).not.toContain(key)
  })

  it('an unusable key gives null — never an unkeyed fallback', () => {
    fs.mkdirSync(velarDir, { recursive: true })
    fs.mkdirSync(path.join(velarDir, 'fingerprint-salt'))
    expect(computeCanonicalizedParameterDigest({ operationType: 'bash', command: 'ls' }, velarDir)).toBeNull()
  })
})

describe('classifyTargetClass', () => {
  it('maps a secrets-category rule to "secrets"', () => {
    expect(classifyTargetClass('env-file-protection')).toBe('secrets')
  })

  it('maps a production-db-category rule to "production_database"', () => {
    expect(classifyTargetClass('prod-db-drop')).toBe('production_database')
  })

  it('maps a destructive-command rule to "destructive_command"', () => {
    expect(classifyTargetClass('rm-rf-risky-path')).toBe('destructive_command')
  })

  it('falls back to "generic" for an unrecognized rule id', () => {
    expect(classifyTargetClass('no-such-rule')).toBe('generic')
  })
})

describe('classifyEnvironment', () => {
  it('is conservative: only "production" when the rule id itself signals it', () => {
    expect(classifyEnvironment('prod-db-drop')).toBe('production')
    expect(classifyEnvironment('kubernetes-apply-prod')).toBe('production')
  })

  it('is never asserted as anything but unknown/production (no "development" guess)', () => {
    expect(classifyEnvironment('env-file-protection')).toBe('unknown')
    expect(classifyEnvironment('default-allow')).toBe('unknown')
  })
})

describe('deriveRiskFactors', () => {
  it('returns the rule category as a single-element list', () => {
    expect(deriveRiskFactors('env-file-protection')).toEqual(['secrets'])
  })

  it('returns an empty list for an unrecognized rule id', () => {
    expect(deriveRiskFactors('no-such-rule')).toEqual([])
  })
})

describe('buildActionEnvelope', () => {
  const baseParams = {
    tenantId: 'org_1',
    velarDir: fs.mkdtempSync(path.join(os.tmpdir(), 'velar-env-')) + '/.velar',
    projectName: 'acme-corp',
    agentName: 'claude-code',
    operation: { operationType: 'file_read' as const, path: '/Users/dev/acme/.env.production' },
    matchedRuleId: 'env-file-protection',
    riskLevel: 'critical' as const,
    decision: 'blocked' as const,
    approvalMethod: 'terminal' as const,
    requestedAt: Date.now(),
    durationMs: 12,
    resultStatus: 'decided' as const,
  }

  it('produces a schema-valid envelope', () => {
    const envelope = buildActionEnvelope(baseParams)
    expect(() => actionEnvelopeSchema.parse(envelope)).not.toThrow()
  })

  it('never includes the raw project name or path anywhere in the built object', () => {
    const envelope = buildActionEnvelope(baseParams)
    const serialized = JSON.stringify(envelope)
    expect(serialized).not.toContain('acme-corp')
    expect(serialized).not.toContain('.env.production')
    expect(serialized).not.toContain('/Users/dev')
  })

  it('maps riskLevel critical + approvalMethod slack to decisionSource slack_approval', () => {
    const envelope = buildActionEnvelope({ ...baseParams, approvalMethod: 'slack', decision: 'approved' })
    expect(envelope.decisionSource).toBe('slack_approval')
  })

  it('a critical operation stopped without asking anyone is the rule engine’s decision', () => {
    expect(buildActionEnvelope({ ...baseParams, riskLevel: 'critical', approvalMethod: 'none', decision: 'blocked' }).decisionSource).toBe('local_rule_engine')
  })

  it('maps a non-critical decision to decisionSource local_rule_engine regardless of approvalMethod', () => {
    const envelope = buildActionEnvelope({ ...baseParams, riskLevel: 'allow', decision: 'allowed', approvalMethod: 'none' })
    expect(envelope.decisionSource).toBe('local_rule_engine')
  })

  it('sets expiry only when expiryMs is provided', () => {
    const withExpiry = buildActionEnvelope({ ...baseParams, expiryMs: Date.now() + 120_000 })
    expect(withExpiry.expiry).not.toBeNull()
    const withoutExpiry = buildActionEnvelope(baseParams)
    expect(withoutExpiry.expiry).toBeNull()
  })

  it('always sets agentVersion to null (not guessed)', () => {
    expect(buildActionEnvelope(baseParams).agentVersion).toBeNull()
  })

  it('reports exactly one matchedRuleId today (first-match-wins engine)', () => {
    expect(buildActionEnvelope(baseParams).matchedRuleIds).toEqual(['env-file-protection'])
  })
})
