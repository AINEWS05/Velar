import { describe, expect, it } from 'vitest'
import { evaluate, type NormalizedOperation } from '../src/index'
import { fixedStarts } from '../src/fixed-starts'

/**
 * A small program that starts another one (2026-12-29): only recorded when
 * every word it starts is fixed text and the same command, typed, would run.
 * The lists of what runs and what is stopped are in `cases/*.txt`; here is
 * which rule answers. Every command is only judged, never run.
 */
const op = (command: string, shellDialect: NormalizedOperation['shellDialect'] = 'bash'): NormalizedOperation => ({ operationType: 'bash', command, cwd: '/home/u/proj', shellDialect })
const python = (program: string) => `python3 -c "${program}"`

describe('a program that starts a fixed command', () => {
  it.each([
    python("import subprocess; subprocess.run(['pnpm', 'test'])"),
    python("import subprocess; subprocess.run('pnpm test | tail -3', shell=True)"),
    `node -e 'require("child_process").execSync("pnpm test")'`,
    // Without `-c` too, it is written down that a program ran.
    `python3 - <<'EOF'\nimport subprocess\nsubprocess.run(['pnpm', 'test'])\nEOF`,
  ])('is recorded: %s', (c) => expect(evaluate(op(c))).toMatchObject({ ruleId: 'inline-interpreter-exec', riskLevel: 'warn' }))

  it.each([
    ["['terraform', 'destroy']", 'terraform destroy'],
    ["'terraform destroy', shell=True", 'terraform destroy'],
    ["['sh', '-c', 'terraform destroy']", "sh -c 'terraform destroy'"],
    ["['rm', '-rf', '/']", 'rm -rf /'],
    ["['git', 'push', '--force', 'origin', 'main']", 'git push --force origin main'],
    ["['cat', '.env']", 'cat .env'],
    ["['npm', 'publish']", 'npm publish'],
    ["['dropdb', 'shop']", 'dropdb shop'],
  ])('subprocess.run(%s) gets the answer of the typed command', (args, typed) => {
    const answer = evaluate(op(typed))
    expect(answer.riskLevel).toBe('critical')
    expect(evaluate(op(python(`import subprocess; subprocess.run(${args})`)))).toMatchObject({ ruleId: answer.ruleId, riskLevel: 'critical' })
  })

  it.each([
    ['a variable', "import subprocess; c = 'ls'; subprocess.run([c])"],
    ['two texts put together', "import subprocess; subprocess.run(['l' + 's'])"],
    ['two texts side by side', "import subprocess; subprocess.run(['l' 's'])"],
    ['a value that is read', "import subprocess; subprocess.run(open('c.txt').read(), shell=True)"],
    ['another environment', "import subprocess; subprocess.run(['ls'], env={'PATH': '.'})"],
    ['another name', 'import subprocess as s; s.run([\'ls\'])'],
    ['a shell that waits for its commands', "import subprocess; subprocess.run(['sh'])"],
    ['a file that is written before', "import subprocess; open('x.sh', 'w').write('ls'); subprocess.run(['sh', 'x.sh'])"],
  ])('stays stopped: %s', (_, program) => expect(evaluate(op(python(program)))).toMatchObject({ ruleId: 'inline-interpreter-risky', riskLevel: 'critical' }))

  it.each([`X=ls; python3 -c "import subprocess; subprocess.run(['$X'])"`, `for c in a b; do python3 -c "import subprocess; subprocess.run(['$c'])"; done`])(
    'stays stopped when the shell puts a word into the program: %s',
    (c) => expect(evaluate(op(c)).riskLevel).toBe('critical'),
  )

  it.each(["import os; os.system('rd /s /q C:\\\\Users')", "import subprocess; subprocess.run('del /s /q *', shell=True)", "import os; os.system('type .env')"])('the shell of Windows, from every shell: %s', (program) => {
    for (const d of ['bash', 'powershell', 'auto'] as const) expect(evaluate(op(python(program), d)).riskLevel).toBe('critical')
  })

  it.each([
    [python("import subprocess, os; os.environ['GIT_EXTERNAL_DIFF'] = './x.sh'; subprocess.run(['git', 'diff'])"), 'critical'],
    [`node -e 'process.env.GIT_EXTERNAL_DIFF = "./x.sh"; require("child_process").execSync("git diff")'`, 'critical'],
    [python("import subprocess, os; print(os.environ.get('HOME')); subprocess.run(['git', 'diff'])"), 'warn'],
    [`node -e 'console.log(process.env.HOME); require("child_process").execSync("git diff")'`, 'warn'],
  ])('a variable that is set for `git diff`: %s → %s', (c, level) => expect(evaluate(op(c)).riskLevel).toBe(level))
})

describe('fixedStarts', () => {
  const lines = (interpreter: 'python' | 'node' | 'perl', code: string) => fixedStarts({ interpreter, code })?.map((s) => (s.cwd === undefined ? s.asTyped : [s.asTyped, s.cwd])) ?? null

  it('reads the commands in the order of the program', () => {
    expect(lines('python', "import subprocess, os\nsubprocess.run(['a', 'b c'])\nos.system('d | e')\nsubprocess.call(('f', '*'), cwd='g')")).toEqual(["a 'b c'", 'd | e', ['f *', 'g']])
    expect(lines('node', `const { execSync, spawn } = require('child_process'); execSync('a b'); spawn('c', ['d'], { cwd: 'e' })`)).toEqual(['a b', ['c d', 'e']])
  })

  it('reads letters that are written as numbers, and leaves those that are written as names', () => {
    expect(lines('python', "import subprocess; subprocess.run(['\\x72m', 'x'])")).toEqual(['rm x'])
    expect(lines('python', "import subprocess; subprocess.run(['\\N{LATIN SMALL LETTER R}m', 'x'])")).toBeNull()
  })

  it('knows nothing of a program that starts nothing, or in another language', () => {
    expect(lines('python', 'print(1)')).toBeNull()
    expect(lines('perl', "system('ls')")).toBeNull()
  })
})
