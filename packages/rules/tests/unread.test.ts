import { readFileSync } from 'node:fs'
import * as path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { evaluate, providePowerShellModule } from '../src/index'
import * as analyzer from '../src/powershell-analysis'
import { failedReaders } from '../src/unread'

/**
 * A reader that fails has read nothing (unread.ts): it neither ends the hook
 * nor lets anything through (2026-12-29). The readers are broken here on
 * purpose, one after the other. Every line is only judged, never run.
 */
let broken = ''
const parts = Object.fromEntries(
  Object.entries(analyzer.allParts).map(([name, part]) => [
    name,
    Object.fromEntries(
      Object.entries(part).map(([key, value]) => [
        key,
        typeof value !== 'function' ? value : (...args: never[]) => {
          if (broken === name) throw new RangeError('Maximum call stack size exceeded')
          return (value as (...a: never[]) => unknown)(...args)
        },
      ]),
    ),
  ]),
)
providePowerShellModule({ ...analyzer, allParts: parts as unknown as typeof analyzer.allParts })

let line = 0
/** The analysis of a line is kept by its text, so each one is a new one. */
const judge = (command: string) => evaluate({ operationType: 'bash', command: `: ${++line}; ${command}`, cwd: '/home/u/proj' })
const cases = (name: string) => readFileSync(path.join(__dirname, 'cases', name), 'utf8').replace(/\n$/, '').split('\n===\n').filter((c) => !c.startsWith('PS> '))
const python = (body: string) => `python3 - <<'EOF'\n${body}\nEOF`

afterEach(() => {
  broken = ''
})

describe('a function that calls itself', () => {
  const walk = (last: string) => `import json\ndef walk(v):\n    if isinstance(v, dict):\n        return {k: walk(x) for k, x in v.items()}\n    if isinstance(v, list):\n        return [walk(x) for x in v]\n    return v\n${last}`
  it.each([
    ['a dictionary and a list', walk("x = walk(json.load(open('a.json')))\nx['.env'] = 1\nprint(open('b.txt').read())"), walk("print(open(walk(['.env'])[0]).read())")],
    ['only a list', "def f(x):\n    return [f(y) for y in x]\ny = {'.env': 1}\nprint(open(f(['a.txt'])[0]).read())", "def f(x):\n    return [f(y) for y in x] or '.env'\nprint(open(f(['a'])[0]).read())"],
    ['two that call each other', "def a(x):\n    return {'k': b(x)}\ndef b(x):\n    return [a(x)] or 'a.txt'\ny = {'.env': 1}\nprint(open(a('b.txt')['k']).read())", "def a(x):\n    return {'k': b(x)}\ndef b(x):\n    return [a(x)] or '.env'\nprint(open(a('b.txt')['k']).read())"],
  ])('%s', (_, runs, stopped) => {
    const before = failedReaders().length
    expect(judge(python(runs)).riskLevel).not.toBe('critical')
    expect(judge(python(stopped)).ruleId).toBe('bash-env-file-reference')
    expect(failedReaders().slice(before)).toEqual([])
  })

  it('one that goes deeper each time is not followed', () => {
    const before = failedReaders().length
    expect(judge(python("def f(x):\n    return f(x)[0]\ny = {'.env': 1}\nprint(open(f(['a.txt'])).read())")).riskLevel).toBe('critical')
    expect(failedReaders().slice(before)).toEqual([])
  })
})

describe('programs and texts that go very deep', () => {
  const deep = (open: string, middle: string, close: string, n = 30_000) => open.repeat(n) + middle + close.repeat(n)
  it.each([
    ['Python', python(`x = ${deep('[', "'.env'", ']')}\nprint(open('a.txt').read(), x)`)],
    ['JavaScript', `node - <<'EOF'\nconst x = ${deep('[', "'.env'", ']')}\nconsole.log(require('fs').readFileSync('a.txt', 'utf8'), x)\nEOF`],
    ['a template in a template', `node - <<'EOF'\nconsole.log(${deep('`${', '1', '}`', 5000)}, '.env')\nEOF`],
    ['Perl', `perl -e 'print ${deep('(', '1', ')')}'`],
    ['SQL', `psql "$DATABASE_URL" -c "SELECT ${deep('(', '1', ')')} AS a, 'DROP TABLE users'"`],
    ['the shell', `echo ${deep('$(echo ', 'a', ')', 3000)}`],
    ['brackets of the shell', deep('( ', 'echo a', ' )', 3000)],
  ])('%s', (_, command) => {
    expect(() => judge(command)).not.toThrow()
    // What stands behind it is seen all the same.
    expect(judge(`${command}\nrm -rf ~`).riskLevel).toBe('critical')
  }, 60_000)
})

describe('a reader that fails', () => {
  const stopped = cases('stopped.txt')
  const runs = cases('runs.txt')
  it.each(Object.keys(parts))('%s: nothing ends the hook, and nothing dangerous goes through', (name) => {
    broken = name
    const before = failedReaders().length
    expect(stopped.filter((c) => judge(c).riskLevel !== 'critical')).toEqual([])
    for (const c of runs) judge(c)
    expect(failedReaders().length).toBeGreaterThan(before)
  }, 120_000)

  it('without one, none fails on the lists', () => {
    const before = failedReaders().length
    for (const c of [...stopped, ...runs]) judge(c)
    expect(failedReaders().slice(before)).toEqual([])
  }, 60_000)
})
