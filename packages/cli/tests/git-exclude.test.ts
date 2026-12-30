/**
 * What `velar init` writes stays out of git (0.8.0). Up to 0.7.2 `git add .`
 * took the files along, and `git stash -u` took Velar out of the project.
 *
 * Everything is in temporary folders with a git of their own, and the hook of
 * the built CLI is the one that is installed. Dangerous commands are only
 * given to the hook as text.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { runAgentInit, runAgentUninstall } from '../src/agent-hooks'
import { runCodexInit } from '../src/codex-hooks-merge'
import { runCursorInit } from '../src/cursor-hooks-merge'
import { gitChecks, inGitAlready, settleGitExclude, withLines } from '../src/git-exclude'
import { runInit } from '../src/settings-merge'
import { runUninstall } from '../src/uninstall'
import { notInAnAgent } from './fixtures/not-in-an-agent'

const ENTRY = path.resolve(__dirname, '..', 'dist', 'index.js')
const LOCAL = '.claude/settings.local.json'
let root: string
let repo: string
let vendor: { vendorBaseDir: string; vendorCliRoot: string }

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8' })
  expect(r.status, `git ${args.join(' ')}: ${r.stderr}`).toBe(0)
  return r.stdout
}
const put = (file: string, text: string) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, text))
const read = (file: string) => fs.readFileSync(file, 'utf8')
const excludeOf = (dir: string) => path.resolve(dir, git(dir, 'rev-parse', '--git-path', 'info/exclude').trim())
const status = (dir: string) => git(dir, 'status', '--porcelain', '--untracked-files=all').trim()
const init = (dir: string) => (runInit(dir, vendor), settleGitExclude(dir))

function makeRepo(name: string): string {
  const dir = path.join(root, name)
  put(path.join(dir, 'README.md'), 'made up\n')
  put(path.join(dir, '.gitignore'), 'dist/\n')
  git(dir, 'init', '-q')
  git(dir, 'add', '.')
  git(dir, 'commit', '-q', '-m', 'first')
  return dir
}

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'velar-git-exclude-')))
  vendor = { vendorBaseDir: path.join(root, 'vendor'), vendorCliRoot: path.join(root, 'fake-cli') }
  put(path.join(vendor.vendorCliRoot, 'package.json'), JSON.stringify({ name: '@usevelar/cli', version: '0.0.0-test' }))
  put(path.join(vendor.vendorCliRoot, 'dist', 'index.js'), '// fake cli entry\n')
  repo = makeRepo('repo')
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }))

describe('the built CLI in a repository', { timeout: 120_000 }, () => {
  const velar = (args: string[], cwd = repo) =>
    spawnSync(process.execPath, [ENTRY, ...args], { cwd, encoding: 'utf8', timeout: 60_000, env: { ...notInAnAgent(), HOME: root, USERPROFILE: root, VELAR_LANG: 'ja' } })
  /** What the installed hook answers, started as Claude Code starts it. 2: stopped. */
  function hookAnswers(command: string): number | null {
    const hook = JSON.parse(read(path.join(repo, LOCAL))).hooks.PreToolUse[0].hooks[0].command as string
    const input = JSON.stringify({ session_id: 's', cwd: repo, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } })
    return spawnSync('bash', ['-c', hook], { cwd: repo, input, encoding: 'utf8', env: { ...process.env, HOME: root }, timeout: 60_000 }).status
  }

  it.skipIf(process.platform === 'win32')('after git stash -u Velar is still there and still stops', () => {
    const r = velar(['init', '--target', 'claude-code'])
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(r.stdout).toContain('git stash -u に入らないように')
    expect(status(repo)).toBe('')

    put(path.join(repo, 'README.md'), 'changed\n')
    put(path.join(repo, 'new.txt'), 'new\n')
    git(repo, 'stash', '-u')
    // The stash did its work, and left Velar alone.
    expect(read(path.join(repo, 'README.md'))).toBe('made up\n')
    expect(fs.existsSync(path.join(repo, 'new.txt'))).toBe(false)
    expect(fs.existsSync(path.join(repo, '.velar', 'install-receipt.json'))).toBe(true)
    expect(hookAnswers('git push --force origin main')).toBe(2)
    expect(hookAnswers('git status')).toBe(0)

    git(repo, 'stash', 'pop')
    git(repo, 'add', '.')
    expect(git(repo, 'diff', '--cached', '--name-only').trim().split('\n')).toEqual(['README.md', 'new.txt'])
    expect(read(path.join(repo, '.gitignore'))).toBe('dist/\n')
  })

  it('uninstall takes the lines out again, and doctor names what git has already', () => {
    const before = read(excludeOf(repo))
    expect(velar(['init', '--target', 'claude-code']).status).toBe(0)
    expect(read(excludeOf(repo))).not.toBe(before)
    git(repo, 'add', '-f', LOCAL)
    expect(velar(['doctor']).stdout).toContain(`このパソコンだけの Velar のファイルが、git に入っています: ${LOCAL}`)
    git(repo, 'rm', '-q', '--cached', LOCAL)
    expect(velar(['doctor']).stdout).not.toContain('git に入っています')
    const r = velar(['uninstall'])
    expect(r.stdout, r.stderr).toContain('Took the lines of velar init out of')
    expect(read(excludeOf(repo))).toBe(before)
    expect(status(repo)).toBe('')
  })

  it.each(['--version', '-v', 'version'])('velar %s shows the version and nothing else', (word) => {
    const { version } = JSON.parse(read(path.resolve(__dirname, '..', 'package.json')))
    const r = velar([word], root)
    expect({ code: r.status, out: r.stdout, err: r.stderr }).toEqual({ code: 0, out: `${version}\n`, err: '' })
  })
})

describe('which lines', () => {
  it('those of the agents that are set up here, and git sees none of the files', () => {
    expect(init(repo)).toMatchObject({ state: 'written' })
    expect(read(excludeOf(repo))).toContain(`\n.velar/\n${LOCAL}\n${LOCAL}.velar-backup-*\n# <<< velar init\n`)
    expect(read(excludeOf(repo))).not.toContain('.codex')

    put(path.join(repo, LOCAL), JSON.stringify({ model: 'x' }))
    runInit(repo, vendor)
    runCodexInit(repo, { ...vendor, codexVersion: null })
    runAgentInit(repo, 'copilot', vendor)
    runAgentInit(repo, 'grok', vendor)
    runCursorInit('project', { cwd: repo, ...vendor })
    expect(fs.readdirSync(path.join(repo, '.claude')).some((f) => f.startsWith('settings.local.json.velar-backup-'))).toBe(true)
    settleGitExclude(repo)
    expect(status(repo)).toBe('')
    for (const f of ['.codex/hooks.json', '.github/copilot/settings.local.json', '.grok/hooks/velar.json', '.cursor/hooks.json']) expect(read(excludeOf(repo))).toContain(`\n${f}\n${f}.velar-backup-*\n`)

    runAgentUninstall(repo, 'grok')
    settleGitExclude(repo)
    expect(read(excludeOf(repo))).not.toContain('.grok')
  })

  it('a second time changes nothing', () => {
    init(repo)
    const once = read(excludeOf(repo))
    expect(init(repo)).toEqual({ state: 'same' })
    expect(read(excludeOf(repo))).toBe(once)
  })

  it('other files of these folders are still seen by git', () => {
    init(repo)
    put(path.join(repo, '.claude', 'settings.json'), '{}')
    put(path.join(repo, 'velar.yaml'), 'version: 1\n')
    expect(status(repo).split('\n').sort()).toEqual(['?? .claude/settings.json', '?? velar.yaml'])
  })

  it('a project below the root of the repository, also with signs in its name that mean something to git', () => {
    for (const name of ['packages/web', 'packages/[old] a*b', '#x']) {
      const dir = path.join(repo, name)
      put(path.join(dir, 'index.ts'), '')
      git(repo, 'add', '.')
      git(repo, 'commit', '-q', '-m', name)
      init(dir)
      expect(status(repo), name).toBe('')
      // Only this folder: the same file elsewhere is not Velar's.
      put(path.join(repo, 'packages', 'other', LOCAL), '{}')
      expect(status(repo), name).toBe(`?? packages/other/${LOCAL}`)
      fs.rmSync(path.join(repo, 'packages', 'other'), { recursive: true })
      runUninstall(dir)
      expect(read(excludeOf(repo)), name).not.toContain('velar')
    }
  })
})

describe('the file belongs to the person', () => {
  it.each([
    ['with lines of their own', '# mine\nnotes/\n'],
    ['with line ends of Windows', '# mine\r\nnotes/\r\n'],
    ['empty', ''],
  ])('%s: the same bytes after uninstall', (_, text) => {
    fs.writeFileSync(excludeOf(repo), text)
    init(repo)
    expect(status(repo)).toBe('')
    expect(read(excludeOf(repo)).startsWith(text)).toBe(true)
    expect(runUninstall(repo).gitExclude).toMatchObject({ state: 'taken-out' })
    expect(fs.existsSync(excludeOf(repo)) ? read(excludeOf(repo)) : '').toBe(text)
  })

  it('without the file and its folder', () => {
    fs.rmSync(path.dirname(excludeOf(repo)), { recursive: true })
    init(repo)
    expect(status(repo)).toBe('')
    runUninstall(repo)
    expect(fs.existsSync(excludeOf(repo))).toBe(false)
  })

  it('what someone adds before, between and after stays, also when the last mark is gone', () => {
    const text = withLines('a\n', '', ['.velar/', LOCAL])
    expect(withLines(text.replace(`${LOCAL}\n`, `${LOCAL}\nmine/\n`) + 'z\n', '', [])).toBe('a\nmine/\n# <<< velar init\nz\n')
    expect(withLines(text.replace('# <<< velar init\n', 'mine/\n'), '', [])).toBe('a\nmine/\n')
    expect(withLines(text + 'z\n', '', ['.velar/'])).toBe('a\n' + withLines('', '', ['.velar/']) + 'z\n')
  })

  it('that cannot be written: said, and Velar is installed all the same', () => {
    fs.rmSync(excludeOf(repo))
    fs.mkdirSync(excludeOf(repo))
    expect(init(repo)).toMatchObject({ state: 'failed' })
    expect(fs.existsSync(path.join(repo, LOCAL))).toBe(true)
  })
})

describe('worktrees', () => {
  it('share the file: the lines stay as long as one of them has Velar', () => {
    const tree = path.join(root, 'tree')
    git(repo, 'worktree', 'add', '-q', tree)
    init(repo)
    init(tree)
    expect(excludeOf(tree)).toBe(excludeOf(repo))
    expect([status(repo), status(tree)]).toEqual(['', ''])
    runUninstall(tree)
    expect(status(repo)).toBe('')
    runUninstall(repo)
    expect(read(excludeOf(repo))).not.toContain('velar')
  })
})

describe('nothing is done', () => {
  it('in a folder that is no repository, and in the .git folder itself', () => {
    const plain = path.join(root, 'plain')
    fs.mkdirSync(plain)
    expect(init(plain)).toEqual({ state: 'no-git' })
    expect(runUninstall(plain).gitExclude).toEqual({ state: 'no-git' })
    expect(fs.readdirSync(plain)).toEqual([])
    expect(settleGitExclude(path.join(repo, '.git'))).toEqual({ state: 'no-git' })
  })

  it('with files that git has already: they stay in git, and are named', () => {
    runInit(repo, vendor)
    git(repo, 'add', '-f', '.')
    expect(inGitAlready(repo).sort()).toEqual([LOCAL, '.velar/'].sort())
    const listed = git(repo, 'ls-files')
    settleGitExclude(repo)
    expect(git(repo, 'ls-files')).toBe(listed)
    expect(gitChecks(repo, 'en')).toMatchObject([{ id: 'files-in-git', level: 'warn' }])
    // A settings file of one's own, without anything of Velar's, is no matter of Velar's.
    runUninstall(repo)
    put(path.join(repo, LOCAL), '{"model":"x"}')
    expect(gitChecks(repo, 'en').map((c) => c.message).join()).not.toContain(LOCAL)
  })
})
