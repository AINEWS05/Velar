import { describe, expect, it } from 'vitest'
import type { SpawnSyncReturns } from 'node:child_process'
import { detectClaudeCodeVersion, parseClaudeCodeVersion, supportedHookFields } from '../src/claude-code-version'
import type { SpawnFn } from '../src/safe-spawn'

function fakeSpawn(result: Partial<SpawnSyncReturns<string>>, calls: { cmd: string; args: string[]; shell: unknown }[] = []): SpawnFn {
  return ((cmd: string, args: string[], options: { shell?: unknown }) => {
    calls.push({ cmd, args, shell: options.shell })
    return { pid: 1, output: [], stdout: '', stderr: '', status: 0, signal: null, ...result } as SpawnSyncReturns<string>
  }) as SpawnFn
}

describe('parseClaudeCodeVersion', () => {
  it.each([
    ['2.1.353 (Claude Code)\n', '2.1.353'],
    ['2.1.294 (Claude Code)', '2.1.294'],
    ['\n2.1.81\n', '2.1.81'],
  ])('reads %j', (out, v) => expect(parseClaudeCodeVersion(out)).toBe(v))

  it.each(['', 'claude: command not found', '2.1 (Claude Code)', 'v2.1.353', '2.1.353 (Something Else)', 'Update available 2.1.400'])(
    'rejects %j',
    (out) => expect(parseClaudeCodeVersion(out)).toBeNull(),
  )
})

describe('detectClaudeCodeVersion', () => {
  it('runs `claude --version` without a shell and parses it', () => {
    const calls: { cmd: string; args: string[]; shell: unknown }[] = []
    expect(detectClaudeCodeVersion(fakeSpawn({ stdout: '2.1.300 (Claude Code)\n' }, calls))).toBe('2.1.300')
    expect(calls).toEqual([{ cmd: 'claude', args: ['--version'], shell: undefined }])
  })

  it('null when claude is missing, exits non-zero, or prints something else', () => {
    expect(detectClaudeCodeVersion(fakeSpawn({ status: null, error: Object.assign(new Error('x'), { code: 'ENOENT' }) }))).toBeNull()
    expect(detectClaudeCodeVersion(fakeSpawn({ status: 1, stdout: '2.1.300 (Claude Code)' }))).toBeNull()
    expect(detectClaudeCodeVersion(fakeSpawn({ stdout: 'hello' }))).toBeNull()
    expect(
      detectClaudeCodeVersion((() => {
        throw new Error('boom')
      }) as unknown as SpawnFn),
    ).toBeNull()
  })
})

describe('supportedHookFields', () => {
  it.each([
    [null, { onFailure: false, shellField: false }],
    ['2.1.80', { onFailure: false, shellField: false }],
    ['2.1.81', { onFailure: false, shellField: true }],
    ['2.1.294', { onFailure: false, shellField: true }],
    ['2.1.295', { onFailure: true, shellField: true }],
    ['2.2.0', { onFailure: true, shellField: true }],
    ['3.0.0', { onFailure: true, shellField: true }],
  ])('%s', (v, expected) => expect(supportedHookFields(v)).toEqual(expected))
})
