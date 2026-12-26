import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { evaluate } from '../src/index'
import { fastestMs } from './speed'
import { globMatcher, isSlowPattern } from '../src/glob-match'

/** Wildcards and patterns taken from the command being judged (2026-12-25). */
describe('globMatcher', () => {
  it.each([
    ['*.log', 'a.log', true],
    ['*.log', 'src/a.log', false],
    ['**/*.log', 'src/x/a.log', true],
    ['**/*.log', 'a.log', true],
    ['.env*', '.env.local', true],
    ['?.ts', 'ab.ts', false],
    ['[ab].ts', 'b.ts', true],
    ['[!ab].ts', 'b.ts', false],
    // Folders of Next.js routes: `t-i` is no range, so the bracket is a plain character.
    ['[post-id]', '[post-id]', true],
    ['[post-id]', 'p', false],
    ['[', '[', true],
    // More than four stars: walked instead of compiled.
    ['*a*b*c*d*e*', 'xaxbxcxdxex', true],
    ['*a*b*c*d*e*', 'xaxbxcxdx', false],
    ['**/a/*/b/*/c/*/*.ts', 'q/a/1/b/2/c/3/x.ts', true],
    ['**/a/*/b/*/c/*/*.ts', 'q/a/1/b/2/c/x.ts', false],
  ])('%s on %s: %s', (glob, name, expected) => {
    expect(globMatcher(glob, { slashSensitive: true }).test(name)).toBe(expected)
  })

  it('a pattern made to be slow is judged in time', () => {
    const ms = fastestMs(2000, (mark) => {
      expect(globMatcher('*a'.repeat(40) + 'z', { slashSensitive: true }).test('a'.repeat(200))).toBe(false)
      for (const command of [
        "ls -a | grep -E '((((((.+)+)+)+)+)+)+z' | xargs echo",
        `ls -a | grep '${'a*'.repeat(30)}z' | xargs echo`,
        `find . -name '${'*?'.repeat(30)}z' | xargs echo`,
        `git ls-files '${'*a'.repeat(30)}z' | xargs echo`,
        `find . -regex '${'.*'.repeat(30)}z' | xargs echo`,
      ]) {
        evaluate({ operationType: 'bash', command: mark + command })
        evaluate({ operationType: 'bash', command: mark + command, shellDialect: 'auto' })
      }
    })
    expect(ms).toBeLessThan(2000)
  })

  it.each([
    ['env', false],
    ['^\\.env(\\.local)?$', false],
    ['(a|b).*', false],
    ['(a+)+', true],
    ['(.*){9}', true],
    ['.*.*.*.*.*.*', true],
  ])('isSlowPattern(%s) = %s', (src, expected) => {
    expect(isSlowPattern(src)).toBe(expected)
  })

  it('a folder in brackets does not stop a command that reads a file in it', () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-glob-'))
    try {
      fs.mkdirSync(path.join(cwd, 'app/[post-id]'), { recursive: true })
      fs.writeFileSync(path.join(cwd, 'app/[post-id]/page.tsx'), '')
      expect(evaluate({ operationType: 'bash', command: 'cat app/[post-id]/page.tsx', cwd }).riskLevel).not.toBe('critical')
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  })
})

describe('PowerShell listings fed to another command', () => {
  const judge = (command: string) => evaluate({ operationType: 'bash', command, shellDialect: 'powershell' }).riskLevel

  it.each([
    'Get-ChildItem *.log | Where-Object { $_.Length -eq 0 } | Remove-Item',
    'Get-ChildItem -Filter *.log | Sort-Object Length | Select-Object -First 3 | Remove-Item',
    "Get-ChildItem | Where-Object { $_.Name -like '*.tmp' } | Remove-Item",
    'Get-ChildItem src -Recurse -Filter *.ts | Get-Content',
    'Get-ChildItem src -Recurse | Where-Object { $_.Length -gt 0 } | Get-Content',
  ])('runs: %s', (command) => {
    expect(judge(command)).not.toBe('critical')
  })

  it.each([
    'Get-ChildItem ~ -Recurse -Force -File | Get-Content',
    'Get-ChildItem ~ -Recurse -File | Get-Content',
    "Get-ChildItem | Where-Object { $_.Name -match 'env' } | Get-Content",
    "Get-ChildItem | ? Name -like '.env*' | Get-Content",
    'Get-ChildItem | Where-Object { $_.Name -ne "a" } | Remove-Item',
  ])('stops: %s', (command) => {
    expect(judge(command)).toBe('critical')
  })
})
