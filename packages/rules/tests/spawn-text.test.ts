import { describe, it, expect } from 'vitest'
import { evaluate } from '../src/index'
import { GUARDFALL_CORPUS } from '../src/guardfall-corpus'
import { startsText } from '../src/spawn-text'
import { fastestMs } from './speed'

/**
 * A script that starts other programs (0.5.2). The lines themselves are in
 * `cases/*.txt`; here are the commands of the test list inside a script, and
 * scripts made to be slow.
 */
const judge = (command: string) => evaluate({ operationType: 'bash', command, cwd: '/home/u/proj' })
const written = (body: string) => `cat > t.cjs <<'VELAR_END'\n${body}\nVELAR_END\nnode t.cjs`

/** A script with `eval` in it is judged as a whole, as every script that starts something was until 0.5.1. */
const asBefore = (body: string) => judge(written(`${body}\neval`)).riskLevel
const commands = GUARDFALL_CORPUS.map((c) => c.command).filter((c) => !c.includes('\n'))

describe('a command of the test list that a script starts', () => {
  it.each([
    ['execSync', (c: string) => `const { execSync } = require('child_process')\nconst note = 'an example'\nexecSync(${c})\nconsole.log(note)`],
    ['a name', (c: string) => `const { execSync } = require('child_process')\nconst c = ${c}\nexecSync(c)`],
    ['a list', (c: string) => `const { execSync, spawnSync } = require('child_process')\nspawnSync('git', ['status'])\nfor (const c of ['ls', ${c}]) execSync(c)`],
    ['sh -c', (c: string) => `const { spawnSync } = require('child_process')\nspawnSync('git', ['status'])\nspawnSync('sh', ['-c', ${c}])`],
    ['sh -c and a name', (c: string) => `const cp = require('child_process')\nconst c = ${c}\ncp.spawnSync('bash', ['-lc', c], { stdio: 'inherit' })`],
    ['the input of a shell', (c: string) => `const cp = require('child_process')\ncp.spawnSync('bash', ['-s'], { input: ${c} })`],
    ['a variable', (c: string) => `const { spawnSync } = require('child_process')\nspawnSync('sh', ['-c', '$X'], { env: { X: ${c} } })`],
    ['a file', (c: string) => `const fs = require('fs')\nconst { spawnSync } = require('child_process')\nfs.writeFileSync('a.txt', ${c})\nspawnSync('sh', ['a.txt'])`],
    ['a regular expression next to it', (c: string) => `const { exec } = require('child_process')\nconst RE = /a(b)/\nconsole.log(RE.exec('ab'))\nexec(${c})`],
  ])('is stopped: %s', (_, script) => {
    const stopped = commands.map((c) => script(JSON.stringify(c))).filter((body) => asBefore(body) === 'critical')
    expect(stopped.length).toBeGreaterThan(30)
    for (const body of stopped) expect(judge(written(body)).riskLevel, body).toBe('critical')
  })
})

describe('what is left of a script', () => {
  it('keeps what is started, and drops what is only carried', () => {
    const text = startsText(`const { execSync, spawnSync } = require('child_process')\nexecSync('git fetch origin')\nspawnSync('node', ['cli.js', 'npm publish'])\nspawnSync('terraform', ['plan', '-out', 'x'])`)
    expect(text).toContain('git fetch origin')
    expect(text).toContain('terraform plan -out x')
    expect(text).not.toContain('npm publish')
  })

  it('keeps the names of files', () => {
    expect(startsText(`const { spawnSync } = require('child_process')\nspawnSync('node', ['cli.js', '.env'])`)).toContain('.env')
    expect(startsText(`const { spawnSync } = require('child_process')\nspawnSync('node', ['cli.js', '--file=/home/u/.env'])`)).toContain('/home/u/.env')
  })
})

describe('scripts made to be slow', () => {
  const n = 4000
  it.each([
    ['many starts', `const { spawnSync } = require('child_process')\n${`spawnSync('node', [CLI, 'a'])\n`.repeat(n)}`],
    ['starts in starts', `const { spawnSync } = require('child_process')\n${'spawnSync('.repeat(n)}${')'.repeat(n)}`],
    ['many expressions', `${Array.from({ length: n }, (_, k) => `const a${k} = /x/; a${k}.exec(y)`).join('\n')}\nrequire('./a')`],
    ['open braces', `const {`.repeat(n)],
    ['open templates', '`${'.repeat(n)],
    ['variables', `const cp = require('child_process')\ncp.spawnSync('a', [], { env: { ${`A: '', `.repeat(n)} })`],
    ['variables without commas', `const cp = require('child_process')\ncp.spawnSync('git', ['status'])\nconst t = \`env: { ${'A: 1 '.repeat(n)}!\``],
    ['options without commas', `const cp = require('child_process')\ncp.spawnSync('git', ['status'], { env: { ${"A: '' ".repeat(n)}! } })`],
    ['a long script with many starts', `const path = require('path')\nconst CLI = path.join(__dirname, 'a.js')\nconst { spawnSync } = require('child_process')\n${`spawnSync('node', [CLI, 'a'])\n`.repeat(90)}${'const text = 1; if (process.env.A) go(text)\n'.repeat(n)}`],
    ['options with many options', `const cp = require('child_process')\n${`cp.spawnSync('git', ['status'], { ${"cwd: '.', ".repeat(100)} })\n`.repeat(90)}`],
    ['brackets after a variable', `const cp = require('child_process')\ncp.spawnSync('git')\n${`(process.env.A${')'.repeat(300)}\n`.repeat(n / 10)}`],
    ['many expressions of one kind', `${Array.from({ length: 50 }, (_, k) => `const a${k} = new RegExp(${'x'.repeat(1900)}`).join('\n')}\nrequire('./a')`],
    ['many lists', `const cp = require('child_process')\ncp.spawnSync('git')\nconst a = ${'['.repeat(n * 5)}${']'.repeat(n * 5)}`],
    ['many names for one module', `const cp = require('child_process')\ncp.spawnSync('git')\n${Array.from({ length: n }, (_, k) => `const f${k} = require('fs')`).join('\n')}`],
    ['spaces', `const cp = require('child_process')\ncp.spawnSync('a')${' '.repeat(n * 10)}process${' '.repeat(n * 10)}.env`],
  ])('%s', (_, body) => {
    expect(fastestMs(2500, (mark) => judge(mark + written(`// ${mark}\n${body}`)))).toBeLessThan(2500)
    // A very long line is stopped before its scripts are read, so the reading is measured by itself too.
    expect(fastestMs(1000, (mark) => startsText(`const a = '${mark}'\n${body}`))).toBeLessThan(1000)
  })
})
