import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { NormalizedOperation } from '@usevelar/shared'
import { policyCommand } from '../src/commands/policy'
import { loadPolicy } from '../src/policy'
import { policyChecks } from '../src/policy-check'
import { policyFor } from '../src/policy-find'
import { readTrust, trustFile } from '../src/policy-trust'
import { branchOf } from '../src/policy-watch'

/**
 * An exception that a person took out does not come back with the file
 * (policy-watch.ts). In pairs: what ends a confirmation, and what does not,
 * above all another branch and back. `agent()` is what a hook does before every
 * operation; the git commands here are run by the test, in its own folder.
 */
const DAY = 86_400_000
const dateIn = (days: number) => new Date(Date.now() + days * DAY).toISOString().slice(0, 10)
const EXCEPTION = `  - rule: npm-publish\n    command: npm publish --tag next\n    reason: わけ\n    until: ${dateIn(20)}\n`
const RULE = 'rules:\n  - id: user-a\n    risk: critical\n    reason: わけ\n    match:\n      command_contains: aaa\n'
const WITH = `version: 1\nexceptions:\n${EXCEPTION}`
const WITHOUT = 'version: 1\n'

let root = ''
let home = ''
let cwd = ''
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'velar-watch-')))
  home = path.join(root, 'home')
  cwd = path.join(root, 'proj')
  fs.mkdirSync(home)
  fs.mkdirSync(path.join(cwd, 'src'), { recursive: true })
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }))

const env = { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_SYSTEM: os.devNull, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' }
const git = (...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
const file = () => path.join(cwd, 'velar.yaml')
const write = (text: string) => fs.writeFileSync(file(), text)
const commit = (text: string) => (write(text), git('add', '-A'), git('commit', '-q', '-m', 'x'))

const op = (command: string): NormalizedOperation => ({ operationType: 'bash', command, cwd })
/** A hook runs before the command; what it says. */
const agent = async (command = 'npm test', from = cwd) => (await policyFor(from, home))?.judge(op(command)).riskLevel
const holds = async () => (await agent('npm publish --tag next')) === 'allow'
const lines = () => fs.readFileSync(trustFile(home), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { type: string })

async function policy(...args: string[]) {
  const out: string[] = []
  const asked: string[] = []
  const print = (l: string) => void out.push(l)
  const code = await policyCommand(args, { cwd, home, env: {}, language: 'ja', isInteractive: true, prompt: async (q) => (asked.push(q), q.includes('[y/N]') ? 'y' : 'ためし'), print, printError: print })
  return { code, text: out.join('\n'), asked }
}
const trust = () => policy('trust')

/** main: without, then with the exception, which is confirmed. `old` has the first. */
async function repository() {
  git('init', '-q', '-b', 'main')
  commit(WITHOUT)
  git('branch', 'old')
  commit(WITH)
  expect((await trust()).code).toBe(0)
  expect(await holds()).toBe(true)
}

describe('a person takes the exception out, and git puts the file back', () => {
  /** As it was tried: committed, confirmed, taken out by a person, `git checkout -- .` by an agent. */
  it('git checkout -- . is stopped, and would not bring the exception back', async () => {
    await repository()
    write(WITHOUT)
    const p = (await policyFor(cwd, home))!
    expect(p.judge(op('git checkout -- .'))).toEqual({ ruleId: 'velar-self-protection', riskLevel: 'critical' })
    expect(p.stopMessage('velar-self-protection', op('git checkout -- .'), 'ja')).toContain("git checkout -- . ':!velar.yaml'")
    expect(p.stopMessage('velar-self-protection', op('velar uninstall'), 'ja')).not.toContain(':!velar.yaml')
    git('checkout', '--', '.')
    expect(fs.readFileSync(file(), 'utf8')).toBe(WITH)
    expect(await holds()).toBe(false)
    // A new confirmation, and it holds.
    expect((await trust()).code).toBe(0)
    expect(await holds()).toBe(true)
  })

  it('nor any other way back, also one that nothing stops', async () => {
    const ways: Array<[string, string, () => void]> = [
      ['restore', WITHOUT, () => git('restore', '.')],
      ['stash', WITHOUT, () => git('stash')],
      ['reset --hard', WITHOUT, () => git('reset', '-q', '--hard')],
      ['the file was deleted', '', () => git('checkout', '--', '.')],
      ['a script writes it', WITHOUT, () => write(WITH)],
      ['another exception instead', WITH.replace('--tag next', '--tag beta'), () => write(WITH)],
    ]
    for (const [name, text, back] of ways) {
      fs.rmSync(path.join(cwd, '.git'), { recursive: true, force: true })
      await repository()
      if (text === '') fs.rmSync(file())
      else write(text)
      await agent()
      back()
      expect(fs.readFileSync(file(), 'utf8'), name).toBe(WITH)
      expect(await holds(), name).toBe(false)
    }
  })

  it('nor when it was committed: a revert, an older version, a branch from before', async () => {
    const ways: Array<[string, () => void]> = [
      ['revert', () => git('revert', '--no-edit', 'HEAD')],
      ['by name', () => git('checkout', 'HEAD~1', '--', 'velar.yaml')],
      ['reset', () => git('reset', '-q', '--hard', 'HEAD~1')],
      ['an older commit', () => git('checkout', '-q', 'HEAD~1')],
      ['a branch', () => git('checkout', '-q', '-b', 'again', 'HEAD~1')],
    ]
    for (const [name, back] of ways) {
      fs.rmSync(path.join(cwd, '.git'), { recursive: true, force: true })
      await repository()
      commit(WITHOUT)
      await agent()
      back()
      expect(fs.readFileSync(file(), 'utf8'), name).toBe(WITH)
      expect(await holds(), name).toBe(false)
    }
  })

  it('without a repository', async () => {
    write(WITH)
    await trust()
    expect(await holds()).toBe(true)
    write(WITHOUT)
    await agent()
    write(WITH)
    expect(await holds()).toBe(false)
  })

  it('a change on another branch, that is not committed there', async () => {
    await repository()
    git('checkout', '-q', '-b', 'new')
    write(WITHOUT)
    await agent()
    git('checkout', '-q', '--', '.')
    git('checkout', '-q', 'main')
    expect(await holds()).toBe(false)
  })

  it('seen from a folder below', async () => {
    await repository()
    write(WITHOUT)
    await agent('npm test', path.join(cwd, 'src'))
    write(WITH)
    expect(await holds()).toBe(false)
  })
})

describe('what costs no new confirmation', () => {
  it('another branch and back, any number of times', async () => {
    await repository()
    for (let i = 0; i < 4; i++) {
      git('checkout', '-q', 'old')
      expect(await holds()).toBe(false)
      git('checkout', '-q', 'main')
      expect(await holds()).toBe(true)
    }
    // Each branch is noted once.
    expect(lines().map((l) => l.type)).toEqual(['policy_trust', 'policy_seen'])
  })

  it('a new branch, a commit without a branch, a branch that has no velar.yaml', async () => {
    await repository()
    git('checkout', '-q', '-b', 'feature')
    expect(await holds()).toBe(true)
    git('checkout', '-q', '--detach', 'old')
    expect(await holds()).toBe(false)
    git('checkout', '-q', '-b', 'none')
    git('rm', '-q', 'velar.yaml')
    git('commit', '-q', '-m', 'x')
    expect(await holds()).toBe(false)
    git('checkout', '-q', 'feature')
    expect(await holds()).toBe(true)
    git('checkout', '-q', 'main')
    expect(await holds()).toBe(true)
  })

  it('a rebase, and other files that change', async () => {
    await repository()
    git('checkout', '-q', 'old')
    fs.writeFileSync(path.join(cwd, 'src/a.ts'), 'a\n')
    git('add', '-A')
    git('commit', '-q', '-m', 'a')
    await agent()
    git('checkout', '-q', 'main')
    git('rebase', '-q', 'old')
    fs.writeFileSync(path.join(cwd, 'src/a.ts'), 'b\n')
    await agent()
    git('checkout', '--', '.')
    expect(await holds()).toBe(true)
  })

  it('confirmed first, committed afterwards', async () => {
    git('init', '-q', '-b', 'main')
    write(WITH)
    await trust()
    expect(await holds()).toBe(true)
    commit(WITH)
    expect(await holds()).toBe(true)
  })

  it.skipIf(process.platform === 'win32')('line ends that git changes', async () => {
    git('init', '-q', '-b', 'main')
    git('config', 'core.autocrlf', 'true')
    commit(WITHOUT)
    git('branch', 'old')
    commit(WITH)
    await trust()
    fs.rmSync(file())
    git('checkout', '-q', '-f', 'old')
    // As a checkout on Windows leaves it.
    write(WITHOUT.replace(/\n/g, '\r\n'))
    await agent()
    write(WITH)
    git('symbolic-ref', 'HEAD', 'refs/heads/main')
    expect(await holds()).toBe(true)
  })
})

describe('rules that were confirmed', () => {
  it('hold on when the exceptions are over', async () => {
    write(`version: 1\n${RULE}exceptions:\n${EXCEPTION}`)
    await trust()
    write(WITHOUT)
    await agent()
    expect(await agent('make aaa')).toBe('critical')
    expect([...readTrust(home).values()][0].ended).toBe(true)
  })

  it('without an exception nothing is noted', async () => {
    write(`version: 1\n${RULE}`)
    await trust()
    write(WITHOUT)
    await agent()
    expect(lines().map((l) => l.type)).toEqual(['policy_trust'])
  })
})

describe('what is left is said, and can be ended', () => {
  /** Taken out on a branch where nothing had run with the exception: looks like any other branch. */
  async function takenOutElsewhere() {
    await repository()
    git('checkout', '-q', '-b', 'new')
    commit(WITHOUT)
    await agent()
  }

  it('check and doctor say that it can come back; after another trust it does not', async () => {
    await takenOutElsewhere()
    const said = '前に確かめた例外 1 件は、今の velar.yaml では効いていません'
    expect((await policy('check')).text).toContain(said)
    expect(policyChecks(cwd, 'ja', { home })[0].message).toContain(said)
    const r = await trust()
    expect(r).toMatchObject({ code: 0 })
    expect(r.text).toContain('完全にやめます')
    expect(r.asked.join()).toContain('完全にやめますか')
    expect((await policy('check')).text).not.toContain(said)
    expect(policyChecks(cwd, 'ja', { home })[0].message).not.toContain(said)
    git('checkout', '-q', 'main')
    expect(fs.readFileSync(file(), 'utf8')).toBe(WITH)
    expect(await holds()).toBe(false)
  })

  it('without it, it does: this is the limit that is written down', async () => {
    await takenOutElsewhere()
    git('checkout', '-q', 'main')
    expect(await holds()).toBe(true)
  })

  it('the same with the file deleted; and neither command writes anything by looking', async () => {
    write(WITH)
    await trust()
    fs.rmSync(file())
    const before = fs.readFileSync(trustFile(home), 'utf8')
    expect((await policy('check')).text).toContain('前に確かめた例外 1 件')
    expect(policyChecks(cwd, 'ja', { home })[0]).toMatchObject({ level: 'pass' })
    expect(fs.readFileSync(trustFile(home), 'utf8')).toBe(before)
    expect((await trust()).code).toBe(0)
    write(WITH)
    expect(await holds()).toBe(false)
    expect(loadPolicy(cwd, { home })!.earlier).toEqual([])
  })

  it('nothing to say while it holds, and after it is over', async () => {
    await repository()
    expect((await policy('check')).text).not.toContain('前に確かめた')
    expect((await trust()).text).toContain('確かめることはありません')
    write(WITHOUT)
    await agent()
    expect((await policy('check')).text).not.toContain('前に確かめた')
    expect((await trust()).text).toContain('確かめることはありません')
  })
})

describe('the record', () => {
  it('holds no name of a branch, and a line that Velar did not write counts as none', async () => {
    await repository()
    git('checkout', '-q', '-b', 'customer-name', 'old')
    await agent()
    const raw = fs.readFileSync(trustFile(home), 'utf8')
    expect(raw).not.toContain('customer-name')
    expect(raw).not.toContain('refs/heads')
    const seen = JSON.parse(raw.trim().split('\n')[1]) as Record<string, unknown>
    fs.appendFileSync(trustFile(home), JSON.stringify({ ...seen, type: 'policy_end' }) + '\n')
    git('checkout', '-q', 'main')
    expect(await holds()).toBe(true)
  })

  it('which branch: a worktree has its own, a commit without one has none', async () => {
    await repository()
    const main = branchOf(cwd)
    expect(main).toMatch(/^[0-9a-f]{16}$/)
    expect(branchOf(path.join(cwd, 'src'))).toBe(main)
    git('worktree', 'add', '-q', path.join(root, 'tree'), 'old')
    expect(branchOf(path.join(root, 'tree'))).toMatch(/^[0-9a-f]{16}$/)
    expect(branchOf(path.join(root, 'tree'))).not.toBe(main)
    git('checkout', '-q', '--detach')
    expect(branchOf(cwd)).toBeNull()
    expect(branchOf(root)).toBe('')
  })
})
