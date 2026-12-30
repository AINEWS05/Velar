import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { dayAfter, dayNumber, readPolicy } from '../src/policy-content'
import { readYaml, YamlMistake, type YamlNode } from '../src/policy-yaml'

/** What velar.yaml may say (0.8.0), and that everything else is refused with its line. */
const plain = (n: YamlNode): unknown => (n.kind === 'text' ? n.text : n.kind === 'list' ? n.items.map(plain) : Object.fromEntries([...n.entries].map(([k, v]) => [k, plain(v.value)])))
const yaml = (s: string) => plain(readYaml(s))
function refused(s: string): number | null {
  try {
    readYaml(s)
  } catch (err) {
    if (err instanceof YamlMistake) return err.mistake.line
    throw err
  }
  throw new Error(`accepted: ${s}`)
}

describe('the YAML that is read', () => {
  it('maps, lists and texts', () => {
    expect(yaml('a: 1\nb: x y # note\nc:\n  - p\n  - "q # r"\n  - \'it\'\'s\'\nd:\n- e: 1\n  f: 2\n-   g: 3\n')).toEqual({ a: '1', b: 'x y', c: ['p', 'q # r', "it's"], d: [{ e: '1', f: '2' }, { g: '3' }] })
    expect(yaml('---\r\na: [x, "y, z", \'w\' ]\r\nb: []\r\n')).toEqual({ a: ['x', 'y, z', 'w'], b: [] })
    expect(yaml('a: "say \\"no\\" \\\\ x"\nb: s3://prod-\nc: it\'s#fine\nd: -rf')).toEqual({ a: 'say "no" \\ x', b: 's3://prod-', c: "it's#fine", d: '-rf' })
    expect(yaml('')).toEqual({})
    expect(yaml('# only a note\n\n')).toEqual({})
    expect(yaml('a:\n  -\n    b: 1\n')).toEqual({ a: [{ b: '1' }] })
  })

  it('what could be read in two ways is refused, with its line', () => {
    const lines: Array<[string, number]> = [
      ['a: 1\na: 2', 2], ['a: &x 1', 1], ['a: *x', 1], ['a: !!str 1', 1], ['a: |\n  x', 1], ['a: >\n  x', 1], ['a: {b: 1}', 1], ['a:\n\tb: 1', 2],
      ['a: x: y', 1], ['a: null', 1], ['a: yes', 1], ['a: ~', 1], ['a:', 1], ['a:\nb: 1', 1], ['a: "x', 1], ['a: "x" y', 1], ['a: "\\x41"', 1], ['a: [x', 1], ['a: [x,\n  y]', 1],
      ['a: 1\n  b: 2', 2], ['a:\n    b: 1\n  c: 2', 3], ['a:\n  - x\n   - y', 3], ['just a text', 1], ['a: 1\n---\nb: 2', 2], ['a: 1\n...', 2], ['"a": 1', 1], ['a:1', 1], ['? a', 1], ['<<: x', 1],
      ['a: x\u202ey', 1], ['a: x\u200by', 1], ['a: \u001b[2Kx', 1], ['a: x\u0085y', 1], ['- x\na: 1', 2], ['a: @x', 1], ['a: `x`', 1], ['a: - x', 1], ['a: [[x]]', 1],
    ]
    for (const [s, line] of lines) expect(refused(s), JSON.stringify(s)).toBe(line)
    expect(refused(Array.from({ length: 12 }, (_, k) => `${'  '.repeat(k)}a:`).join('\n') + ' 1')).not.toBeNull()
  })
})

const RULE = "  - id: user-a\n    risk: critical\n    reason: r\n    match:\n      command_contains: x\n"
const EXCEPTION = '  - rule: npm-publish\n    command: npm publish\n    reason: r\n    until: 2027-01-31\n'
const file = (rules = RULE, exceptions = EXCEPTION, version = 'version: 1\n') => `${version}${rules && `rules:\n${rules}`}${exceptions && `exceptions:\n${exceptions}`}`
const mistakes = (s: string) => {
  const r = readPolicy(s)
  return 'mistakes' in r ? r.mistakes : []
}

describe('what it says', () => {
  it('rules and exceptions, each with its line', () => {
    const r = readPolicy(file())
    expect(r).toEqual({
      written: {
        rules: [{ id: 'user-a', risk: 'critical', reason: 'r', commandContains: ['x'] }],
        exceptions: [{ rule: 'npm-publish', command: ['npm publish'], reason: 'r', until: '2027-01-31' }],
        lines: { rules: [3], exceptions: [9] },
      },
    })
    for (const s of ['version: 1\n', file('', ''), file(RULE, ''), file('')]) expect(mistakes(s), s).toEqual([])
    expect(mistakes(file(RULE, EXCEPTION.replace('npm-publish', 'user-a')))).toEqual([])
  })

  it('the example in the README is a file that can be used', () => {
    const readme = fs.readFileSync(path.resolve(__dirname, '..', 'README.md'), 'utf8')
    const example = /```yaml\n(version: 1[\s\S]*?)```/.exec(readme)![1]
    expect(readPolicy(example)).toMatchObject({ written: { rules: [{ id: 'user-prod-bucket' }], exceptions: [{ rule: 'ci-workflow-write' }, { rule: 'npm-publish' }] } })
  })

  it('a mistake is said with its line, in both languages, and all of them at once', () => {
    const rule = (from: string, to: string) => file(RULE.replace(from, to))
    const exception = (from: string, to: string) => file(RULE, EXCEPTION.replace(from, to))
    const cases: Array<[string, number | null]> = [
      [file(RULE, EXCEPTION, ''), null], [file(RULE, EXCEPTION, 'version: 2\n'), 1], [`${file()}extends: x\n`, 13],
      [rule('user-a', 'npm-publish'), 3], [rule('user-a', 'user-A'), 3], [rule('critical', 'allow'), 4], [rule('reason: r', "reason: ''"), 5], [rule('    reason: r\n', ''), 3],
      [rule('command_contains: x', 'command_matches: x.*'), 7], [rule('command_contains: x', 'regex: x'), 7], [rule('command_contains: x', 'tool: bash'), 6],
      [rule('command_contains: x', 'command_contains: x\n      tool: mcp'), 8], [rule('command_contains: x', 'path_glob: x\n      mcp_tool: y'), 6], [rule('command_contains: x', 'command_contains: x\n      tool: shell'), 8],
      [file(RULE + RULE), 8],
      [exception('npm-publish', 'no-such-rule'), 9], [exception('npm-publish', 'default-allow'), 9], [exception('npm-publish', 'user-b'), 9],
      [exception('    reason: r\n', ''), 9], [exception('    until: 2027-01-31\n', ''), 9], [exception('2027-01-31', '2027-02-30'), 12], [exception('2027-01-31', 'forever'), 12], [exception('2027-01-31', '31.1.2027'), 12],
      [exception('    command: npm publish\n', ''), 9], [exception('command: npm publish', 'command: npm publish\n    path: x'), 11],
      [exception('command: npm publish', 'path: ../x'), 10], [exception('command: npm publish', 'path: /etc/x'), 10], [exception('command: npm publish', 'path: "~/x"'), 10], [exception('command: npm publish', 'path: "**/*"'), 10], [exception('command: npm publish', 'path: a/../../x'), 10],
      [exception('command: npm publish', 'mcp_tool: "mcp__*"'), 10], [exception('command: npm publish', 'command: []'), 10],
    ]
    for (const [s, line] of cases) {
      const found = mistakes(s)
      expect(found.map((m) => m.line), s).toContain(line)
      for (const m of found) {
        expect(m.ja, s).toMatch(/[ぁ-んァ-ヶ]/)
        expect(m.en, s).not.toMatch(/[ぁ-んァ-ヶ一-龠]/)
      }
    }
    expect(mistakes(file(RULE.replace('critical', 'high'), EXCEPTION.replace('2027-01-31', 'soon')))).toHaveLength(2)
  })

  it('the six rules that cannot be weakened are refused, whatever the target', () => {
    for (const id of ['velar-self-protection', 'env-file-protection', 'shell-unresolvable', 'reverse-shell', 'env-dump-to-network', 'decode-and-execute'])
      for (const target of ['command: cat x', 'path: .env', 'mcp_tool: mcp__a__b']) {
        const found = mistakes(file(RULE, EXCEPTION.replace('npm-publish', id).replace('command: npm publish', target)))
        expect(found, `${id} ${target}`).toHaveLength(1)
        expect(found[0].ja).toContain('外せないルール')
      }
  })

  it('days', () => {
    expect(dayNumber('2027-01-01')! - dayNumber('2026-12-31')!).toBe(1)
    expect(['2027-13-01', '2027-1-1', '', '2026-02-29'].map(dayNumber)).toEqual([null, null, null, null])
    expect(dayAfter('2026-12-29', 90)).toBe('2027-03-29')
  })
})
