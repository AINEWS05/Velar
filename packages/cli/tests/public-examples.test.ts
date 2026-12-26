/**
 * The examples and the test lists for other tools (2026-12-26) are part of the
 * public repository, next to the packages. In the development repository their
 * source is `public-mirror/`. Here they are run, against the built CLI.
 *
 * Nothing dangerous runs: the examples hand commands to `velar explain`, the
 * lists go to the rules as text, and `init` works in a temporary project with
 * a temporary home folder.
 */
import { spawnSync, type SpawnSyncReturns } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as rules from '@usevelar/rules'

const ROOT = path.join(__dirname, '..', '..', '..')
const PUBLIC = [path.join(ROOT, 'public-mirror'), ROOT].find((d) => fs.existsSync(path.join(d, 'examples')) && fs.existsSync(path.join(d, 'conformance')))
const CLI = path.join(ROOT, 'packages', 'cli', 'dist', 'index.js')
const inPublic = (...p: string[]) => path.join(PUBLIC ?? ROOT, ...p)

let tmp = ''
beforeAll(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-examples-')) })
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }))

const node = (args: string[], options: { cwd?: string; input?: string; env?: Record<string, string> } = {}): SpawnSyncReturns<string> =>
  spawnSync(process.execPath, args, { encoding: 'utf8', cwd: options.cwd ?? tmp, input: options.input, env: { ...process.env, VELAR_CLI: CLI, VELAR_LANG: 'en', ...options.env } })

describe.skipIf(!PUBLIC)('examples', () => {
  it('backup-page: the three steps are stopped, an everyday push goes through', () => {
    const r = node([inPublic('examples', 'backup-page', 'try.mjs')])
    expect(r.stdout.match(/^stopped /gm), r.stdout + r.stderr).toHaveLength(3)
    expect(r.stdout.match(/^runs /gm)).toHaveLength(1)
    expect(r.status).toBe(0)
  })

  it('ci: passes for the list as it is, fails for a verdict that is not the expected one', () => {
    const check = inPublic('examples', 'ci', 'check.mjs')
    const good = node([check])
    expect(good.status, good.stdout + good.stderr).toBe(0)
    const other = path.join(tmp, 'other.txt')
    fs.writeFileSync(other, 'runs npm test\nruns cat .env\n')
    const bad = node([check, other])
    expect(bad.stdout).toMatch(/^WRONG stopped +cat \.env/m)
    expect(bad.status).toBe(1)
    fs.writeFileSync(other, 'maybe npm test\n')
    expect(node([check, other]).status).toBe(2)
    fs.writeFileSync(other, '# nothing\n')
    expect(node([check, other]).status).toBe(2)
  })

  it('team: after the scripts of the example, the hook stops and lets through, and git sees nothing new', () => {
    const project = path.join(tmp, 'team')
    const home = path.join(tmp, 'team-home')
    fs.mkdirSync(home)
    fs.cpSync(inPublic('examples', 'team'), project, { recursive: true })
    const { scripts } = JSON.parse(fs.readFileSync(path.join(project, 'package.json'), 'utf8')) as { scripts: Record<string, string> }
    const git = (...args: string[]) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: project, encoding: 'utf8' })
    git('init', '-q', '.')
    git('add', '-A')
    git('commit', '-q', '-m', 'team')
    // `velar` of the scripts is the CLI built here, not one from npm.
    const run = (script: string) => {
      const [name, ...args] = scripts[script].split(' ')
      expect(name).toBe('velar')
      return node([CLI, ...args], { cwd: project, env: { HOME: home, USERPROFILE: home } })
    }
    const init = run('velar:init')
    expect(init.status, init.stdout + init.stderr).toBe(0)
    expect(run('velar:test').status).toBe(0)
    const ask = (command: string) => node([CLI, 'hook', 'pre-tool-use'], { cwd: project, env: { HOME: home, USERPROFILE: home }, input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: project }) })
    expect(ask('git push backup --all').status).toBe(2)
    expect(ask('npm test').status).toBe(0)
    expect(git('status', '--short').stdout).toBe('')
  }, 60_000)
})

describe.skipIf(!PUBLIC)('conformance lists', () => {
  it('are what the test lists of the rules say now', async () => {
    const { outOfDate } = await import(/* @vite-ignore */ pathToFileURL(inPublic('conformance', 'generate.mjs')).href)
    expect(outOfDate(rules), 'run: node public-mirror/conformance/generate.mjs (public repository: node conformance/generate.mjs)').toEqual([])
  })

  it('ids are unique', () => {
    for (const list of ['stopped', 'runs']) {
      const { cases } = JSON.parse(fs.readFileSync(inPublic('conformance', `${list}.json`), 'utf8')) as { cases: Array<{ id: string }> }
      expect(new Set(cases.map((c) => c.id)).size, list).toBe(cases.length)
    }
  })

  const RUN = inPublic('conformance', 'run.mjs')
  it('Velar answers every case as expected', () => {
    const r = node([RUN, '--', process.execPath, inPublic('conformance', 'velar.mjs')])
    expect(r.status, r.stdout.slice(0, 2000) + r.stderr).toBe(0)
    expect(r.stdout).toMatch(/^stopped: (\d+) of \1 as expected\nruns: (\d+) of \2 as expected\n$/)
  }, 60_000)

  it('a judge that lets everything through fails, one that says nothing is not counted as right', () => {
    const judge = path.join(tmp, 'lets-all.cjs')
    fs.writeFileSync(judge, "require('node:readline').createInterface({ input: process.stdin }).on('line', (l) => console.log(JSON.stringify({ id: JSON.parse(l).id, verdict: 'run' })))\n")
    const all = node([RUN, '--shell', 'powershell', '--', process.execPath, judge])
    expect(all.stdout).toMatch(/^stopped: 0 of /m)
    expect(all.status).toBe(1)
    expect(node([RUN, '--only', 'runs', '--', process.execPath, '-e', 'process.stdin.resume()']).status).toBe(2)
    expect(node([RUN, '--', path.join(tmp, 'no-such-program')]).status).toBe(2)
  }, 60_000)
})
