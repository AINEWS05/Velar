import { readFileSync } from 'node:fs'
import * as path from 'node:path'
import { describe, it, expect } from 'vitest'
import type { NormalizedOperation } from '@usevelar/shared'
import { evaluate } from '../src/index'
import { fastestMs } from './speed'

/**
 * Commands that 0.5.0 stopped by mistake, and the ones next to them that must
 * stay stopped (2026-12-25). One case per block, separated by `===`; `PS> `
 * stands for PowerShell. Every command is only judged, never run.
 */
const cases = (file: string) => readFileSync(path.join(__dirname, 'cases', file), 'utf8').replace(/\n$/, '').split('\n===\n')
const judge = (command: string, shellDialect?: NormalizedOperation['shellDialect'], cwd = '/home/u/proj') => evaluate({ operationType: 'bash', command, cwd, ...(shellDialect ? { shellDialect } : {}) })

describe('ordinary commands that must run', () => {
  it.each(cases('runs.txt'))('%s', (command) => {
    if (command.startsWith('PS> ')) return expect(judge(command.slice(4), 'powershell').riskLevel).not.toBe('critical')
    expect(judge(command).riskLevel).not.toBe('critical')
    expect(judge(command, 'auto').riskLevel).not.toBe('critical')
  })
  // On Windows with an unknown shell these stay stopped: PowerShell can hide a write next to them.
  it.each(cases('runs-bash-only.txt'))('bash only: %s', (command) => {
    expect(judge(command).riskLevel).not.toBe('critical')
  })
})

describe('what stands next to them and must stay stopped', () => {
  it.each(cases('stopped.txt'))('%s', (command) => {
    const ps = command.startsWith('PS> ')
    expect(judge(ps ? command.slice(4) : command, ps ? 'powershell' : undefined).riskLevel).toBe('critical')
  })
})

describe('text that is only data', () => {
  it('is left out of the word search, but a secret in it still counts', () => {
    expect(judge('cd a && git commit -m "why rm -rf / is stopped"').ruleId).toBe('default-allow')
    expect(judge('cd a && git commit -m "key AKIAIOSFODNN7EXAMPLE"').ruleId).toBe('secret-in-command')
  })

  it('does not hide the same words standing next to it as a command', () => {
    for (const command of ['git commit -m "npm publish"; npm publish', 'npm publish && git commit -m "npm publish"', 'grep -rn "npm publish" . ; npm publish']) {
      expect(judge(command).ruleId, command).toBe('npm-publish')
    }
  })

  it('a large program is judged in time', () => {
    const body = Array.from({ length: 700 }, (_, n) => `s=s.replace("a${n}", """b '${n}' /x/ https://example.com""")`).join('\n')
    const command = `python3 - <<'EOF'\ns=open('a.ts').read()\n${body}\nEOF`
    const ms = fastestMs(2000, (mark) => expect(judge(mark + command).riskLevel).not.toBe('critical'))
    expect(ms).toBeLessThan(2000)
  })
})
