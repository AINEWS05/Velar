import { describe, expect, it } from 'vitest'
import { plainLine, withoutCapture } from '../src/plain-line'
import { mayBePlainer, mayCapture } from '../src/wrapper-names'

/**
 * The plainest form of a line (0.8.0): the same command, written as the rules
 * expect it. It takes the place of the typed line, so it must do the same.
 * All commands of the lists in all forms are in the CLI (tests/ways); here is
 * what is changed, and what is left alone. Nothing is run.
 */
const plain = (line: string) => (mayBePlainer(line) ? plainLine(line) : line)

describe('is written more plainly', () => {
  it.each([
    // quotes, blanks, paths
    [`"git" 'push' origin "main"`, 'git push origin main'],
    [`g''it p\\ush`, 'git push'],
    [`rm \\\n  -rf \\\n  dist`, 'rm -rf dist'],
    ['/usr/bin/git status', 'git status'],
    ['sudo /bin/rm -rf dist', 'sudo rm -rf dist'],
    ['LANG=C ls src', 'ls src'],
    // options in front of the first word
    ['git -C . --no-pager log', 'git log'],
    ['git -c color.ui=never diff', 'git diff'],
    ['kubectl -n production apply -f a.yaml', 'kubectl apply -f a.yaml -n production'],
    ['docker --context prod push o/a', 'docker push o/a --context prod'],
    ['docker --context prod exec web ls', 'docker exec --context prod web ls'],
    ['pnpm -C web publish', 'pnpm publish -C web'],
    ['npm --prefix . install', 'npm install'],
    ['aws --region x --output json s3 ls', 'aws s3 ls --region x'],
    // values right behind the letter
    ['kubectl get pods -nproduction', 'kubectl get pods -n production'],
    [`python3 -c'print(1)'`, `python3 -c 'print(1)'`],
    [`git commit -m"a b"`, `git commit -m "a b"`],
    // values in variables
    ['V=push; git "$V" origin', 'git push origin'],
    ['git status; V=-rf; rm $V dist', 'git status; rm -rf dist'],
    ['if true; then V=dist; ls "$V"; fi', 'if true; then ls dist; fi'],
    ['( V=dist; ls "$V" ); echo ok', '( ls dist ); echo ok'],
    ['for f in a b; do V=dist; ls "$V/$f"; done', 'for f in a b; do ls "dist/$f"; done'],
    // a group that is the whole line
    ['( ls src )', 'ls src'],
  ])('%s', (typed, expected) => {
    expect(plain(typed)?.trim()).toBe(expected)
  })

  it('an option is never lost when a line break stands next to it', () => {
    expect(plain('docker \\\n  --context \\\n  prod \\\n  exec \\\n  db \\\n  ls')).toBe('docker exec --context prod db ls')
  })
})

describe('stays as it was typed', () => {
  it.each([
    // The quotes say something.
    `echo "a  b"`,
    `grep '$HOME' a.txt`,
    `ls '*.ts'`,
    // A path of Windows.
    'type C:\\proj\\a.txt',
    'type .\\proj\\a.txt',
    // Another program of that name.
    'PATH=./bin:$PATH /usr/bin/git status',
    '/tmp/x/git status',
    // git in another folder, with other settings
    'git -C ../other status',
    'git -c core.sshCommand=./x fetch',
    // The value may not be set there, may be another one, or is read by the program.
    'a && V=dist; ls "$V"',
    'a ||\nV=dist; ls "$V"',
    'if a; then V=dist; fi; ls "$V"',
    'if a; then V=dist; else V=src; fi; ls "$V"',
    'if a; then V=dist; ls; else ls "$V"; fi',
    'case a in a)\nV=dist; ls "$V";; b) ls "$V";; esac',
    '(V=dist; ls); ls "$V"',
    'a || { V=dist; }; ls "$V"',
    'ls "$V"; V=dist; echo "$V"',
    'for f in a b; do ls "$V"; V=dist; echo "$V"; done',
    'f() { ls "$V"; }; V=dist; f',
    'V=dist; read V; ls "$V"',
    'V=dist; V=src; ls "$V"',
    'V=dist; ls "${V%x}"',
    'V="a b"; ls $V',
    'IFS=,; V=a,b; ls $V',
    'DATABASE_URL=x; echo $DATABASE_URL',
  ])('%s', (line) => {
    expect(plain(line)).toBe(line)
  })
})

describe('an output that is only shown or never used', () => {
  it.each([
    ['x=$(ls src)', 'ls src'],
    ['echo "$(ls src)"', 'ls src'],
    ['x=$(ls src); echo "$x"', '( ls src); echo "_"'],
    ['x=$(ls src); echo "a ${x%/} ${#x}"', '( ls src); echo "a _ _"'],
    ['echo "$( ( x=$(ls src) ) )"', 'ls src'],
  ])('%s', (line, expected) => {
    expect(mayCapture(line)).toBe(true)
    expect(withoutCapture(line)?.trim()).toBe(expected)
  })

  it.each(['x=$(ls src); rm "$x"', 'echo "$(ls src)" | sh', 'echo "$(ls src)" > a.sh', 'x=$((1 + 2))', 'x=$(ls src); echo "${x:-$y}"'])('is used: %s', (line) => {
    expect(withoutCapture(line)).toBeNull()
  })

  it.each([
    ['x=$(ls src); echo "$x"; y=$(ls test)', '( ls src); echo "_"; y=$(ls test)'],
    ['x=$(ls src)', null],
    ['x=$(ls src); echo "${#x} ${x:+set} ${x:0:4}"', null],
    ['x=$(ls src); echo "${#x} $x"', '( ls src); echo "_ _"'],
  ])('only what is printed: %s', (line, expected) => {
    expect(withoutCapture(line, true)?.trim() ?? null).toBe(expected)
  })

  it('is left alone when there are very many', () => {
    expect(withoutCapture('x=$(ls); '.repeat(500))).toBeNull()
  })
})

describe('long lines', () => {
  const N = 60_000
  it.each([
    ['assignments', 'a=1; '.repeat(N / 5) + 'echo $a'],
    ['other names each time', Array.from({ length: N / 12 }, (_, k) => `v${k}=1; `).join('') + Array.from({ length: 1000 }, (_, k) => `echo $v${k}; `).join('')],
    ['options', 'git -C . log; '.repeat(N / 14)],
    ['outputs', 'x=$(ls); '.repeat(N / 9)],
    ['nested outputs', 'echo ' + '$(echo '.repeat(3000) + 'x' + ')'.repeat(3000)],
    ['blanks', 'python3 ' + ' '.repeat(N) + 'x'],
  ])('%s', (_, line) => {
    const start = performance.now()
    plain(line)
    withoutCapture(line)
    // Usually below 0.1 seconds. An algorithm that grows with the square takes 6 to 30.
    expect(performance.now() - start).toBeLessThan(3000)
  })
})
