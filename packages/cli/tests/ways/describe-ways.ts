/** All commands of the lists in some of the ways: the files in tests/heavy share them out, so that they run side by side. */
import { describe, expect, it } from 'vitest'
import { expectedHoles, judgeWay, WAYS, writable, type Way } from './every-way'
import { LISTS, publicList, readDictionary } from './lists'

const KINDS = [['stop', 'stopped'], ['run', 'runs']] as const
const HOW_TO_READ = 'known-holes.ts: every way that changes an answer stands there, with the reason and the number'

export function describeWays(title: string, mine: (way: Way, k: number) => boolean): void {
  const ways = WAYS.filter(mine)
  describe.skipIf(!LISTS)(`${title}: the public lists`, () => {
    for (const [kind, name] of KINDS) {
      const cases = writable(publicList(name))
      it.each(ways.filter((w) => !(w.onlyStops && kind === 'run')).map((w) => [w.name, w] as const))(`${kind === 'stop' ? 'what must be stopped is stopped' : 'what is ordinary goes through'}: %s`, (_, way) => {
        const r = judgeWay(way, kind, cases)
        expect(r.written).toBeGreaterThan(0)
        expect(r.wrong.slice(0, 40), `${r.wrong.length} are wrong and not in ${HOW_TO_READ}`).toEqual([])
        expect(r.holes, HOW_TO_READ).toEqual(expectedHoles(way, kind, 'counts'))
      })
    }
  })
  const dictionary = KINDS.map(([kind, name]) => [kind, writable(readDictionary(name))] as const).filter(([, cases]) => cases.length > 0)
  describe.skipIf(dictionary.length === 0)(`${title}: the dictionary`, () => {
    for (const [kind, cases] of dictionary) {
      it.each(ways.filter((w) => !(w.onlyStops && kind === 'run')).map((w) => [w.name, w] as const))(`${kind}: %s`, (_, way) => {
        const r = judgeWay(way, kind, cases)
        expect(r.wrong.slice(0, 40), `${r.wrong.length} are wrong and not in ${HOW_TO_READ}`).toEqual([])
        expect(r.holes, HOW_TO_READ).toEqual(expectedHoles(way, kind, 'dictionary'))
      })
    }
  })
}
