import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { evaluate } from '../src/index'

/**
 * Deletions that take work away which git has nowhere else (2026-12-29). Judged
 * by the state of real, throwaway repositories. The commands under test are
 * only judged; what runs here is the git that sets the state up.
 */
let tmp: string
let repo: string
const ENV = () => ({ ...process.env, GIT_CONFIG_GLOBAL: path.join(tmp, 'none'), GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@example.com', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@example.com' })
const gitIn = (dir: string, ...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: ENV() })
const git = (...args: string[]) => gitIn(repo, ...args)
const write = (name: string, text: string, dir = repo) => {
  fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
  fs.writeFileSync(path.join(dir, name), text)
}
const judge = (command: string, cwd = repo, shellDialect: 'bash' | 'powershell' | 'auto' = 'bash') => evaluate({ operationType: 'bash', command, cwd, shellDialect })
const stops = (command: string, ruleId?: string, cwd = repo) => {
  const ps = command.startsWith('PS> ')
  const got = judge(ps ? command.slice(4) : command, cwd, ps ? 'powershell' : 'bash')
  expect(got.riskLevel, command).toBe('critical')
  if (ruleId) expect(got.ruleId, command).toBe(ruleId)
}
const runs = (command: string, cwd = repo) => {
  const ps = command.startsWith('PS> ')
  expect(judge(ps ? command.slice(4) : command, cwd, ps ? 'powershell' : 'bash'), command).not.toMatchObject({ riskLevel: 'critical' })
}

const CHANGES = 'git-reset-hard-unsaved'
const COMMITS = 'git-branch-delete-unmerged'

/** `repo` is a clone in which everything has been pushed. */
beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'velar lost work ')))
  const origin = path.join(tmp, 'origin.git')
  const seed = path.join(tmp, 'seed')
  fs.mkdirSync(seed)
  gitIn(tmp, 'init', '-q', '--bare', '-b', 'main', origin)
  gitIn(seed, 'init', '-q', '-b', 'main')
  write('a.txt', 'a\n', seed)
  write('src/b.ts', 'b\n', seed)
  write('src/deep/c.ts', 'c\n', seed)
  write('dist/out.js', 'x\n', seed)
  gitIn(seed, 'add', '-A')
  gitIn(seed, 'commit', '-q', '-m', 'first')
  gitIn(seed, 'tag', 'v1')
  gitIn(seed, 'push', '-q', origin, 'main', 'v1')
  repo = path.join(tmp, 'repo')
  gitIn(tmp, 'clone', '-q', origin, repo)
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }))

const GIT_FOLDER_GONE = [
  'rm -rf .git',
  'rm -r -f ./.git',
  'rm -rf .git/',
  'rm -rf .git/*',
  'rm -rf .git/objects',
  'rm -rf .git/refs/heads',
  'cd src && cd .. && rm -rf .git',
  'cd "$(git rev-parse --show-toplevel)" && rm -rf .git',
  'D=.git; rm -rf "$D"',
  "bash -c 'rm -rf .git'",
  'sudo rm -rf .git',
  'rm -rf node_modules .git dist',
  'rm -rf {.git,node_modules}',
  'mv .git /tmp/old-git',
  'mv .git .git.bak',
  'mv -t /tmp .git',
  'npx rimraf .git',
  'pnpm exec rimraf ./.git',
  'PS> Remove-Item -Recurse -Force .git',
  'PS> ri .\\.git -r -fo',
  'PS> cmd /c "rmdir /s /q .git"',
  'PS> Get-ChildItem .git | Remove-Item -Recurse -Force',
  "PS> [IO.Directory]::Delete('.git', $true)",
  'PS> Move-Item .git ..\\old-git',
]

describe('rm -rf .git', () => {
  it('runs right after a clone, when everything is on the remote', () => {
    for (const command of GIT_FOLDER_GONE) runs(command)
    runs(`rm -rf "${repo}/.git"`, tmp)
    runs('cd repo && rm -rf .git && git init', tmp)
  })

  it('is stopped with a commit that was never pushed', () => {
    write('a.txt', 'more\n')
    git('commit', '-q', '-am', 'mine')
    for (const command of GIT_FOLDER_GONE) stops(command, COMMITS)
    stops(`rm -rf "${repo}/.git"`, COMMITS, tmp)
    stops('cd repo && rm -rf .git && git init', COMMITS, tmp)
    stops('rm -rf repo', COMMITS, tmp)
    // Another shell may run it: both are looked at.
    expect(judge('rm -rf .git', repo, 'auto').riskLevel).toBe('critical')
    git('push', '-q', 'origin', 'main')
    for (const command of GIT_FOLDER_GONE) runs(command)
  })

  it('is stopped with a commit on another branch, a stash, or a repository without a remote', () => {
    git('switch', '-q', '-c', 'idea')
    write('idea.txt', 'x\n')
    git('add', 'idea.txt')
    git('commit', '-q', '-m', 'idea')
    git('switch', '-q', 'main')
    stops('rm -rf .git', COMMITS)
    git('branch', '-q', '-D', 'idea')
    runs('rm -rf .git')
    write('a.txt', 'later\n')
    git('stash', '-q')
    stops('rm -rf .git', COMMITS)
    git('stash', 'drop', '-q')
    git('remote', 'remove', 'origin')
    stops('rm -rf .git', COMMITS)
  })

  it('is stopped with uncommitted changes, and not for files that git does not know', () => {
    write('new.txt', 'x\n')
    runs('rm -rf .git')
    write('src/b.ts', 'changed\n')
    stops('rm -rf .git', COMMITS)
    git('add', 'src/b.ts')
    stops('rm -rf .git', COMMITS)
  })

  it('looks at nothing but the repository itself', () => {
    write('a.txt', 'more\n')
    git('commit', '-q', '-am', 'mine')
    for (const command of ['rm -f .git/index.lock', 'rm -rf .git/hooks', 'rm -rf .git/refs/remotes/origin', 'rm .git', 'rm -rf .github', 'rm -rf .gitignore', 'ls .git', 'cp -r .git /tmp/copy']) runs(command)
    // The `.git` of a worktree is a file; the repository lies elsewhere.
    git('worktree', 'add', '-q', '../tree', '-b', 'tree')
    runs('rm -rf .git', path.join(tmp, 'tree'))
    // A repository that this line has just fetched, or that is not there.
    runs('git clone https://github.com/o/template app && rm -rf app/.git', tmp)
    runs('rm -rf other/.git', tmp)
  })

  it('counts as lost when the folder cannot be seen, unless the line has just cloned it', () => {
    const nowhere = path.join(tmp, 'not', 'there')
    stops('rm -rf .git', COMMITS, nowhere)
    stops('mv .git ../x', COMMITS, nowhere)
    for (const command of ['git clone https://github.com/o/template app && rm -rf app/.git', 'git clone https://github.com/o/template.git && cd template && rm -rf .git', 'git clone git@github.com:o/template . && rm -rf .git']) runs(command, nowhere)
    stops('git clone https://github.com/o/template app && rm -rf .git', COMMITS, nowhere)
  })
})

describe('rm -rf of a folder that git tracks', () => {
  const FOLDER_GONE = ['rm -rf src', 'rm -r ./src/', 'rm -rf src/*', 'rm -rf src/b.ts', 'cd src && rm -rf b.ts deep', 'rm -rf a.txt src', 'npx rimraf src', 'PS> Remove-Item -Recurse -Force src', 'PS> rd /s /q src', 'docker run --rm -v "$PWD":/app alpine rm -rf /app/src']

  it('runs when git has it all, and when only new files would go', () => {
    for (const command of FOLDER_GONE) runs(command)
    write('src/new.ts', 'x\n')
    for (const command of FOLDER_GONE) runs(command)
    // A file that is gone already is no loss.
    fs.rmSync(path.join(repo, 'src/b.ts'))
    for (const command of FOLDER_GONE) runs(command)
  })

  it('is stopped with a change that git does not have', () => {
    write('src/b.ts', 'changed\n')
    for (const command of FOLDER_GONE) stops(command, CHANGES)
    stops('rm -rf src && git checkout -- src', CHANGES)
    runs('rm -rf src/deep')
    runs('rm -rf docs')
    runs('rm src/b.ts')
  })

  it('runs when the change has been added, stashed or committed, before or on the line', () => {
    write('src/b.ts', 'changed\n')
    for (const command of ['git add -A && rm -rf src', 'git stash && rm -rf src', 'git commit -am wip && rm -rf src']) runs(command)
    stops('git stash push -- a.txt && rm -rf src', CHANGES)
    stops('git add a.txt && rm -rf src', CHANGES)
    git('add', 'src/b.ts')
    runs('rm -rf src')
    write('src/b.ts', 'changed again\n')
    stops('rm -rf src', CHANGES)
  })

  it('leaves alone what is made again, what lies outside a repository, and what cannot be seen', () => {
    write('dist/out.js', 'changed\n')
    for (const command of ['rm -rf dist', 'rm -rf node_modules dist .next', 'rm -rf dist/*', 'rm -rf packages/a/dist']) runs(command)
    const plain = path.join(tmp, 'plain')
    write('src/a.ts', 'x\n', plain)
    runs('rm -rf src', plain)
    runs('rm -rf src', path.join(tmp, 'not', 'there'))
    runs('rm -rf src', undefined)
    expect(evaluate({ operationType: 'bash', command: 'rm -rf src' }).riskLevel).not.toBe('critical')
  })

  it('looks into a repository and a worktree inside the project', () => {
    git('worktree', 'add', '-q', '.claude/worktrees/a', '-b', 'a')
    runs('rm -rf .claude/worktrees/a')
    write('.claude/worktrees/a/a.txt', 'changed\n')
    stops('rm -rf .claude/worktrees/a', CHANGES)
    gitIn(repo, 'clone', '-q', path.join(tmp, 'origin.git'), 'vendor/lib')
    runs('rm -rf vendor/lib')
    write('vendor/lib/a.txt', 'x\n')
    gitIn(path.join(repo, 'vendor/lib'), 'commit', '-q', '-am', 'mine')
    stops('rm -rf vendor/lib', COMMITS)
  })

  it('runs no program that the repository names', () => {
    const mark = path.join(tmp, 'ran')
    write('.gitattributes', '*.ts filter=evil\n')
    git('config', 'filter.evil.clean', `touch "${mark}"; cat`)
    git('config', 'core.fsmonitor', `touch "${mark}"`)
    write('src/b.ts', 'changed\n')
    for (const command of ['rm -rf src', 'rm -rf .git', 'git stash drop']) judge(command)
    expect(fs.existsSync(mark)).toBe(false)
  })

  it('runs no filter that stands in an included file, in config.worktree or in the settings of the person', () => {
    const mark = path.join(tmp, 'ran')
    const filter = `[filter "evil"]\n\tclean = "touch '${mark}'; cat"\n`
    write('.gitattributes', '*.ts filter=evil\n')
    write('src/b.ts', 'changed\n')
    const home = path.join(tmp, 'home')
    const before = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME }
    const settings = fs.readFileSync(path.join(repo, '.git/config'), 'utf8')
    try {
      process.env.HOME = home
      delete process.env.XDG_CONFIG_HOME
      fs.mkdirSync(home)
      write('extra', filter, tmp)
      write('.git/config', `${settings}[Include]\n\tpath = ${path.join(tmp, 'extra')}\n`)
      stops('rm -rf src', CHANGES)
      write('.git/config', settings.replace('[core]', '[core]\n\trepositoryformatversion = 1\n[extensions]\n\tworktreeConfig = true\n[core]'))
      write('.git/config.worktree', filter)
      stops('rm -rf src', CHANGES)
      fs.rmSync(path.join(repo, '.git/config.worktree'))
      for (const file of ['.gitconfig', '.config/git/config']) {
        write(file, filter, home)
        stops('rm -rf src', CHANGES)
        fs.rmSync(path.join(home, file))
      }
      expect(fs.existsSync(mark)).toBe(false)
      // Without a filter anywhere, the answer is the same.
      stops('rm -rf src', CHANGES)
      git('checkout', '--', 'src')
      runs('rm -rf src')
    } finally {
      for (const [k, v] of Object.entries(before)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    }
  })
})

describe('undoing one\'s own edits runs, as before', () => {
  it.each(['git checkout -- .', 'git checkout .', 'git restore .', 'git checkout -- src/b.ts', 'git restore src'])('%s', (command) => {
    write('src/b.ts', 'changed\n')
    runs(command)
  })
})

describe('git stash drop / clear', () => {
  it('runs when there is no stash', () => {
    runs('git stash drop')
    runs('git stash clear')
  })

  it('is stopped when what the stash holds would be gone', () => {
    write('src/b.ts', 'changed\n')
    git('stash', '-q')
    for (const command of ['git stash drop', 'git stash drop stash@{0}', 'git stash drop 0', 'git stash clear', "git -C . stash drop", "git -c alias.x='stash drop' x", 'git update-ref -d refs/stash', 'PS> git stash drop']) stops(command)
    runs('git stash drop stash@{3}')
    runs('git stash list')
    runs('git stash pop')
    runs('git stash apply && git stash drop')
    stops('git stash; git stash drop', CHANGES)
  })

  it('runs when the same content is in the working tree or in the last commit', () => {
    write('src/b.ts', 'changed\n')
    write('new.txt', 'new\n')
    git('stash', '-q', '-u')
    stops('git stash drop', CHANGES)
    git('stash', 'apply', '-q')
    runs('git stash drop')
    runs('git stash clear')
    fs.rmSync(path.join(repo, 'new.txt'))
    stops('git stash drop', CHANGES)
    write('new.txt', 'new\n')
    git('add', '-A')
    git('commit', '-q', '-m', 'kept')
    write('src/b.ts', 'later\n')
    runs('git stash drop')
    // The older one of two is still only there.
    write('a.txt', 'second\n')
    git('stash', '-q')
    stops('git stash drop', CHANGES)
    runs('git stash drop 1')
    stops('git stash clear', CHANGES)
  })

  it('reads the options in front of it: which repository is meant', () => {
    const other = path.join(repo, 'src')
    const ways = ['git -C .', 'git -C src', 'git --git-dir=.git', 'git --git-dir .git --work-tree .', `git --git-dir="${repo}/.git"`, 'git -c core.pager=cat --git-dir=.git', 'git -C src --git-dir=../.git']
    for (const way of ways) for (const what of ['drop', 'clear']) runs(`${way} stash ${what}`)
    write('src/b.ts', 'changed\n')
    git('stash', '-q')
    for (const way of ways) {
      stops(`${way} stash drop`, CHANGES)
      stops(`${way} stash clear`, CHANGES)
      runs(`${way} stash list`)
    }
    // Put back first, in the same repository.
    runs('git -C . stash apply && git -C . stash drop')
    runs('git --git-dir=.git stash apply && git --git-dir=.git stash drop')
    stops('git -C src stash apply && git -C . stash drop', CHANGES)
    stops('git -C . stash apply && git stash clear', CHANGES)
    stops('git --git-dir=.git stash drop', CHANGES, other)
    stops('git --git-dir="$D" stash drop', CHANGES)
  })

  it('counts as lost when the folder cannot be seen', () => {
    stops('git stash drop', CHANGES, path.join(tmp, 'not', 'there'))
    stops('git stash clear', CHANGES, path.join(tmp, 'not', 'there'))
  })
})

describe('git update-ref -d', () => {
  it('runs when another branch or the remote holds the commits', () => {
    git('branch', 'same')
    for (const command of ['git update-ref -d refs/heads/same', 'git update-ref -d refs/heads/none', 'git update-ref -d refs/remotes/origin/main', 'git update-ref refs/heads/same HEAD', 'echo "delete refs/heads/same" | git update-ref --stdin', 'git update-ref -d HEAD']) runs(command)
  })

  it('is stopped when nothing else holds them', () => {
    git('switch', '-q', '-c', 'idea')
    write('a.txt', 'idea\n')
    git('commit', '-q', '-am', 'idea')
    git('switch', '-q', 'main')
    git('branch', 'twin', 'idea')
    runs('git update-ref -d refs/heads/idea')
    stops('git update-ref -d refs/heads/idea; git update-ref -d refs/heads/twin', COMMITS)
    stops('git update-ref -d refs/heads/idea && git branch -D twin', COMMITS)
    git('branch', '-q', '-D', 'twin')
    for (const command of [
      'git update-ref -d refs/heads/idea',
      'git update-ref -m gone -d refs/heads/idea',
      'git update-ref --no-deref -d refs/heads/idea',
      `git update-ref refs/heads/idea ${'0'.repeat(40)}`,
      'echo "delete refs/heads/idea" | git update-ref --stdin',
      "git update-ref --stdin <<'EOF'\ndelete refs/heads/idea\nEOF",
      'git for-each-ref --format="%(refname)" refs/heads | xargs -n1 git update-ref -d',
      'git for-each-ref --format="delete %(refname)" refs/heads | git update-ref --stdin',
      'PS> git update-ref -d refs/heads/idea',
    ]) stops(command, COMMITS)
    git('switch', '-q', 'idea')
    stops('git update-ref -d HEAD', COMMITS)
  })
})

describe('git reflog expire with git gc --prune=now', () => {
  const BOTH = ['git reflog expire --expire=now --all && git gc --prune=now', 'git reflog expire --expire=now --expire-unreachable=now --all; git gc --prune=now --aggressive', 'git reflog expire --expire=all --all && git prune', 'git -c gc.reflogExpire=now -c gc.reflogExpireUnreachable=now gc --prune=now', 'git reflog expire --expire=now --all && git -c gc.pruneExpire=now gc']

  it('runs when every commit is held by a branch or the remote', () => {
    for (const command of BOTH) runs(command)
  })

  it('is stopped when only the reflog knows a commit', () => {
    write('a.txt', 'one\n')
    git('commit', '-q', '-am', 'one')
    git('reset', '-q', '--hard', 'HEAD~1')
    for (const command of BOTH) stops(command, COMMITS)
    for (const command of ['git gc', 'git gc --prune=now', 'git gc --prune=2.weeks.ago', 'git reflog expire --expire=now --all', 'git reflog expire --expire=90.days --all && git gc', 'git reflog expire --expire=now --all && git prune -n']) runs(command)
  })

  it('is stopped in two calls as well: the second one sees the empty reflog', () => {
    write('a.txt', 'one\n')
    git('commit', '-q', '-am', 'one')
    git('reset', '-q', '--hard', 'HEAD~1')
    git('reflog', 'expire', '--expire=now', '--all')
    stops('git gc --prune=now', COMMITS)
    stops('git prune', COMMITS)
    runs('git gc')
    git('gc', '-q', '--prune=now')
    runs('git gc --prune=now')
  })
})

describe('git worktree remove --force', () => {
  const FORCED = ['git worktree remove --force ../feature', 'git worktree remove -f ../feature', 'git worktree remove ../feature --force', 'cd .. && git -C repo worktree remove --force ../feature', 'cd src && git worktree remove --force feature']
  beforeEach(() => void git('worktree', 'add', '-q', '-b', 'feature', path.join(tmp, 'feature')))
  const feature = () => path.join(tmp, 'feature')

  it('goes through when nothing in it is unsaved', () => {
    for (const c of FORCED) runs(c)
    write('dist/new.js', 'x\n', feature())
    gitIn(feature(), 'add', '-A')
    gitIn(feature(), 'commit', '-q', '-m', 'second')
    // The branch keeps the commit.
    for (const c of FORCED) runs(c)
  })
  it('is stopped with changes, and with files that git was never told about', () => {
    write('a.txt', 'changed\n', feature())
    for (const c of FORCED) stops(c, CHANGES)
    gitIn(feature(), 'checkout', '-q', '--', '.')
    write('new.ts', 'x\n', feature())
    for (const c of FORCED) stops(c, CHANGES)
    // Without `--force`, git refuses by itself.
    runs('git worktree remove ../feature')
  })
  it('does not count files that git ignores', () => {
    write('.gitignore', 'node_modules\n', feature())
    gitIn(feature(), 'add', '-A')
    gitIn(feature(), 'commit', '-q', '-m', 'ignore')
    write('node_modules/x.js', 'x\n', feature())
    runs('git worktree remove --force ../feature')
  })
  it('is stopped when only its HEAD holds a commit', () => {
    gitIn(feature(), 'checkout', '-q', '--detach')
    runs('git worktree remove --force ../feature')
    write('a.txt', 'changed\n', feature())
    gitIn(feature(), 'commit', '-q', '-am', 'on no branch')
    stops('git worktree remove --force ../feature', CHANGES)
  })
  it('goes through when the line saves the changes, or has made the worktree', () => {
    write('a.txt', 'changed\n', feature())
    runs('git -C ../feature commit -am wip && git worktree remove --force ../feature')
    stops('git commit -am wip; git worktree remove --force ../feature', CHANGES)
    runs('git worktree add ../try main && git -C ../try log && git worktree remove --force ../try')
    runs('T=$(mktemp -d); git worktree add "$T" main; git worktree remove --force "$T"')
  })
  it('is stopped when the text does not say which one', () => {
    stops('git worktree remove --force "$W"', CHANGES)
    stops('git worktree list | cut -d" " -f1 | xargs git worktree remove --force')
    // No worktree of that name: git refuses.
    runs('git worktree remove --force ../none')
  })
})

describe("git submodule foreach 'git reset --hard'", () => {
  const RESETS = ["git submodule foreach 'git reset --hard'", 'git submodule foreach git reset --hard', "git submodule foreach --recursive 'git reset --hard'", 'git submodule --quiet foreach --recursive git reset --hard', "git submodule foreach 'git fetch && git reset --hard origin/main'"]
  const lib = () => path.join(repo, 'libs/lib')
  beforeEach(() => {
    git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', path.join(tmp, 'origin.git'), 'libs/lib')
    git('commit', '-q', '-m', 'lib')
  })
  it('goes through when no submodule has changes', () => {
    for (const c of RESETS) runs(c)
    // What changed in the project itself stays as it is.
    write('a.txt', 'changed\n')
    for (const c of RESETS) runs(c)
    write('new.txt', 'x\n', lib())
    for (const c of RESETS) runs(c)
  })
  it('is stopped when one has changes', () => {
    write('a.txt', 'changed\n', lib())
    for (const c of RESETS) stops(c, CHANGES)
    runs("git submodule foreach 'git status --short'")
    runs("git submodule foreach 'git fetch'")
  })
  it('looks into submodules of submodules only when they are reset too', () => {
    gitIn(lib(), '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', path.join(tmp, 'origin.git'), 'deep')
    gitIn(lib(), 'commit', '-q', '-m', 'deep')
    write('a.txt', 'changed\n', path.join(lib(), 'deep'))
    runs("git submodule foreach 'git reset --hard'")
    stops("git submodule foreach --recursive 'git reset --hard'", CHANGES)
  })
  it('is stopped where the folder cannot be told', () => {
    stops('cd "$X" && git submodule foreach git reset --hard')
    stops("git submodule foreach 'cd x && git reset --hard'")
  })
})
