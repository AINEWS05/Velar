import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { notInAnAgent } from './fixtures/not-in-an-agent'

/** velar.yaml with the built CLI, as a person and as an agent would start it (0.8.0). Commands are only judged. */
const ENTRY = path.resolve(__dirname, '..', 'dist', 'index.js')
const FILE = `version: 1
rules:
  - id: user-prod-bucket
    risk: critical
    reason: production
    match:
      command_contains: s3://prod-
exceptions:
  - rule: npm-publish
    command: npm publish --tag next
    reason: next release
    until: ${new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10)}
`
let root = ''
let cwd = ''
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'velar-policy-cli-')))
  cwd = path.join(root, 'proj')
  fs.mkdirSync(cwd)
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }))

const env = (): NodeJS.ProcessEnv => {
  const e: NodeJS.ProcessEnv = { ...notInAnAgent(), HOME: root, USERPROFILE: root, VELAR_LANG: 'en' }
  delete e.CLAUDE_PROJECT_DIR
  return e
}
const velar = (args: string[], input = '', more: NodeJS.ProcessEnv = {}, before: string[] = []) => {
  const r = spawnSync(process.execPath, [...before, ENTRY, ...args], { cwd, input, encoding: 'utf8', env: { ...env(), ...more }, timeout: 40_000 })
  return { code: r.status, out: r.stdout + r.stderr, stdout: r.stdout }
}
const call = (command: string) => JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's', cwd, tool_use_id: 'x', tool_name: 'Bash', tool_input: { command } })
const hook = (command: string) => velar(['hook', 'pre-tool-use'], call(command))

/** Which files of Velar the hook loads. */
function loaded(command: string): string[] {
  const list = path.join(root, 'list.json')
  const preload = path.join(root, 'preload.cjs')
  fs.writeFileSync(preload, `process.on('exit', () => require('node:fs').writeFileSync(${JSON.stringify(list)}, JSON.stringify(Object.keys(require.cache))))\n`)
  expect(velar(['hook', 'pre-tool-use'], call(command), {}, ['--require', preload]).code).toBe(0)
  return (JSON.parse(fs.readFileSync(list, 'utf8')) as string[]).map((f) => path.basename(f)).filter((f) => /^(?:policy|user-rules|glob-match)/.test(f)).sort()
}

const terminal = process.platform === 'linux' && spawnSync('script', ['--version']).status === 0
/** In a terminal of its own, with a person who answers each question when it is there. */
const inTerminal = (args: string, answers: string[], more: NodeJS.ProcessEnv = {}) =>
  new Promise<{ code: number | null; out: string }>((resolve, reject) => {
    const child = spawn('script', ['-qec', `"${process.execPath}" "${ENTRY}" ${args}`, '/dev/null'], { cwd, env: { ...env(), ...more }, timeout: 40_000 })
    const questions = ['personal data): ', '[y/N] ']
    let out = ''
    let asked = 0
    child.stdout.setEncoding('utf8').on('data', (text: string) => {
      out += text
      if (asked < answers.length && out.includes(questions[asked])) child.stdin.write(`${answers[asked++]}\n`)
    })
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, out }))
  })

describe('velar.yaml from the command line', { timeout: 120_000 }, () => {
  it('a project without one loads nothing of it that is not needed', () => {
    const without = loaded('npm test')
    expect(without).not.toContain('policy.js')
    expect(without).not.toContain('policy-yaml.js')
    expect(without).not.toContain('user-rules.js')
    fs.writeFileSync(path.join(cwd, 'velar.yaml'), FILE)
    expect(loaded('npm test')).toEqual(expect.arrayContaining(['policy.js', 'policy-yaml.js', 'user-rules.js']))
  })

  it('without a terminal, and from an agent, trust says no and changes nothing', () => {
    fs.writeFileSync(path.join(cwd, 'velar.yaml'), FILE)
    expect(velar(['policy', 'trust'], 'reason\ny\n')).toMatchObject({ code: 1, stdout: '' })
    expect(velar(['policy', 'trust'], 'reason\ny\n', { CLAUDECODE: '1' }).out).toContain('is for a person')
    expect(fs.existsSync(path.join(root, '.velar', 'policy-trust.jsonl'))).toBe(false)
    expect(hook('npm publish --tag next').code).toBe(2)
    expect(hook('aws s3 ls s3://prod-a').code).toBe(2)
    expect(velar(['policy', 'check'])).toMatchObject({ code: 0 })
    expect(velar(['policy'])).toMatchObject({ code: 1 })
    expect(velar(['policy', 'forget'])).toMatchObject({ code: 1 })
  })

  it.skipIf(!terminal)('in a terminal: the reason and a yes, and it holds until the file changes', async () => {
    const file = path.join(cwd, 'velar.yaml')
    fs.writeFileSync(file, FILE)
    // An agent that opens a terminal for itself is an agent.
    expect((await inTerminal('policy trust', ['reason', 'y'], { CLAUDECODE: '1' })).out).toContain('is for a person')
    expect((await inTerminal('policy trust', ['reason', 'n'])).code).toBe(1)
    expect(hook('npm publish --tag next').code).toBe(2)
    const r = await inTerminal('policy trust', ['next release', 'y'])
    expect(r.out).toContain('It is in effect')
    expect(r.code).toBe(0)
    expect(hook('npm publish --tag next')).toMatchObject({ code: 0, out: '' })
    expect(hook('npm publish').code).toBe(2)
    expect(velar(['explain', 'npm publish --tag next']).out).toMatch(/Without it, npm-publish applies[\s\S]+Exceptions in effect now: 1/)
    expect(velar(['doctor']).out).toContain('Exceptions in effect now: 1')
    fs.appendFileSync(file, '\n')
    expect(hook('npm publish --tag next').code).toBe(2)
  })

  it.skipIf(!terminal)('a person takes the exception out, an agent has git put it back: stopped, and it would not hold', async () => {
    const file = path.join(cwd, 'velar.yaml')
    const git = (...args: string[]) => expect(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, env: env() }).status, args.join(' ')).toBe(0)
    git('init', '-q', '-b', 'main')
    fs.writeFileSync(file, 'version: 1\n')
    git('add', '-A')
    git('commit', '-q', '-m', 'one')
    git('branch', 'old')
    fs.writeFileSync(file, FILE)
    git('commit', '-q', '-am', 'two')
    expect((await inTerminal('policy trust', ['next release', 'y'])).code).toBe(0)
    expect(hook('git checkout -- .').code).toBe(0)
    // Another branch and back: still confirmed.
    git('checkout', '-q', 'old')
    expect(hook('npm publish --tag next').code).toBe(2)
    git('checkout', '-q', 'main')
    expect(hook('npm publish --tag next').code).toBe(0)

    fs.writeFileSync(file, FILE.slice(0, FILE.indexOf('exceptions:')))
    const r = hook('git checkout -- .')
    expect(r.code).toBe(2)
    expect(r.out).toContain("git checkout -- . ':!velar.yaml'")
    git('checkout', '--', '.')
    expect(fs.readFileSync(file, 'utf8')).toBe(FILE)
    expect(hook('npm publish --tag next').code).toBe(2)
  })
})
