import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { appendRecord, checkRecords, forgetRecords } from '../src/record-chain'

/** 0.7.0: records that show when they were changed afterwards. */
let root = ''
let home = ''
let file = ''
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-chain-'))
  home = path.join(root, 'home')
  file = path.join(root, 'project', '.velar', 'events.jsonl')
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }))

const add = (n: number, from = 0) => {
  for (let k = from; k < from + n; k++) appendRecord(file, { k, text: `行 ${k}` }, home)
}
const lines = () => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)
const put = (ls: string[]) => fs.writeFileSync(file, ls.map((l) => l + '\n').join(''))
const check = () => checkRecords(file, home)
const fine = { state: 'checked', broken: 0, restarts: 0, unlinked: 0, endMissing: false }

describe('an untouched file', () => {
  it('fits, line by line', () => {
    add(5)
    expect(check()).toMatchObject({ ...fine, lines: 5, linked: 5, older: 0, last: { n: 5 } })
    expect(lines().map((l) => JSON.parse(l).k)).toEqual([0, 1, 2, 3, 4])
  })

  it('no file and no records: nothing to check', () => {
    expect(check()).toMatchObject({ state: 'no-links', lines: 0, endMissing: null })
  })

  it('the key is random, 32 bytes, and only for its owner', () => {
    add(1)
    const key = path.join(home, '.velar', 'record-key')
    expect(fs.readFileSync(key, 'utf8')).toMatch(/^[0-9a-f]{64}\n$/)
    if (process.platform !== 'win32') expect(fs.statSync(key).mode & 0o777).toBe(0o600)
  })

  it('the name of the folder is not in the home folder', () => {
    add(1)
    expect(fs.readdirSync(path.join(home, '.velar', 'record-heads')).join()).toMatch(/^[0-9a-f]{32}\.json$/)
  })

  it('a text that looks like a link changes nothing', () => {
    add(1)
    appendRecord(file, { k: 1, text: '","chain":{"n":9,"mac":"' + 'a'.repeat(64) + '"}}' }, home)
    add(1, 2)
    expect(check()).toMatchObject({ ...fine, linked: 3 })
  })
})

describe('what was done to it shows', () => {
  beforeEach(() => add(6))
  it.each<[string, (ls: string[]) => string[]]>([
    ['a changed line', (ls) => ls.map((l, k) => (k === 2 ? l.replace('行 2', '行 9') : l))],
    ['a line taken out', (ls) => ls.filter((_, k) => k !== 3)],
    ['the first line taken out', (ls) => ls.slice(1)],
    ['two lines the other way round', (ls) => [ls[0], ls[2], ls[1], ...ls.slice(3)]],
    ['a line twice', (ls) => [...ls.slice(0, 3), ls[2], ...ls.slice(3)]],
    ['a changed number', (ls) => ls.map((l, k) => (k === 4 ? l.replace('"n":5', '"n":7') : l))],
  ])('%s', (_name, change) => {
    put(change(lines()))
    expect(check().broken).toBeGreaterThan(0)
  })

  it('a line put in without a link', () => {
    put([...lines().slice(0, 3), '{"k":99}', ...lines().slice(3)])
    expect(check()).toMatchObject({ broken: 0, unlinked: 1 })
  })

  it('a missing end, and a missing file', () => {
    put(lines().slice(0, 4))
    expect(check()).toMatchObject({ broken: 0, endMissing: true })
    fs.rmSync(file)
    expect(check()).toMatchObject({ state: 'checked', endMissing: true, lines: 0 })
  })

  it('a missing end does not heal when more is written', () => {
    put(lines().slice(0, 4))
    add(2, 6)
    expect(check()).toMatchObject({ broken: 1, endMissing: false })
  })

  it('all of it made anew on this computer fits again, but not a code noted before', () => {
    const noted = check().last as { n: number; mac: string }
    expect(checkRecords(file, home, { n: noted.n, mac: noted.mac.slice(0, 16) }).noted).toBe('fits')
    fs.rmSync(file)
    forgetRecords(file, home)
    add(6)
    // The same records give the same marks: with another content the code no longer fits.
    expect(check()).toMatchObject({ ...fine, linked: 6 })
    fs.rmSync(file)
    forgetRecords(file, home)
    add(6, 100)
    expect(check()).toMatchObject({ ...fine, linked: 6 })
    expect(checkRecords(file, home, { n: noted.n, mac: noted.mac.slice(0, 16) }).noted).toBe('not-found')
  })
})

describe('records from before 0.7.0, and other gaps', () => {
  it('older lines are counted, and fixed from the first link on', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '{"old":1}\n{"old":2}\n')
    add(2)
    expect(check()).toMatchObject({ ...fine, lines: 4, older: 2, linked: 2, last: { n: 4 } })
    put(lines().map((l) => l.replace('"old":1', '"old":7')))
    expect(check().broken).toBe(1)
  })

  it('without the key nothing can be said', () => {
    add(3)
    fs.rmSync(path.join(home, '.velar', 'record-key'))
    expect(check()).toMatchObject({ state: 'no-key', linked: 3, broken: 0 })
  })

  it('a moved folder begins again, and that is counted', () => {
    add(3)
    fs.renameSync(path.join(root, 'project'), path.join(root, 'moved'))
    file = path.join(root, 'moved', '.velar', 'events.jsonl')
    add(2, 3)
    expect(check()).toMatchObject({ broken: 0, restarts: 1, linked: 5, endMissing: false })
  })

  it('a hook that was cut off after its line: the next one still fits', () => {
    add(2)
    const heads = path.join(home, '.velar', 'record-heads')
    const head = path.join(heads, fs.readdirSync(heads)[0])
    const before = fs.readFileSync(head)
    add(1, 2)
    fs.writeFileSync(head, before)
    add(2, 3)
    expect(check()).toMatchObject({ broken: 0, endMissing: false, linked: 5 })
  })

  it('a folder that was moved, used there, and moved back', () => {
    add(3)
    const [here, there] = [path.join(root, 'project'), path.join(root, 'moved')]
    fs.renameSync(here, there)
    file = path.join(there, '.velar', 'events.jsonl')
    add(2, 3)
    fs.renameSync(there, here)
    file = path.join(here, '.velar', 'events.jsonl')
    add(2, 5)
    expect(check()).toMatchObject({ broken: 0, restarts: 1, linked: 7, endMissing: false, last: { n: 7 } })
  })

  it('a line that was cut off stays a line of its own', () => {
    add(2)
    fs.appendFileSync(file, '{"k":2,"te')
    add(1, 3)
    expect(lines()).toHaveLength(4)
    expect(check()).toMatchObject({ broken: 0, unlinked: 1, linked: 3, endMissing: false })
  })

  describe('with the key of another computer', () => {
    const other = () => path.join(root, 'other-home')

    it('nobody is accused of a change', () => {
      add(3)
      // The key is there because Velar is used on that computer too.
      appendRecord(path.join(root, 'something-else', 'events.jsonl'), { k: 0 }, other())
      expect(checkRecords(file, other())).toMatchObject({ state: 'no-key', linked: 3, foreign: 3, broken: 0, endMissing: null })
      appendRecord(file, { k: 3 }, other())
      expect(checkRecords(file, other())).toMatchObject({ state: 'checked', linked: 4, foreign: 3, broken: 0, restarts: 0, endMissing: false })
    })

    it('two computers that write in turn', () => {
      for (let k = 0; k < 6; k++) appendRecord(file, { k }, k % 2 ? other() : home)
      for (const h of [home, other()]) expect(checkRecords(file, h)).toMatchObject({ broken: 0, linked: 6, foreign: 3, endMissing: false })
    })

    it('a new key, after the old one was lost', () => {
      add(3)
      fs.rmSync(path.join(home, '.velar', 'record-key'))
      add(2, 3)
      expect(check()).toMatchObject({ state: 'checked', foreign: 3, linked: 5, broken: 0, endMissing: false })
    })

    it('lines that only say they have another key do not hide a change', () => {
      add(6)
      const say = (l: string) => l.replace(/"key":"[0-9a-f]{8}"/, '"key":"00000000"')
      const all = lines()
      put(all.map((l, k) => (k === 2 ? say(l) : l)))
      expect(check().broken).toBe(1)
      put(all.map(say))
      expect(check()).toMatchObject({ foreign: 6, endMissing: true })
    })
  })

  it('a noted record that was changed itself is told apart from a change elsewhere', () => {
    add(6)
    const at = (JSON.parse(lines()[3]) as { chain: { n: number; mac: string } }).chain
    const noted = () => checkRecords(file, home, { n: at.n, mac: at.mac.slice(0, 16) }).noted
    expect(noted()).toBe('fits')
    const all = lines()
    put(all.map((l, k) => (k === 1 ? l.replace('行 1', '行 9') : l)))
    expect(noted()).toBe('fits')
    put(all.map((l, k) => (k === 3 ? l.replace('行 3', '行 9') : l)))
    expect(noted()).toBe('altered')
    put(all.slice(0, 3))
    expect(noted()).toBe('not-found')
  })

  it('is written all the same when the home folder cannot be used', () => {
    fs.writeFileSync(home, 'a file, not a folder')
    add(2)
    expect(lines()).toEqual(['{"k":0,"text":"行 0"}', '{"k":1,"text":"行 1"}'])
    expect(check()).toMatchObject({ state: 'no-links', older: 2 })
  })

  it('a lock left behind is taken over', () => {
    add(1)
    const heads = path.join(home, '.velar', 'record-heads')
    const name = path.join(heads, `${fs.readdirSync(heads)[0]}.lock`)
    fs.writeFileSync(name, '')
    fs.utimesSync(name, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000))
    add(1, 1)
    expect(check()).toMatchObject({ ...fine, linked: 2 })
    expect(fs.existsSync(name)).toBe(false)
  })
})

it('twelve hooks at the same time: every record is there, and the chain holds', async () => {
  const js = path.resolve(__dirname, '..', 'dist', 'record-chain.js')
  const script = `const { appendRecord } = require(${JSON.stringify(js)}); for (let k = 0; k < 5; k++) appendRecord(${JSON.stringify(file)}, { who: process.pid, k }, ${JSON.stringify(home)})`
  await Promise.all(Array.from({ length: 12 }, () => new Promise<void>((done, fail) => spawn(process.execPath, ['-e', script]).on('close', (c) => (c === 0 ? done() : fail(new Error(String(c))))))))
  const r = check()
  expect(lines()).toHaveLength(60)
  expect(r).toMatchObject({ state: 'checked', broken: 0, restarts: 0 })
  expect(r.linked + r.unlinked).toBe(60)
}, 30_000)
