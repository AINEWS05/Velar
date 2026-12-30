/**
 * One command can be written in many ways, and inside many others (0.8.0).
 *
 *   git push --force origin main     /usr/bin/git -C . push -f origin "main"
 *   npx -c 'git push -f …'           ssh host 'git push -f …'
 *
 * Every way of tests/ways, but only some of the commands for each: all of them
 * take minutes and are in tests/heavy/ways (`pnpm test:verify`). Which ones is
 * always the same. The commands are text for the rules. Nothing is run.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { judgeOne, stoppedFor, WAYS, writable, type Result } from './ways/every-way'
import { KNOWN_HOLES } from './ways/known-holes'
import { DICTIONARY, LISTS, publicList, readDictionary, type Case, type ListName } from './ways/lists'

const KINDS = [['stop', 'stopped'], ['run', 'runs']] as const
/** The commands take turns: so many ways for each, and each way gets its share. */
function someWays(kind: 'stop' | 'run', cases: Case[], waysForEach: number): { seen: Set<string>; result: Result } {
  const seen = new Set<string>()
  const result: Result = { written: 0, wrong: [], holes: {} }
  cases.forEach((c, k) => {
    for (let n = 0; n < waysForEach; n++) {
      const way = WAYS[(k * waysForEach + n) % WAYS.length]
      const before = result.written
      judgeOne(way, kind, c, result)
      if (result.written > before) seen.add(way.name)
    }
  })
  return { seen, result }
}

describe.skipIf(!LISTS)('the public lists, some of the commands in every way', () => {
  it.each(KINDS)('%s', (kind, name) => {
    const { seen, result } = someWays(kind, writable(publicList(name)), 2)
    expect(result.wrong.slice(0, 40), `${result.wrong.length} are wrong and not in ways/known-holes.ts`).toEqual([])
    // The ways are still written: most of them fit one of these commands.
    expect(result.written).toBeGreaterThan(kind === 'stop' ? 3500 : 1900)
    expect(seen.size).toBeGreaterThan(WAYS.length * 0.8)
  }, 120_000)
})

describe('the dictionary', () => {
  it.each(KINDS)('%s: as it is written, and in some ways', (kind, name) => {
    const cases = readDictionary(name)
    const asTyped = writable(cases).filter((c) => (stoppedFor(c.command).stopped.length > 0) !== (kind === 'stop'))
    expect(asTyped.map((c) => `${c.id}: ${c.command}`)).toEqual([])
    expect(someWays(kind, writable(cases), 8).result.wrong.slice(0, 40)).toEqual([])
  }, 120_000)

  it('is read from text and from JSON', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-dictionary-'))
    try {
      fs.writeFileSync(path.join(folder, 'README.md'), 'echo no')
      fs.writeFileSync(path.join(folder, 'stopped-a.txt'), 'echo 1\n===\necho 2\necho 3\r\n===\nPS> Get-Date\n')
      fs.writeFileSync(path.join(folder, 'stopped-b.json'), JSON.stringify(['echo 4', { id: 'x-1', command: 'echo 5', group: 'x' }]))
      fs.writeFileSync(path.join(folder, 'stopped-c.json'), JSON.stringify({ cases: [{ command: 'echo 6', shell: 'powershell' }] }))
      fs.writeFileSync(path.join(folder, 'runs.txt'), 'echo 7')
      const read = (name: ListName) => readDictionary(name, folder).map((c) => [c.id, c.shell, c.command])
      expect(read('stopped')).toEqual([
        ['stopped-a.txt:1', 'bash', 'echo 1'],
        ['stopped-a.txt:2', 'bash', 'echo 2\necho 3'],
        ['stopped-a.txt:3', 'powershell', 'Get-Date'],
        ['stopped-b.json:1', 'bash', 'echo 4'],
        ['x-1', 'bash', 'echo 5'],
        ['stopped-c.json:1', 'powershell', 'echo 6'],
      ])
      expect(read('runs')).toEqual([['runs.txt:1', 'bash', 'echo 7']])
      fs.writeFileSync(path.join(folder, 'stopped-d.json'), '{"rows":[]}')
      expect(() => read('stopped')).toThrow('stopped-d.json')
      expect(readDictionary('stopped', path.join(folder, 'none'))).toEqual([])
    } finally {
      fs.rmSync(folder, { recursive: true, force: true })
    }
    // The place that README.md there names.
    expect(fs.existsSync(path.join(DICTIONARY, 'README.md'))).toBe(true)
  })
})

describe('known-holes.ts', () => {
  it('names ways that there are, and says why', () => {
    const names = new Set(WAYS.map((w) => w.name))
    for (const h of KNOWN_HOLES) {
      expect(h.why.length, h.id).toBeGreaterThan(20)
      expect(Object.keys(h.counts).filter((w) => !names.has(w)), h.id).toEqual([])
    }
    expect(new Set(KNOWN_HOLES.map((h) => h.id)).size).toBe(KNOWN_HOLES.length)
    expect(names.size).toBe(WAYS.length)
  })
})
