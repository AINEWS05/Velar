import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { classifyPayload } from '../../cli/src/classify'
import { evaluate } from '../src/index'
import { fastestMs } from './speed'

/**
 * Deletions, judged by where they end up (2026-12-29): one file outside the
 * project is stopped, `cd sub && rm -rf ../dist` and `find … -delete` inside it
 * go through. With folders that are really there; more shapes are in
 * `cases/*.txt`. The commands under test are only judged; what runs here is the
 * git that sets the folders up.
 */
let tmp: string
let repo: string
const git = (dir: string, ...args: string[]) =>
  execFileSync('git', args, { cwd: dir, stdio: 'ignore', env: { ...process.env, GIT_CONFIG_GLOBAL: path.join(tmp, 'none'), GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@example.com', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@example.com' } })
const write = (file: string, text = 'x\n') => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}
const judge = (command: string, cwd = repo) => evaluate(classifyPayload({ tool_name: 'Bash', tool_input: { command }, cwd }).operation)
const stops = (command: string, ruleId: string, cwd = repo) => expect(judge(command, cwd), command).toEqual({ ruleId, riskLevel: 'critical' })
const runs = (command: string, cwd = repo) => expect(judge(command, cwd).riskLevel, command).not.toBe('critical')

const OUTSIDE = 'rm-recursive-risky-target'

/** Not under /tmp, where everything may be deleted, and not under node_modules, which can be made again. */
beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(__dirname, '.lands-')))
  repo = path.join(tmp, 'repo')
  for (const f of ['src/a.ts', 'src/b.map', 'packages/web/a.ts', 'dist/a.js', 'a.txt']) write(path.join(repo, f))
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'first')
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }))

describe('../ after cd', () => {
  it('comes back into the project, or does not', () => {
    runs('cd packages/web && rm -rf ../../dist')
    stops('cd packages/web && rm -rf ../../../dist', 'rm-rf-risky-path')
    runs('cd packages && rm -rf ../dist')
    stops('cd packages && rm -rf ..', 'rm-rf-risky-path')
  })

  it('a folder that is not there: the cd fails, and with `;` the rm runs all the same', () => {
    runs('cd packages/web; rm -rf ../../dist')
    stops('cd packages/api; rm -rf ../../dist', 'rm-rf-risky-path')
    runs('cd packages/api && rm -rf ../../dist')
  })

  it('a link leads to another place', () => {
    write(path.join(tmp, 'other', 'web', 'a.ts'))
    fs.symlinkSync(path.join(tmp, 'other', 'web'), path.join(repo, 'linked'))
    stops('cd linked && rm -rf ../dist', 'rm-rf-risky-path')
    runs('cd src && rm -rf ../dist')
  })

  it('what it comes back to has changes that git does not have yet', () => {
    runs('cd dist && rm -rf ../src')
    fs.appendFileSync(path.join(repo, 'src/a.ts'), 'more\n')
    stops('cd dist && rm -rf ../src', 'git-reset-hard-unsaved')
    stops('cd dist; rm -rf ../src', 'git-reset-hard-unsaved')
    runs('cd src && rm -rf ../dist')
  })

  it('from a folder of the project that the session is already in', () => {
    runs('rm -rf ../../dist', path.join(repo, 'packages', 'web'))
    stops('rm -rf ../../../dist', 'rm-rf-risky-path', path.join(repo, 'packages', 'web'))
  })
})

describe('one file', () => {
  it('in another repository, and in another working tree of this one', () => {
    const tree = path.join(tmp, 'tree')
    git(repo, 'worktree', 'add', '-q', '-b', 'x', tree)
    const other = path.join(tmp, 'other')
    write(path.join(other, 'a.txt'))
    git(other, 'init', '-q')
    runs(`rm ${tree}/a.txt`)
    runs(`cd ${tree} && rm -f src/a.ts`)
    stops(`rm ${other}/a.txt`, OUTSIDE)
    stops(`cd ${other} && rm -f a.txt`, OUTSIDE)
    // A folder that only says that it belongs to this repository.
    fs.rmSync(path.join(other, '.git'), { recursive: true })
    write(path.join(other, '.git'), `gitdir: ${path.join(repo, '.git', 'worktrees', 'tree')}\n`)
    stops(`rm ${other}/a.txt`, OUTSIDE)
  })

  it('temporary folders', () => {
    for (const f of ['/tmp/a', '/var/tmp/a', '/dev/shm/a', '/private/tmp/a', '/var/folders/a/b/T/c', path.join(os.tmpdir(), 'a')]) runs(`rm -f ${f}`)
    for (const f of ['/tmp/../etc/a', '/var/tmp/../lib/a', '/tmpx/a', '/var/lib/a']) stops(`rm -f ${f}`, OUTSIDE)
  })
})

describe('find … -delete', () => {
  it('changes that git does not have yet are not deleted, the rest is', () => {
    runs("find src -name '*.ts' -delete")
    runs('find src -type f -delete')
    fs.appendFileSync(path.join(repo, 'src/a.ts'), 'more\n')
    stops("find src -name '*.ts' -delete", 'git-reset-hard-unsaved')
    stops("find . -name '*.ts' -delete", 'git-reset-hard-unsaved')
    stops('find src -type f -delete', 'git-reset-hard-unsaved')
    stops("find src -name '*.ts' -exec rm {} +", 'git-reset-hard-unsaved')
    runs("find src -name '*.map' -delete")
    runs("find packages -name '*.ts' -delete")
    runs("git stash && find src -name '*.ts' -delete")
  })

  it('not the whole project, and not what git and the agents keep in it', () => {
    for (const c of ['find . -delete', 'find . -type f -delete', "find . -name '*' -delete", 'find REPO -type f -delete', "find .git -name '*.pack' -delete", 'find .claude -type f -delete', "find . -name 'settings.json' -delete"]) {
      expect(judge(c.replace('REPO', repo)).riskLevel, c).toBe('critical')
    }
  })
})

describe('a project that lies in a folder where things may be deleted', () => {
  // The folders need not exist.
  it.each(['/tmp/w/proj', '/home/u/build/proj', '/home/u/node_modules/x', '/var/tmp/w/proj'])('%s', (cwd) => {
    for (const c of ['find . -type f -delete', `find ${cwd} -type f -delete`, `find ${cwd} -delete`, "find . -name '*' -exec rm -f {} \\;", `find ${path.dirname(cwd)} -type f -delete`, 'find .. -type f -delete']) stops(c, 'find-delete', cwd)
    for (const c of ['cd sub && rm -rf ..', 'cd sub && rm -rf ../../x', 'rm -rf ..', 'rm -rf ../x']) stops(c, 'rm-rf-risky-path', cwd)
    for (const c of ['find src -type f -delete', "find . -name '*.log' -delete", 'cd sub && rm -rf ../dist', 'rm a.txt']) runs(c, cwd)
  })

  it('/tmp itself, and a folder of it', () => {
    for (const c of ['find /tmp -type f -delete', 'find /tmp -delete', 'cd /tmp && find . -type f -delete']) stops(c, 'find-delete', '/home/u/proj')
    for (const c of ['find /tmp/a -type f -delete', "find /tmp -name 'velar-*' -delete", 'cd /tmp/a && find . -type f -delete']) runs(c, '/home/u/proj')
  })
})

it('a line made to be slow', () => {
  const cd = `${'cd src && cd .. && '.repeat(400)}rm -rf ../x`
  const many = Array.from({ length: 400 }, (_, i) => `cd src && rm -rf ../d${i} && cd ..`).join(' && ')
  const files = `rm ${Array.from({ length: 3000 }, (_, i) => `/srv-${i}/../tmp/a${i}`).join(' ')}`
  for (const line of [cd, many, files]) expect(fastestMs(1500, (mark) => void judge(mark + line))).toBeLessThan(1500)
}, 30_000)
