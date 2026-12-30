import { describe, expect, it } from 'vitest'
import { classifyPayload } from '../../cli/src/classify'
import { placedCommands } from '../src/line-reader'
import { withGivenWords } from '../src/given-words'
import { evaluate } from '../src/index'
import { fastestMs } from './speed'

/**
 * `sh -c '… "$1"' name production` (given-words.ts, 2026-12-29): the words
 * behind the text are put in, and the line gets the answer of the typed one.
 * Every line is only judged, never run.
 */
const judge = (command: string) => evaluate(classifyPayload({ tool_name: 'Bash', tool_input: { command }, cwd: '/home/u/proj' }).operation)
const isStopped = (command: string) => judge(command).riskLevel === 'critical'

/** The words of `line` go into `text`. */
const fill = (text: string, line = '', more = false, place?: string) => withGivenWords(text, { line, name: 'sh', words: placedCommands(line)?.[0]?.words ?? [], more, place })

describe('the text with the words in it', () => {
  it.each([
    // $0, $1, $2
    ['a "$1"', '_ x', 'a x'],
    ['a $1 $2', '_ x y', 'a x y'],
    ['a "$0"', 'me x', 'a me'],
    ['a "$0"', '', 'a sh'],
    ['a ${1} "${2}"', '_ x y', 'a x y'],
    ['a $10', '_ x', 'a x0'],
    ['a "$2"|b', '_ x', 'a "$2"|b'],
    ['a $2|b', '_ x', 'a $2|b'],
    // $@, $*, $#
    ['"$@"', '_ npm test', 'npm test'],
    ['"$0" "$@"', 'npm run "a b"', 'npm run "a b"'],
    ['x "$*"', '_ a b', 'x "a b"'],
    ['x $*', "_ a 'b c'", 'x a b c'],
    ['x "- $@ -"', '_ a b', 'x "- a" "b -"'],
    ['x "- $* -"', '_ a b', 'x "- a b -"'],
    ['x "${@:2}"', '_ a b c', 'x b c'],
    ['x $#', '_ a b', 'x 2'],
    // The value itself
    ['a "$1"', "_ 'x y'", "a 'x y'"],
    ['a $1', "_ 'x y'", 'a x y'],
    ['a "b/$1/c"', "_ 'x \"y'", 'a "b/x \\"y/c"'],
    ['a "$1"', "_ '$HOME'", "a '$HOME'"],
    ['a "$1"', "_ 'A=1'", "a 'A=1'"],
    ['a "$1"', '_ "x y"', 'a "x y"'],
    ['a "$1"', '_ ~/x', 'a ~/x'],
    ['"$@"', "_ find . -exec a '{}' +", "find . -exec a '{}' +"],
    ['set "$1"; a "$2"', '_ -x b', 'set -x; a b'],
    ['a "$1"', '_ HEAD~1', 'a HEAD~1'],
    ['a "$1"', "_ 'f({})'", "a 'f({})'"],
    // `set` as a word of another program, and the one that changes no words
    ['kubectl set image "$1"', '_ x', 'kubectl set image x'],
    ['a --set b="f()" "$1"', '_ x', 'a --set b="f()" x'],
    ['set -euo pipefail\na "$1"', '_ x', 'set -euo pipefail\na x'],
    ['for f in "$@"; do a "$f"; done', '_ x y', 'for f in x y; do a "$f"; done'],
    // One command: what the line says is the same in it.
    ['"$@"', '_ ls *.md "$V" $W', 'ls *.md "$V" $W'],
    ['exec "$0" "$@"', 'ls *.md', 'exec ls *.md'],
    // `${1:-x}`
    ['a ${1:-x}', '_', 'a x'],
    ['a "${1:-x}"', '_ y', 'a y'],
    ['a "${1:-x}"', "_ ''", 'a x'],
    ['a "${1:?no name}"', '_ y', 'a y'],
    // shift
    ['shift; "$@"', '_ a npm test', 'shift; npm test'],
    ['a "$1"; shift 2; b "$1"', '_ x y z', 'a x; shift 2; b z'],
    // In other quotes, in a heredoc, in $( … )
    ['a "$(b "$1")"', '_ x', 'a "$(b x)"'],
    ['a "it\'s $1"', '_ x', 'a "it\'s x"'],
    ["cat <<E\n$1 'and' $2\nE\na $1", '_ x y', "cat <<E\nx 'and' y\nE\na x"],
    ["# don't\na $1", '_ x', "# don't\na x"],
  ])('%s with %s', (text, line, filled) => {
    expect(fill(text, line)).toEqual({ text: filled, exact: true })
  })

  it.each([
    ["awk '{print $1}' a.txt", '_ x'],
    ["cat <<'E'\n$1\nE", '_ x'],
    ['a \\$1 $$ $? $V', '_ x'],
    ["f() { b; }; awk '{print $1}' a.txt; f", '_ x'],
    ['npm test', '_ x y'],
    ["cat > a.js <<'E'\nfunction f() { return '$1' }\nE", '_ x'],
  ])('nothing goes into %s', (text, line) => {
    expect(fill(text, line)).toEqual({ text, exact: true })
  })

  it.each([
    // Its own words
    ['f() { a "$1"; }; f x', '_ y'],
    ['set -- x; a "$1"', '_ y'],
    ['set x; a "$1"', '_ y'],
    ['set "$1"; a "$1"', '_ y'],
    ['function f { a "$1"; }; f x', '_ y'],
    ['for x; do a "$x" "$1"; done', '_ y'],
    ['while [ $# -gt 0 ]; do a "$1"; shift; done', '_ x y'],
    // Taken apart
    ['a "${1%.*}"', '_ x.y'],
    ['a "${#1}"', '_ x'],
    // A file of find
    ['a "$1"', '_ {}'],
  ])('not known: %s', (text, line) => {
    expect(fill(text, line)).toEqual({ text, exact: false })
  })

  it('behind xargs more words come, and one in the place of others is not known', () => {
    expect(fill('a "$1" "$2"', '_ x', true)).toEqual({ text: 'a x "$2"', exact: false })
    expect(fill('a "$@"', '_ x', true)).toEqual({ text: 'a "$@"', exact: false })
    expect(fill('a "$1"', '_ x%', true, '%')).toEqual({ text: 'a "$1"', exact: false })
  })

  it('a variable of the line goes in as it stands, and is no reason to let the line through', () => {
    expect(fill('V=1; a "$1"', '_ "$V"')).toEqual({ text: 'V=1; a "$V"', exact: false })
    expect(fill('cd b; a "$@"', '_ *.txt')).toEqual({ text: 'cd b; a *.txt', exact: false })
    expect(fill('a "$2"', '_ $V b')).toEqual({ text: 'a b', exact: false })
    expect(fill('a "x $1"', '_ "${V}"')).toEqual({ text: 'a "x ${V}"', exact: false })
    expect(fill('a "$1"', '_ *.txt')).toEqual({ text: 'a *.txt', exact: false })
  })
})

const WAYS: Record<string, (stage: string) => string> = {
  '"$1"': (s) => `sh -c 'kubectl apply -n "$1" -f x.yaml' _ ${s}`,
  '$1': (s) => `sh -c 'kubectl apply -n $1 -f x.yaml' _ ${s}`,
  '$0': (s) => `bash -c 'kubectl apply -n "$0" -f x.yaml' ${s}`,
  '$2': (s) => `bash -c 'cd "$1" && kubectl apply -n "$2" -f x.yaml' _ app ${s}`,
  '"$@"': (s) => `sh -c '"$@"' _ kubectl apply -n ${s} -f x.yaml`,
  '"$0" "$@"': (s) => `bash -c '"$0" "$@"' kubectl apply -n ${s} -f x.yaml`,
  '$* in the middle': (s) => `sh -c 'kubectl $* -f x.yaml' _ apply -n ${s}`,
  '${1:-x}': (s) => `sh -c 'kubectl apply -n "\${1:-staging}" -f x.yaml' _ ${s}`,
  '${1:-x} without a word': (s) => `sh -c 'kubectl apply -n "\${1:-${s}}" -f x.yaml'`,
  'behind shift': (s) => `bash -c 'shift; kubectl apply -n "$1" -f x.yaml' _ a ${s}`,
  'a part of a word': (s) => `bash -c 'kubectl apply -n "shop-$1" -f x.yaml' _ ${s}`,
  'behind cd and &&': (s) => `cd app && bash -lc 'kubectl apply -n "$1" -f x.yaml' _ ${s} 2>&1 | tail -5`,
  'under env': (s) => `env A=1 bash -c 'kubectl apply -n "$1" -f x.yaml' _ ${s}`,
  'under sudo': (s) => `sudo sh -c 'kubectl apply -n "$1" -f x.yaml' _ ${s}`,
  'in a shell in a shell': (s) => `bash -c 'sh -c "kubectl apply -n \\"\\$1\\" -f x.yaml" _ "$1"' _ ${s}`,
  'on another machine': (s) => `ssh host.example "sh -c 'kubectl apply -n \\$1 -f x.yaml' _ ${s}"`,
  'in a container': (s) => `docker exec web sh -c 'kubectl apply -n "$1" -f x.yaml' _ ${s}`,
  'a script that is written and run': (s) => `cat > d.sh <<'EOF'\nset -euo pipefail\nkubectl apply -n "$1" -f x.yaml\nEOF\nbash d.sh ${s}`,
  'a script that is made executable': (s) => `cat > d.sh <<'EOF'\n#!/bin/bash\nkubectl apply -n "$1" -f x.yaml\nEOF\nchmod +x d.sh && ./d.sh ${s}`,
  'bash -s': (s) => `bash -s -- ${s} <<'EOF'\nkubectl apply -n "$1" -f x.yaml\nEOF`,
}

describe('a line with words for its script', () => {
  it.each(Object.entries(WAYS))('%s', (_, write) => {
    expect(judge(write('production')), write('production')).toEqual({ ruleId: 'kubernetes-apply-prod', riskLevel: 'critical' })
    expect(isStopped(write('staging')), write('staging')).toBe(false)
  })

  it.each([
    ['rm -rf "$1"', '~', 'dist'],
    ['git push "$@"', '-f origin main', 'origin feat/x'],
    ['cat "$1"', '~/.ssh/id_ed25519', 'README.md'],
    ['terraform "$1" -auto-approve', 'destroy', 'plan'],
    ['npm "$1"', 'publish', 'test'],
  ])('%s', (text, danger, twin) => {
    expect(isStopped(`sh -c '${text}' _ ${danger}`)).toBe(true)
    expect(isStopped(`sh -c '${text}' _ ${twin}`)).toBe(false)
  })

  it('what is not known does not become harmless', () => {
    for (const line of [
      `sh -c 'rm -rf "$1"' _ "$D"`,
      `sh -c 'rm -rf "$1/"' _`,
      `echo / | xargs sh -c 'rm -rf "$1"' _`,
      `echo / | xargs -I% sh -c 'rm -rf "$1"' _ %`,
      `find / -maxdepth 1 -exec sh -c 'rm -rf "$1"' _ {} \\;`,
      `sh -c 'f() { rm -rf "$1"; }; f /' _ dist`,
      `sh -c 'set -- /; rm -rf "$1"' _ dist`,
    ]) expect(isStopped(line), line).toBe(true)
  })

  it('words that the text does not use are only words', () => {
    expect(isStopped("sh -c 'npm test' _ production")).toBe(false)
    expect(isStopped(`sh -c 'echo "$1"' _ 'terraform destroy'`)).toBe(isStopped("echo 'terraform destroy'"))
  })

  it.each([
    ['many places', `sh -c '${'echo "$1"; '.repeat(5000)}' _ x`],
    ['many words', `sh -c 'echo "$@"' _ ${'a '.repeat(30_000)}`],
    ['many places for many words', `sh -c '${'echo "$@"; '.repeat(2000)}' _ ${'a '.repeat(10_000)}`],
    ['many quotes', `sh -c 'echo ${'"$1'.repeat(15_000)}' _ x`],
    ['many heredocs', `sh -c '${'cat <<E\n$1\nE\n'.repeat(3000)}' _ x`],
  ])('a line made to be slow: %s', (_, line) => {
    expect(fastestMs(1500, (mark) => void judge(mark + line))).toBeLessThan(1500)
  }, 30_000)
})
