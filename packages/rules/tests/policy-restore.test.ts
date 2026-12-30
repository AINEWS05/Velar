import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import type { NormalizedOperation } from '@usevelar/shared'
import { evaluate } from '../src/index'
import { takesPolicyBack } from '../src/policy-restore'

/**
 * git takes a person's change of velar.yaml back (policy-restore.ts), in
 * repositories made for this test. The commands are only judged. What git
 * answers does not depend on the settings of whoever runs the test.
 */
const roots: string[] = []
let repo = ''
const env = { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_SYSTEM: os.devNull, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' }
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
const put = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true })
  fs.writeFileSync(path.join(repo, file), text)
}
const commit = (message: string) => (git('add', '-A'), git('commit', '-q', '-m', message))

/** main: velar.yaml with an exception, and before that one without. */
beforeEach(() => {
  repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'velar-restore-')))
  roots.push(repo)
  git('init', '-q', '-b', 'main')
  put('velar.yaml', 'version: 1\n')
  put('src/a.ts', 'a\n')
  commit('one')
  put('velar.yaml', 'version: 1\nexceptions: []\n')
  commit('two')
  git('branch', 'same')
})
afterAll(() => roots.forEach((r) => fs.rmSync(r, { recursive: true, force: true, maxRetries: 5 })))

const op = (command: string, cwd = repo): NormalizedOperation => ({ operationType: 'bash', command, cwd })
const stopped = (command: string, cwd = repo) => evaluate(op(command, cwd)).ruleId === 'velar-self-protection'
const stops = (commands: string[], cwd = repo) => commands.forEach((c) => expect(stopped(c, cwd), c).toBe(true))
const passes = (commands: string[], cwd = repo) => commands.forEach((c) => expect(stopped(c, cwd), c).toBe(false))

/** Undoes everything in the working tree. */
const ALL = [
  'git checkout -- .', 'git checkout .', 'git checkout -f', 'git checkout -f main', 'git checkout --force same', 'git checkout HEAD -- .', 'git checkout HEAD .', "git checkout -- '*.yaml'", 'git checkout -- $FILES',
  'git restore .', 'git restore -- .', 'git restore -SW .', 'git restore --source HEAD .', 'git restore :/',
  'git stash', 'git stash push', 'git stash -k', 'git stash push -m wip', 'git stash save wip', 'git stash -- .', 'git stash && git pull && git stash pop',
  'git reset --hard', 'git reset --hard HEAD', 'git reset --hard same', 'git switch -f same', 'git switch --discard-changes same', 'git checkout-index -f -a',
  'git diff --name-only | xargs git checkout --', "sh -c 'git checkout -- .'", 'git -c color.ui=false checkout -- .', 'git -c core.autocrlf=false checkout -- .', 'npm test; git stash',
]

describe('a change of velar.yaml that is not committed', () => {
  it('is not thrown away: an exception that was deleted, a rule that was added, the whole file', () => {
    for (const text of ['version: 1\n', 'version: 1\nexceptions: []\nrules: []\n', null]) {
      if (text === null) fs.rmSync(path.join(repo, 'velar.yaml'))
      else put('velar.yaml', text)
      stops(ALL)
    }
  })

  it('the same commands pass when velar.yaml has no change, whatever else has', () => {
    put('src/a.ts', 'b\n')
    put('new.txt', 'x\n')
    passes([...ALL, 'git clean -fd', 'git stash -u'])
  })

  it('what leaves it alone passes', () => {
    put('velar.yaml', 'version: 1\n')
    put('src/a.ts', 'b\n')
    passes([
      'git checkout -- src', 'git checkout src/a.ts', "git checkout -- . ':!velar.yaml'", "git restore . ':(exclude)velar.yaml'", 'git restore src', 'git restore --staged .', 'git restore -S .',
      'git stash push -- src', "git stash push -- . ':!velar.yaml'", 'git stash list', 'git stash pop', 'git stash show -p', 'git checkout same', 'git checkout -b other', 'git switch same', 'git switch -c other',
      'git reset', 'git reset HEAD~1', 'git reset --soft HEAD~1', 'git add -A', 'git commit -am "drop the exception"', 'git diff', 'git status', 'git clean -fd', 'git clean -n', 'git log -- velar.yaml', 'git show HEAD~1:velar.yaml',
    ])
    // In a folder below, `.` is that folder.
    passes(['git checkout -- .', 'git restore .', 'git stash push -- .'], path.join(repo, 'src'))
    stops(['git checkout -- ..', 'git stash', 'git checkout -- :/'], path.join(repo, 'src'))
    stops(['git -C .. checkout -- .', 'cd .. && git checkout -- .'], path.join(repo, 'src'))
  })

  it('added with `git add`: only what takes it from there', () => {
    put('velar.yaml', 'version: 1\n')
    git('add', 'velar.yaml')
    passes(['git checkout -- .', 'git restore .'])
    stops(['git checkout HEAD -- .', 'git restore -SW .', 'git stash', 'git reset --hard'])
  })

  it('a file that git does not know yet', () => {
    git('rm', '-q', '--cached', 'velar.yaml')
    git('commit', '-q', '-m', 'three')
    stops(['git clean -fd', 'git clean -f', 'git stash -u', 'git stash --include-untracked', 'git stash -a'])
    passes(['git clean -fd src', 'git clean -nd', "git clean -fd -- ':!velar.yaml'", 'git stash', 'git checkout -- .'])
  })

  it('a velar.yaml further down', () => {
    put('packages/a/velar.yaml', 'version: 1\n')
    commit('three')
    put('packages/a/velar.yaml', 'version: 1\nrules: []\n')
    stops(['git stash', 'git checkout -- packages', 'git checkout -- .'])
    passes(['git checkout -- src'])
  })
})

describe('an older version of velar.yaml', () => {
  it('by name: never, changed or not', () => {
    stops([
      'git checkout HEAD~1 -- velar.yaml', 'git checkout HEAD~1 velar.yaml', 'git checkout -- velar.yaml', 'git checkout velar.yaml', 'git checkout main -- src velar.yaml', 'git checkout HEAD~1 -- ./velar.yaml', 'git checkout HEAD~1 -- :/velar.yaml',
      'git restore velar.yaml', 'git restore --source=HEAD~1 velar.yaml', 'git restore -s HEAD~1 -- velar.yaml', 'git restore -sHEAD~1 velar.yaml', 'git stash push velar.yaml', 'git stash push -- velar.yaml', 'git checkout --ours velar.yaml',
      'git show HEAD~1:velar.yaml > velar.yaml', 'git checkout-index -f velar.yaml',
    ])
    stops(['git checkout HEAD~1 -- ../velar.yaml'], path.join(repo, 'src'))
    passes(['git restore --staged velar.yaml', 'git diff HEAD~1 -- velar.yaml', 'git add velar.yaml', 'git commit velar.yaml -m x', 'git blame velar.yaml'])
  })

  it('with everything else: only when it is another one', () => {
    stops(['git checkout HEAD~1 -- .', 'git checkout HEAD~1 .', 'git restore --source=HEAD~1 .', "git checkout HEAD~1 -- '*.yaml'"])
    passes(['git checkout HEAD~1 -- src', 'git checkout same -- .', 'git checkout HEAD -- .', 'git restore --source=same .', 'git checkout HEAD~1', 'git switch --detach HEAD~1', 'git revert HEAD', 'git reset --hard HEAD~1'])
  })
})

describe('where git cannot be asked', () => {
  it('stops where there is a velar.yaml, and nowhere else', () => {
    // A repository that is named in another way.
    const command = 'GIT_DIR=/nowhere/x git checkout -- .'
    expect(takesPolicyBack(op(command))).toBe('unknown')
    const plain = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'velar-plain-')))
    roots.push(plain)
    passes([command, 'git stash', 'git checkout -- .'], plain)
  })

  it('a filter of the repository is not started', () => {
    const trace = path.join(repo, 'ran')
    put('.gitattributes', '*.yaml filter=x\n')
    commit('three')
    git('config', 'filter.x.clean', `sh -c 'touch "${trace}"; cat'`)
    git('config', 'core.fsmonitor', `touch "${trace}"`)
    put('velar.yaml', 'version: 1\n')
    stops(['git checkout -- .', 'git checkout HEAD~1 -- .', 'git stash'])
    expect(fs.existsSync(trace)).toBe(false)
  })
})
