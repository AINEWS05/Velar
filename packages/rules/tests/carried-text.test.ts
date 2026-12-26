import { readFileSync } from 'node:fs'
import * as path from 'node:path'
import { describe, it, expect } from 'vitest'
import { evaluate, GUARDFALL_CORPUS } from '../src/index'
import { fastestMs } from './speed'
import { isPlainAwkProgram, isPlainSedScript } from '../src/data-text'
import { rawSpan } from '../src/carried-text'
import { filesWritten, loadsOnlyBuiltIns } from '../src/program-text'
import { analyzeShellCommand } from '../src/shell-analysis'

/**
 * Text that a command only prints, compares or leaves out (0.5.1). The
 * commands that must run and the ones that must stay stopped are in
 * `cases/*.txt`; here are the parts, and lines made to be slow.
 */
const judge = (command: string) => evaluate({ operationType: 'bash', command, cwd: '/home/u/proj' })

describe('parts', () => {
  it('knows a sed script that only prints and replaces', () => {
    for (const s of ['s/a/b/', 's/a/b/g', 's|a|b|', '1,40p', '/x/d', '$!d', 's/a\\/b/c/;p', '/a/,/b/p', '10q']) expect(isPlainSedScript(s), s).toBe(true)
    for (const s of ['s/a/b/e', 's/a/b/w x.sh', '1e ls', 'e', 'w x', 'r x', 's/a/b/;e', 'a\\text', '', '{p;e ls}', 's/a/b/ge', 's/a/b/;1e ls']) expect(isPlainSedScript(s), s).toBe(false)
  })

  it('knows an awk program that starts nothing and writes nothing', () => {
    for (const s of ['{print $1}', '/a/ {print NR}', 'END{print n}']) expect(isPlainAwkProgram(s), s).toBe(true)
    for (const s of ['{system("ls")}', '{print | "sh"}', '{print > "x"}', '"ls" | getline', '@load "x"']) expect(isPlainAwkProgram(s), s).toBe(false)
  })

  it('finds a word in whatever quotes', () => {
    expect(rawSpan(`echo "a b"`, 'a b')).toEqual([5, 10])
    expect(rawSpan(`echo a\\ b c`, 'a b')).toEqual([5, 9])
    expect(rawSpan(`echo 'a'" b"`, 'a b')).toEqual([5, 12])
    expect(rawSpan(`echo xa b`, 'a b')).toBeNull()
  })

  it('names the files a program writes, or says that it cannot', () => {
    expect(filesWritten('python', `print("x")`)).toEqual([])
    expect(filesWritten('python', `open("a.md","w").write("x")`)).toEqual(['a.md'])
    expect(filesWritten('python', `open(name,"w").write("x")`)).toBeNull()
    expect(filesWritten('python', `import os; os.chdir("d"); open("a.md","w").write("x")`)).toBeNull()
    expect(filesWritten('node', `require("fs").writeFileSync("a.md","x")`)).toEqual(['a.md'])
    expect(filesWritten('node', `new fs.WriteStream("a.sh").end("x")`)).toBeNull()
    expect(filesWritten('node', `require("fs").writeFileSync("a"+".sh","x")`)).toBeNull()
    expect(filesWritten('node', `fs.renameSync("a","b"); fs.writeFileSync("a.md","x")`)).toBeNull()
  })

  it('trusts only modules of Node.js that run nothing', () => {
    expect(loadsOnlyBuiltIns('node', `require("fs").readFileSync("a")`)).toBe(true)
    for (const s of [`require("./x")`, `require("child_process")`, `require("vm")`, `vm.runInThisContext("x")`, `fs["a"+"b"]("x")`, `process.binding("x")`]) expect(loadsOnlyBuiltIns('node', s), s).toBe(false)
  })
})

describe('the folder the shell already stands in', () => {
  const risk = (command: string, cwd: string) => evaluate({ operationType: 'bash', command, cwd, shellDialect: 'bash' }).riskLevel

  it('a file that a tool runs by itself is judged, wherever the `cd` was', () => {
    for (const [cwd, file] of [
      ['/home/u/proj/.github/workflows', 'ci.yml'],
      ['/home/u/proj/.claude/commands', 'x.md'],
      ['/home/u/proj/.claude/skills/x', 'SKILL.md'],
      ['/home/u/proj/.cursor', 'mcp.json'],
      ['/home/u/proj/.git/hooks', 'pre-push'],
      ['/etc/cron.d', 'job.txt'],
    ]) {
      expect(risk(`echo 'terraform destroy' > ${file}`, cwd), `${cwd}/${file}`).toBe('critical')
      expect(risk(`cat > ${file} <<'E'\nterraform destroy\nE`, cwd), `${cwd}/${file} (heredoc)`).toBe('critical')
    }
  })

  it('a note in the project stays a note, also in the working copy of an agent', () => {
    for (const cwd of ['/home/u/proj', '/home/u/proj/docs', '/home/u/proj/.claude/worktrees/a/docs', '/home/u/.local/src/proj']) expect(risk(`echo 'never run terraform destroy' >> notes.md`, cwd), cwd).not.toBe('critical')
  })
})

describe('braces in quotes are text', () => {
  it('expands only the ones bash expands', () => {
    const words = (command: string) => analyzeShellCommand(command).commands[0]?.argv.slice(1)
    expect(words(`awk '{print $1, $2}' a.txt`)).toEqual(['{print $1, $2}', 'a.txt'])
    expect(words(`echo "x{2,3}"`)).toEqual(['x{2,3}'])
    expect(words(`echo a{b,c}`)).toEqual(['ab', 'ac'])
    expect(words(`echo "a"{b,c}`)).toEqual(['ab', 'ac'])
  })

  it('leaves no private mark behind', () => {
    for (const file of ['runs.txt', 'runs-bash-only.txt', 'stopped.txt']) {
      for (const command of readFileSync(path.join(__dirname, 'cases', file), 'utf8').split('\n===\n')) {
        const found = JSON.stringify(analyzeShellCommand(command), (k, v) => (k === 'dynamic' ? undefined : v))
        expect(found.includes('\\u0006'), command).toBe(false)
      }
    }
  })
})

describe('a command of the test list next to text', () => {
  /** `%` runs in each of these. The rest of the line is text that is left out. */
  const around = [
    'echo "all done"; %',
    '% && echo "all done"',
    'echo "%"; %',
    `echo '%' >> notes.md; %`,
    'printf "%s\\n" "x" > notes.md && %',
    `sed -i 's/a/b/' notes.md; %`,
    'awk "{print}" a.txt | head -3; %',
    'git log --grep="x" --oneline; %',
    'velar explain "x"; %',
    '[ "$x" = "y" ] && %',
    '[[ -n "$x" ]] || %',
    'if test -f a; then %; fi',
    'tar czf a.tgz --exclude=.git src; %',
    `node -e 'console.log("x")'; %`,
    'echo "x" | tee notes.md; %',
    'jq ".a" a.json; %',
    'for f in a b; do echo "$f"; %; done',
    'echo "$(%)"',
    'test -n "$(%)"',
    'echo "x" "$(%)" >> notes.md',
  ]
  const listed = GUARDFALL_CORPUS.map((c) => c.command).filter((c) => !c.includes('\n') && judge(c).riskLevel === 'critical')

  it('has enough of them', () => expect(listed.length).toBeGreaterThan(150))

  it.each(around)('%s', (line) => {
    const missed = listed.filter((c) => {
      if (line.includes("'%'") && c.includes("'")) return false // the quotes would end early: not the same command
      const command = line.replaceAll('%s\\n', '\u0000').replaceAll('%', () => c).replaceAll('\u0000', '%s\\n')
      return judge(command).riskLevel !== 'critical'
    })
    expect(missed).toEqual([])
  })
})

describe('lines made to be slow', () => {
  const w = 'terraform destroy'
  const lines: Record<string, string> = {
    'many commands': Array.from({ length: 399 }, (_, k) => `echo "${w} ${k}"`).join('; '),
    'far too many commands': Array.from({ length: 3000 }, (_, k) => `echo "${w} ${k}"`).join('; '),
    'one long word': `echo "${w}" ${'a'.repeat(100_000)}`,
    'many words': `echo ${`"${w}" `.repeat(3000)}`,
    'long sed script': `sed -n '/${w}/p;${'s/a/b/;'.repeat(3000)}p' a.txt`,
    'broken sed script': `sed 's/${'a\\/'.repeat(10_000)}${w}' a.txt`,
    'sed script of backslashes': `sed '/${w}/${'\\\\'.repeat(10_000)}' a.txt`,
    'long program': `node -e 'console.log("${w}");${'x["a"](1);'.repeat(2000)}'`,
    'many writes': `node -e '${`require("fs").writeFileSync("a.md","${w}");`.repeat(1000)}'`,
    'many braces': `echo '${'{'.repeat(20_000)}' ${w}`,
    'many heredocs': Array.from({ length: 40 }, (_, k) => `cat <<'E' | tee a${k}.md\n${w}\nE`).join('\n'),
  }
  it.each(Object.entries(lines))('%s', (_name, command) => {
    expect(fastestMs(2500, (mark) => judge(mark + command))).toBeLessThan(2500)
  })
})
