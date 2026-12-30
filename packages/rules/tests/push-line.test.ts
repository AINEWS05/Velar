import { describe, it, expect } from 'vitest'
import { evaluate } from '../src/index'
import { fastestMs } from './speed'

/**
 * `git-force-push-protected-branch` in a command of several lines (2026-12-27):
 * the flag and "main" count only on the line of the push, or in what its
 * variables get. The texts are only judged, never run. More of them are in
 * cases/runs-bash-only.txt and cases/stopped.txt.
 */
const RULE = 'git-force-push-protected-branch'
const judge = (command: string, shellDialect?: 'bash' | 'powershell' | 'auto') => evaluate({ operationType: 'bash', command, cwd: '/home/u/proj', shellDialect })

/** What stopped a push to a new branch while the pictures of pull request 47 were sent, as it was written. */
const PICTURES = String.raw`cd /home/u/proj && T=/tmp/work; gh api repos/me/app/check-runs/1/annotations -q '.[].message' | head -3
export GIT_INDEX_FILE=$T/pictures.index; rm -f "$GIT_INDEX_FILE"
printf '{\n  "git": { "deploymentEnabled": false }\n}\n' > $T/pictures-vercel.json
b=$(git hash-object -w $T/pictures-vercel.json); for p in vercel.json apps/web/vercel.json; do git update-index --add --cacheinfo 100644,$b,$p; done
printf '# PR #47 の写真\n\nログイン後の画面を、作り物のデータで撮った写真です。main にはマージしません。\n' > $T/pictures-readme.md
git update-index --add --cacheinfo 100644,$(git hash-object -w $T/pictures-readme.md),README.md
for f in $T/shots/*.png; do git update-index --add --cacheinfo 100644,$(git hash-object -w $f),pr-47/$(basename $f); done
tree=$(git write-tree); unset GIT_INDEX_FILE
commit=$(printf 'docs: pictures for PR 47, made-up data only (never merged)\n' | git commit-tree $tree)
echo $commit > $T/pictures.sha; git ls-tree -r --name-only $commit | wc -l; git status --short | head -3
git push origin $commit:refs/heads/pictures/pr-47 2>&1 | tail -2; cat $T/pictures.sha`

describe('a push that forces nothing', () => {
  it('is no force push because of `rm -f` and a sentence on other lines', () => {
    expect(judge(PICTURES).riskLevel).not.toBe('critical')
    // With the commit written out, too.
    const fixed = PICTURES.replace(/^commit=.*$/m, 'commit=1a2b3c4')
    expect(judge(fixed).riskLevel).not.toBe('critical')
    // The same text with a flag on the push, to main.
    expect(judge(fixed.replace('refs/heads/pictures/pr-47', 'main').replace('git push', 'git push -f')).ruleId).toBe(RULE)
  })

  it('needs all three to be on other lines: on the line of the push they count', () => {
    expect(judge('b=feat/x\nrm -f a.idx\necho "not in main"\ngit push origin $b').ruleId).not.toBe(RULE)
    expect(judge('rm -f a.idx; echo "not in main"; git push origin $b').ruleId).toBe(RULE)
    // The value stands on the line: it is the push that one would type (0.8.0, plain-line.ts).
    expect(judge('b=feat/x\nrm -f a.idx; echo "not in main"; git push origin $b').ruleId).not.toBe(RULE)
    expect(judge('b=main\nrm -f a.idx; echo "not in x"; git push -f origin $b').ruleId).toBe(RULE)
  })
})

describe('which commit goes out is the output of a command (2026-12-27)', () => {
  const C = 'C=$(git rev-parse HEAD)\n'

  it.each(['$C:refs/heads/my-branch', '"$C:refs/heads/my-branch"', '${C}:my-branch', '"${C}":heads/feat/x', '$(git rev-parse HEAD):refs/heads/my-branch', '"$(git stash create)":wip/one', '$C:refs/heads/main-page', '$C:a $C:b'])(
    'to a branch that is written out: %s',
    (ref) => {
      for (const flags of ['', '-u ']) expect(judge(`${C}git push ${flags}origin ${ref}`).riskLevel).not.toBe('critical')
      // Forced, or with a `+`, it is stopped as before.
      for (const flags of ['--force ', '-f ', '--force-with-lease ', '--delete ']) expect(judge(`${C}git push ${flags}origin ${ref}`).riskLevel).toBe('critical')
      expect(judge(`${C}git push origin +${ref.replace(/^"/, '').replace(/"$/, '')}`).riskLevel).toBe('critical')
    },
  )

  it.each(['$C:main', '$C:refs/heads/main', '$C:heads/master', '$C:refs/heads/Main', '$C:HEAD', '$C:', '$C', '$C:$B', '$C:refs/heads/$B', '$C:refs/heads/$(cat b)', '$C:refs/tags/v1', '$C:my-branch $C', '$(cat f)', '$(cat f):${B:-x}'])(
    'to main, or to one that is not written out: %s',
    (ref) => {
      expect(judge(`${C}git push origin ${ref}`).riskLevel).toBe('critical')
    },
  )

  it('a remote that is not written out, and a text that becomes a second branch', () => {
    expect(judge(`${C}git push $(cat remote) $C:refs/heads/my-branch`).riskLevel).toBe('critical')
    for (const c of ['C="+HEAD:main x"', 'C=$(echo "+HEAD:main x")']) expect(judge(`${c}\ngit push origin $C:refs/heads/my-branch`).riskLevel).toBe('critical')
  })
})

describe('a force push to main stays one', () => {
  const flags: Array<[string, string]> = [
    ['', '--force'],
    ['F=--force\n', '$F'],
    ['A=-f\nF=$A\n', '"$F"'],
    ['F=\nif [ -n "$X" ]; then\n  F=-f\nfi\n', '$F'],
    ['F=(\n  --force\n)\n', '"${F[@]}"'],
    ['', '${F:---force}'],
  ]
  const branches: Array<[string, string]> = [
    ['', 'main'],
    ['', 'HEAD:refs/heads/main'],
    ['', 'HEAD:heads/main'],
    ['b=main\n', '$b'],
    ['b=feat/x\n[ -n "$X" ] && b=main\n', 'HEAD:"$b"'],
    ['b=ma\nc=in\necho main\n', '$b$c'],
    ['git checkout main\n', ''],
    ['git checkout main\n', 'HEAD'],
  ]
  const all = flags.flatMap(([f, flag]) => branches.flatMap(([b, branch]) => [`${f}${b}git push ${flag} origin ${branch}`, `rm -f z\n${b}${f}git push origin ${branch} ${flag}`]))
  it.each(all)('%s', (command) => {
    expect(judge(command).riskLevel).toBe('critical')
  })

  it('in PowerShell the whole text is looked at, as before', () => {
    expect(judge('$b = "main"\ngit push --force origin $b', 'powershell').riskLevel).toBe('critical')
  })
})

describe('texts made to be slow', () => {
  const push = '\nrm -f x\necho main\ngit push origin $a:refs/heads/feat/x'
  it.each([
    ['one word many times', 'read '.repeat(9000) + push],
    ['open parentheses', '('.repeat(30000) + push],
    ['variables of variables', Array.from({ length: 3000 }, (_, i) => `v${i + 1}=$v${i}`).join('\n') + '\na=$v3000' + push],
    ['many pushes', 'a=1' + push + '\ngit push origin $a:refs/heads/feat/y'.repeat(1500)],
    ['many heredocs', 'cat <<A\nA\n'.repeat(6000) + push],
  ])('%s', (_name, command) => {
    expect(fastestMs(1500, (mark) => void judge(mark + command))).toBeLessThan(1500)
  }, 30_000)
})
