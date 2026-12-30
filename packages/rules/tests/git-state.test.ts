import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { evaluate } from '../src/index'

/** `git reset --hard` and `git branch -D` are judged by the state of a real (throwaway) repository. */
let tmp: string
let repo: string
const git = (...args: string[]) =>
  execFileSync('git', args, {
    cwd: repo,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, GIT_CONFIG_GLOBAL: path.join(tmp, 'none'), GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@example.com', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@example.com' },
  })
const write = (name: string, text: string) => fs.writeFileSync(path.join(repo, name), text)
const commit = (name: string) => {
  write(name, `${name}\n`)
  git('add', name)
  git('commit', '-q', '-m', name)
}
const judge = (command: string, cwd = repo, shellDialect: 'bash' | 'powershell' | 'auto' = 'bash') => evaluate({ operationType: 'bash', command, cwd, shellDialect })

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'velar git state ')))
  repo = path.join(tmp, 'repo')
  fs.mkdirSync(repo)
  git('init', '-q', '-b', 'main')
  git('config', 'core.autocrlf', 'false')
  commit('a.txt')
  commit('b.txt')
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }))

const STOP = { ruleId: 'git-reset-hard-unsaved', riskLevel: 'critical' }
const RUN = { ruleId: 'git-reset-hard', riskLevel: 'warn' }

describe('git reset --hard', () => {
  it('runs when nothing would be lost; untracked files stay anyway', () => {
    expect(judge('git reset --hard')).toEqual(RUN)
    expect(judge('git fetch origin && git reset --hard origin/main')).toEqual(RUN)
    write('new.txt', 'x')
    expect(judge('git reset --hard HEAD~1')).toEqual(RUN)
    for (const d of ['powershell', 'auto'] as const) expect(judge('git reset --hard', repo, d).riskLevel).toBe('warn')
  })

  it('is stopped with a changed, a staged or a deleted file', () => {
    write('a.txt', 'changed\n')
    expect(judge('git reset --hard')).toEqual(STOP)
    for (const d of ['powershell', 'auto'] as const) expect(judge('git reset --hard', repo, d).riskLevel).toBe('critical')
    git('add', 'a.txt')
    expect(judge('git reset --hard')).toEqual(STOP)
    git('reset', '-q', '--hard')
    fs.rmSync(path.join(repo, 'a.txt'))
    expect(judge('git reset --hard')).toEqual(STOP)
  })

  it('follows the line into another shell and into a substitution', () => {
    const commands = [
      "cd repo; bash -c 'git reset --hard'",
      "cd repo; bash -c 'echo \"$(git reset --hard)\"'",
      "env -C repo bash -c 'git reset --hard'",
      "cd repo; pwsh -c 'git reset --hard'",
      "env -C repo pwsh -c 'git reset --hard'",
      "pwsh -c 'cd repo; bash -c \"git reset --hard\"'",
    ]
    write('a.txt', 'changed\n')
    for (const command of commands) expect(judge(command, tmp), command).toEqual(STOP)
    git('stash', '-q')
    for (const command of commands) expect(judge(command, tmp).riskLevel, command).toBe('warn')
    fs.mkdirSync(path.join(repo, 'src'))
    expect(judge("cd src; pwsh -c 'cd $(git rev-parse --show-toplevel); git reset --hard'").riskLevel).toBe('warn')
  })

  it('is judged in the folder where it runs, not in one the line sees before or after', () => {
    const clean = path.join(tmp, 'clean')
    execFileSync('git', ['clone', '-q', repo, clean], { stdio: 'ignore' })
    write('a.txt', 'changed\n')
    const stopped = (command: string, cwd: string, dialect: 'bash' | 'powershell' = 'bash') => expect(judge(command, cwd, dialect).riskLevel, command).toBe('critical')
    // The changed repository is the working folder; the line leaves it afterwards.
    stopped('bash -c "git reset --hard"; cd ../clean', repo, 'powershell')
    stopped('if ($true) { git reset --hard }; cd ../clean', repo, 'powershell')
    // The clean one is; the line goes to the changed one.
    stopped('cd ../repo; if ($true) { git reset --hard }; cd ../clean', clean, 'powershell')
    stopped('cmd /c "cd ..\\repo && git reset --hard"', clean, 'powershell')
    stopped('cmd /c "cd /d ..\\repo && git reset --hard"', clean, 'powershell')
    stopped('cd ../repo; bash -c \'echo "$(cd "$(git rev-parse --show-toplevel)"; git reset --hard)"\'', clean)
    stopped("git -C ../repo -c alias.p='!git reset --hard' p", clean)
    stopped('cd ../repo && cd "$(pwd)" && git reset --hard', clean)
    stopped('cd ../repo && cd "$PWD" && git reset --hard', clean)
    stopped("trap 'git reset --hard' EXIT; cd ../repo; make", clean)
    stopped('cd .; '.repeat(70) + "trap 'git reset --hard' EXIT; cd ../repo; make", clean)
    // A function runs where it is called.
    stopped('f() { git reset --hard; }; cd ../repo; f', clean)
    stopped('function f { git reset --hard; }\ncd ../repo && f', clean)
    stopped('function f() { git reset --hard; }; cd ../repo; f', clean)
    stopped('f() ( git reset --hard ); cd ../repo; f', clean)
    stopped('f()\n{\n  git reset --hard\n}\ncd ../repo\nf', clean)
    stopped('function f\n{\n  git reset --hard\n}\ncd ../repo\nf', clean)
    stopped('function f { git reset --hard }; cd ../repo; f', clean, 'powershell')
    stopped('$b = { git reset --hard }; cd ../repo; & $b', clean, 'powershell')
    stopped('$b = { git reset --hard }; if ($true) { cd ../repo }; & $b', clean, 'powershell')
    stopped('if ($true) { cd ../repo }; git reset --hard', clean, 'powershell')
    git('stash', '-q')
    const runs = (command: string, dialect: 'bash' | 'powershell' = 'bash') => expect(judge(command, clean, dialect).riskLevel, command).toBe('warn')
    runs('cd ../repo && cd "$PWD" && git reset --hard')
    runs("trap 'git reset --hard' EXIT; make")
    runs('f() { git reset --hard; }; f')
    runs('f() { echo a; }; cd ../repo; git reset --hard')
    runs('if ($true) { cd ../repo; git reset --hard }', 'powershell')
    runs('if ($true) { cd ../repo }; git reset --hard', 'powershell')
    runs('foreach ($x in 1, 2) { Write-Host $x }; cd ../repo; git reset --hard', 'powershell')
    runs('& { cd ../repo; git reset --hard }', 'powershell')
    runs('(cd ../repo); git reset --hard', 'powershell')
  })

  it('a file that was only touched is not a change', () => {
    fs.utimesSync(path.join(repo, 'a.txt'), new Date(0), new Date(0))
    expect(judge('git reset --hard')).toEqual(RUN)
  })

  it('looks at the repository the command works in', () => {
    write('a.txt', 'changed\n')
    fs.mkdirSync(path.join(repo, 'sub'))
    for (const command of [`git -C "${repo}" reset --hard`, `cd "${repo}" && git reset --hard`]) expect(judge(command, tmp), command).toEqual(STOP)
    expect(judge('cd repo && git reset --hard', tmp)).toEqual(STOP)
    expect(judge('cd "$(git rev-parse --show-toplevel)" && git reset --hard', path.join(repo, 'sub'))).toEqual(STOP)
    git('stash', '-q')
    for (const command of [`git -C "${repo}" reset --hard`, 'cd repo && git reset --hard']) expect(judge(command, tmp), command).toEqual(RUN)
    expect(judge('cd "$(git rev-parse --show-toplevel)" && git reset --hard', path.join(repo, 'sub'))).toEqual(RUN)
  })

  it('new files that were never committed: left alone by themselves, lost after `git add`', () => {
    write('new.ts', 'x')
    expect(judge('git reset --hard')).toEqual(RUN)
    for (const command of ['git add -A && git reset --hard', 'git add new.ts; git reset --hard HEAD', 'git add -f . && git reset --hard']) expect(judge(command), command).toEqual(STOP)
    fs.rmSync(path.join(repo, 'new.ts'))
    expect(judge('git add -A && git reset --hard')).toEqual(RUN)
  })

  it('a new file that the target commit would replace is lost', () => {
    git('switch', '-q', '-c', 'other')
    fs.mkdirSync(path.join(repo, 'conf'))
    commit('conf/local.ts')
    commit('settings')
    git('switch', '-q', 'main')
    expect(judge('git reset --hard other')).toEqual(RUN)
    write('unrelated.ts', 'x')
    expect(judge('git reset --hard other')).toEqual(RUN)
    fs.mkdirSync(path.join(repo, 'conf'), { recursive: true })
    write('conf/local.ts', 'mine')
    for (const command of ['git reset --hard other', 'git reset -q --hard other~1', `git -C "${repo}/conf" reset --hard other`]) expect(judge(command), command).toEqual(STOP)
    expect(judge('git reset --hard')).toEqual(RUN)
    fs.rmSync(path.join(repo, 'conf'), { recursive: true })
    write('conf', 'a file where the folder has to be')
    expect(judge('git reset --hard other')).toEqual(STOP)
  })

  it('a file of the last commit that is now a folder, and the other way round, is no loss', () => {
    git('rm', '-q', 'a.txt')
    fs.mkdirSync(path.join(repo, 'a.txt'))
    commit('a.txt/inner')
    expect(judge('git reset --hard')).toEqual(RUN)
    git('branch', 'folder')
    git('reset', '-q', '--hard', 'HEAD~1')
    expect(judge('git reset --hard folder')).toEqual(RUN)
  })

  it('a target that Velar cannot read: stopped only when there are new files', () => {
    for (const command of ['git reset --hard "$SHA"', 'git reset --hard nowhere/x']) expect(judge(command), command).toEqual(RUN)
    write('new.ts', 'x')
    for (const command of ['git reset --hard "$SHA"', 'git reset --hard nowhere/x']) expect(judge(command), command).toEqual(STOP)
  })

  it('looks where `env -C` and `sudo -D` go', () => {
    write('a.txt', 'changed\n')
    const clean = path.join(tmp, 'clean')
    execFileSync('git', ['init', '-q', clean], { stdio: 'ignore' })
    for (const command of [`env -C "${repo}" git reset --hard`, `env --chdir="${repo}" git reset --hard`, `sudo -D "${repo}" git reset --hard`, `sudo --chdir "${repo}" git reset --hard`, 'env -C "$X" git reset --hard']) {
      expect(judge(command, clean), command).toEqual(STOP)
    }
    git('stash', '-q')
    expect(judge('env -C repo git reset --hard', tmp)).toEqual(RUN)
  })

  it('variables of git: another repository is unknown, the others change nothing', () => {
    for (const command of ['GIT_PAGER=cat git reset --hard', 'GIT_TERMINAL_PROMPT=0 git fetch && git reset --hard']) expect(judge(command), command).toEqual(RUN)
    for (const command of ['export GIT_WORK_TREE=/x; git reset --hard', 'GIT_INDEX_FILE=/x git reset --hard']) expect(judge(command), command).toEqual(STOP)
    for (const command of ["$env:GIT_DIR = 'C:/x/.git'; git reset --hard", "Set-Item env:GIT_WORK_TREE 'C:/x'; git reset --hard"]) expect(judge(command, repo, 'powershell').riskLevel, command).toBe('critical')
  })

  it('is stopped when Velar cannot tell', () => {
    for (const command of [
      'cd "$X" && git reset --hard',
      'git -C "$X" reset --hard',
      'git --git-dir=/x/.git reset --hard',
      'GIT_DIR=/x/.git git reset --hard',
      'git -c core.worktree=/x reset --hard',
      'git reset --hard --recurse-submodules',
      'git stash pop && git reset --hard',
      'cd nowhere && git reset --hard',
    ]) {
      expect(judge(command), command).toEqual(STOP)
    }
    expect(judge('git reset --hard', tmp)).toEqual(STOP) // no repository
    expect(evaluate({ operationType: 'bash', command: 'git reset --hard' })).toEqual(STOP) // no folder given
  })

  it('runs no program that the repository names, and changes nothing in it', () => {
    const mark = path.join(tmp, 'ran').replace(/\\/g, '/')
    git('config', 'core.fsmonitor', `touch "${mark}"; false`)
    git('config', 'filter.x.clean', `touch "${mark}"; cat`)
    git('config', 'filter.x.process', `touch "${mark}"`)
    git('config', 'filter.x.required', 'true')
    fs.writeFileSync(path.join(repo, '.gitattributes'), '* filter=x\n')
    fs.mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true })
    fs.writeFileSync(path.join(repo, '.git', 'hooks', 'post-index-change'), `#!/bin/sh\ntouch "${mark}"\n`, { mode: 0o755 })
    fs.utimesSync(path.join(repo, 'a.txt'), new Date(0), new Date(0))
    const index = fs.readFileSync(path.join(repo, '.git', 'index'))
    expect(judge('git reset --hard')).toEqual(RUN)
    write('a.txt', 'changed\n')
    expect(judge('git reset --hard')).toEqual(STOP)
    expect(fs.existsSync(mark)).toBe(false)
    expect(fs.readFileSync(path.join(repo, '.git', 'index')).equals(index)).toBe(true)
  })

  it('fetches nothing, whatever the repository says: a missing object would start its ssh program', () => {
    const mark = path.join(tmp, 'ran').replace(/\\/g, '/')
    git('switch', '-q', '-c', 'other')
    commit('c.txt')
    const tree = git('rev-parse', 'other^{tree}').trim()
    git('switch', '-q', 'main')
    fs.rmSync(path.join(repo, '.git', 'objects', tree.slice(0, 2), tree.slice(2)), { force: true })
    for (const [k, v] of [['core.repositoryformatversion', '1'], ['extensions.partialClone', 'origin'], ['remote.origin.promisor', 'true'], ['remote.origin.url', 'ssh://host.invalid/r.git'], ['core.sshCommand', `touch "${mark}"; false`], ['protocol.ssh.allow', 'always']]) git('config', k, v)
    judge('git reset --hard other')
    judge('git branch -D other')
    expect(fs.existsSync(mark)).toBe(false)
  })

  // A program that hangs instead of git; Windows would need a real .exe for it.
  it.skipIf(process.platform === 'win32')('a git that does not answer: stopped, and in time for the hook', () => {
    const bin = path.join(tmp, 'slow')
    fs.mkdirSync(bin)
    fs.writeFileSync(path.join(bin, 'git'), '#!/bin/sh\nexec sleep 30\n', { mode: 0o755 })
    const before = process.env.PATH
    process.env.PATH = `${bin}${path.delimiter}${before}`
    const start = performance.now()
    try {
      expect(judge(Array.from({ length: 12 }, (_, n) => `git branch -D b${n}`).join('; ')).riskLevel).toBe('critical')
      expect(judge("git reset --hard; git branch --merged main | xargs git branch -D; ".repeat(6)).riskLevel).toBe('critical')
    } finally {
      process.env.PATH = before
    }
    expect(performance.now() - start).toBeLessThan(12_000)
  }, 20_000)

  it('submodules that are reset too count as "cannot tell"', () => {
    git('config', 'submodule.recurse', 'true')
    expect(judge('git reset --hard')).toEqual(STOP)
  })

  it('does not start a git that lies in the project', () => {
    const bin = path.join(repo, 'bin')
    fs.mkdirSync(bin)
    fs.writeFileSync(path.join(bin, process.platform === 'win32' ? 'git.exe' : 'git'), '#!/bin/sh\ntouch ran\n', { mode: 0o755 })
    const before = process.env.PATH
    process.env.PATH = `${bin}${path.delimiter}.${path.delimiter}${before}`
    try {
      expect(judge('git reset --hard')).toEqual(RUN)
      // The program lies above the folder that git works in, but still in the project.
      fs.mkdirSync(path.join(repo, 'sub'))
      expect(judge('git -C sub reset --hard')).toEqual(RUN)
      expect(judge('git reset --hard', path.join(repo, 'sub'))).toEqual(RUN)
      // The same folder under another name.
      const link = path.join(tmp, 'link')
      fs.symlinkSync(bin, link, 'junction')
      process.env.PATH = `${link}${path.delimiter}${before}`
      expect(judge('git reset --hard')).toEqual(RUN)
    } finally {
      process.env.PATH = before
    }
    for (const dir of [repo, path.join(repo, 'sub')]) expect(fs.existsSync(path.join(dir, 'ran'))).toBe(false)
  })
})

describe('git branch -D', () => {
  const STOPPED = { ruleId: 'git-branch-delete-unmerged', riskLevel: 'critical' }
  const feature = () => {
    git('switch', '-q', '-c', 'feature/x')
    commit('c.txt')
    git('switch', '-q', 'main')
  }

  it('is stopped when the branch holds commits that nothing else holds', () => {
    feature()
    for (const command of ['git branch -D feature/x', 'git branch -df feature/x', 'git branch --delete --force feature/x', `git -C "${repo}" branch -D feature/x`]) expect(judge(command), command).toEqual(STOPPED)
    expect(judge('git branch -D feature/x', repo, 'powershell')).toEqual(STOPPED)
  })

  it.each([
    ['merged', () => git('merge', '-q', '--no-ff', '-m', 'm', 'feature/x')],
    ['held by another branch', () => git('branch', 'copy', 'feature/x')],
    ['held by a tag', () => git('tag', 'v1', 'feature/x')],
    ['pushed', () => git('update-ref', 'refs/remotes/origin/feature/x', 'feature/x')],
  ])('runs when its commits are %s', (_name, save) => {
    feature()
    save()
    expect(judge('git branch -D feature/x').riskLevel).toBe('allow')
  })

  it('is stopped while the branch is still checked out: HEAD moves away first', () => {
    feature()
    git('switch', '-q', 'feature/x')
    expect(judge('git checkout main && git branch -D feature/x')).toEqual(STOPPED)
    git('switch', '-q', '--detach')
    expect(judge('git switch main && git branch -D feature/x')).toEqual(STOPPED)
    git('switch', '-q', 'main')
    git('merge', '-q', '--ff-only', 'feature/x')
    git('switch', '-q', 'feature/x')
    expect(judge('git checkout main && git branch -D feature/x').riskLevel).not.toBe('critical')
  })

  it('what else the line takes away holds nothing', () => {
    feature()
    git('update-ref', 'refs/remotes/origin/feature/x', 'feature/x')
    expect(judge('git branch -D feature/x').riskLevel).toBe('allow')
    expect(judge('git fetch origin && git branch -D feature/x').riskLevel).toBe('allow')
    for (const command of ['git fetch -p && git branch -D feature/x', 'git fetch --prune; git branch -D feature/x', 'git remote prune origin && git branch -D feature/x', 'git branch -D feature/x && git push origin --delete feature/x', 'git remote remove origin; git branch -D feature/x']) {
      expect(judge(command), command).toEqual(STOPPED)
    }
    git('config', 'fetch.prune', 'true')
    expect(judge('git pull && git branch -D feature/x')).toEqual(STOPPED)
    git('tag', 'v1', 'feature/x')
    git('config', '--unset', 'fetch.prune')
    expect(judge('git fetch -p && git branch -D feature/x').riskLevel).toBe('allow')
    expect(judge('git tag -d v1 && git fetch -p && git branch -D feature/x')).toEqual(STOPPED)
    git('merge', '-q', 'feature/x')
    expect(judge('git checkout main && git pull && git fetch -p && git branch -D feature/x').riskLevel).not.toBe('critical')
    expect(judge('git commit -am wip && git branch -D feature/x')).toEqual(STOPPED)
  })

  it('the branch before this one, and a list that can hold the branch itself', () => {
    feature()
    for (const command of ['git branch -D @{-1}', 'git branch -D -', 'git branch --merged feature/x | xargs git branch -D']) expect(judge(command), command).toEqual(STOPPED)
    for (const command of [
      "git branch --merged main | grep -v '^\\*' | xargs git branch -D",
      'git branch --merged origin/main | xargs git branch -D',
      "git branch --merged release | grep -vE 'main|release' | xargs git branch -D",
      'git checkout release && git branch --merged release | xargs git branch -D',
    ]) {
      expect(judge(command).ruleId, command).not.toBe('git-branch-delete-unmerged')
    }
    expect(judge('git checkout main && git branch --merged release | xargs git branch -D')).toEqual(STOPPED)
  })

  it('two branches that hold only each other are both lost', () => {
    feature()
    git('branch', 'copy', 'feature/x')
    expect(judge('git branch -D feature/x copy')).toEqual(STOPPED)
    expect(judge('git branch -D feature/x && git branch -D copy')).toEqual(STOPPED)
    expect(judge('git branch -D copy').riskLevel).toBe('allow')
  })

  it('a branch that does not exist loses nothing; a name that is not fixed cannot be checked', () => {
    expect(judge('git branch -D nothing').riskLevel).toBe('allow')
    for (const command of ['git branch -D "$B"', 'git branch -D $(git branch | grep old)', 'git branch | xargs git branch -D']) expect(judge(command), command).toEqual(STOPPED)
    expect(judge('git branch --merged | grep -v main | xargs git branch -D').riskLevel).not.toBe('critical')
  })

  it('leaves the checked deletion to git', () => {
    feature()
    expect(judge('git branch -d feature/x').riskLevel).toBe('allow')
    expect(judge('git branch -rD origin/feature/x').riskLevel).toBe('allow')
  })
})

describe('git push -f with a name that can be a tag or a branch', () => {
  const FORCED = { ruleId: 'git-force-push-protected-branch', riskLevel: 'critical' }
  it('is judged by what the name is in this repository', () => {
    git('branch', 'v2')
    git('tag', 'nightly')
    for (const command of ['git push -f origin nightly', 'git push origin +nightly', 'cd . && git push --force origin HEAD:nightly']) expect(judge(command), command).toEqual(FORCED)
    for (const command of ['git push -f origin v2', 'git push origin +v2', 'git push origin nightly']) expect(judge(command).riskLevel, command).not.toBe('critical')
    expect(judge('git push -f origin refs/tags/v2')).toEqual(FORCED)
    git('tag', 'v2')
    expect(judge('git push -f origin v2')).toEqual(FORCED)
  })

  it('one that is neither counts as a tag when it looks like a version', () => {
    expect(judge('git push -f origin v1.0.0')).toEqual(FORCED)
    expect(judge('git push -f origin other').riskLevel).not.toBe('critical')
    expect(judge('git push -f origin latest').riskLevel).not.toBe('critical')
  })
})

describe('a folder with a repository in it, sent to another machine', () => {
  const rule = (command: string, cwd = tmp) => judge(command, cwd).ruleId
  it('`$PWD` is the folder of the shell, also after `env -C` has moved', () => {
    fs.mkdirSync(path.join(tmp, 'plain'))
    const plain = path.join(tmp, 'plain')
    expect(rule(`env -C '${plain}' scp -r "$PWD" u@host.example:/x`, repo)).toBe('packed-repo-upload')
    expect(rule(`env -C '${repo}' scp -r "$PWD" u@host.example:/x`, plain)).toBe('default-allow')
    write('a.txt', 'changed\n')
    expect(rule(`env -C '${plain}' git -C "$PWD" reset --hard`, repo)).toBe('git-reset-hard-unsaved')
    expect(rule(`git -C '${plain}' -C "$PWD" reset --hard`, repo)).toBe('git-reset-hard-unsaved')
  })

  it('is seen on the disk', () => {
    fs.mkdirSync(path.join(tmp, 'plain'))
    expect(rule('rsync -a repo/ u@host.example:/srv')).toBe('packed-repo-upload')
    expect(rule('rsync -a . u@host.example:/srv', repo)).toBe('packed-repo-upload')
    expect(rule('scp -r . u@host.example:/srv')).toBe('packed-repo-upload') // the repository is one folder below
    expect(rule('rsync -a plain/ u@host.example:/srv')).toBe('default-allow')
    expect(rule('rsync -a . u@host.example:/srv', path.join(tmp, 'plain'))).toBe('default-allow')
    expect(rule('rsync -a --exclude .git repo/ u@host.example:/srv')).toBe('default-allow')
    expect(rule('rsync -a repo/ localhost:/srv')).toBe('default-allow')
    expect(rule('cp -r repo /tmp/x1 && scp -r /tmp/x1 u@host.example:/srv')).toBe('packed-repo-upload')
    expect(rule('cp -r plain /tmp/x1 && scp -r /tmp/x1 u@host.example:/srv')).toBe('default-allow')
    expect(rule("echo 'put -r repo' | sftp u@host.example")).toBe('packed-repo-upload')
    expect(rule("echo 'put -r plain' | sftp u@host.example")).toBe('default-allow')
  })
})
