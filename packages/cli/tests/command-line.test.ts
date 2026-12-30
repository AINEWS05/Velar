import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { COMMANDS, USAGE, answerInstead, formOf } from '../src/command-line'
import { notInAnAgent } from './fixtures/not-in-an-agent'

/**
 * `--help`, `-h` and an option that is not known never change anything
 * (2026-12-28). Up to 0.6.0 `velar uninstall --help` removed Velar and
 * `velar init --help` installed it. The built CLI runs in a temporary HOME and
 * project; every file of both is compared before and after.
 */
const ENTRY = path.resolve(__dirname, '..', 'dist', 'index.js')

/** Every command, with the words and targets that lead to code of its own. */
const LINES = [
  'init', 'init --target claude-code', 'init --target codex', 'init --target copilot', 'init --target grok', 'init --target cursor', 'init --target cursor --scope user', 'init --lang en',
  'uninstall', 'uninstall --target copilot', 'uninstall --target grok', 'uninstall --target cursor', 'uninstall --target cursor --scope user',
  'codex-init', 'codex-init --emit-policy', 'login', 'login --manual', 'login --token vlr_made_up --org-id org_made_up',
  'statusline', 'statusline install', 'statusline install --force', 'debug cursor on', 'debug cursor show', 'debug cursor off',
  'doctor', 'test', 'test --target copilot', 'replay', 'coverage', 'report', 'demo', 'explain', 'verify --target claude-code', 'verify --target cursor --live',
  'policy check', 'policy trust', 'version',
]

let root: string
let fresh: string
let installed: string

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-command-line-'))
  fresh = path.join(root, 'fresh')
  installed = path.join(root, 'installed')
  for (const dir of [fresh, installed]) fs.mkdirSync(dir)
  expect(velar(['init'], installed).code).toBe(0)
  expect(velar(['init', '--target', 'cursor'], installed).out).toContain('.cursor')
}, 120_000)
afterAll(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }))

function velar(args: string[], cwd: string, input = '') {
  const env = { ...notInAnAgent(), HOME: root, USERPROFILE: root, VELAR_LANG: 'en' }
  const r = spawnSync(process.execPath, [ENTRY, ...args], { cwd, input, encoding: 'utf8', env, timeout: 40_000 })
  return { code: r.status, stdout: r.stdout, out: r.stdout + r.stderr }
}

/** Every file below the temporary HOME: name, time of the last change, contents. */
function files(): Record<string, string> {
  const all: Record<string, string> = {}
  for (const name of fs.readdirSync(root, { recursive: true }) as string[]) {
    const file = path.join(root, name)
    const stat = fs.statSync(file)
    all[name] = stat.isFile() ? `${stat.mtimeMs} ${stat.size > 200_000 ? stat.size : fs.readFileSync(file, 'utf8')}` : 'folder'
  }
  return all
}

describe('--help and -h', { timeout: 120_000 }, () => {
  it('show the help of the command and change nothing', () => {
    const before = files()
    expect(Object.keys(before).some((f) => f.endsWith('settings.local.json'))).toBe(true)
    for (const line of LINES) {
      const args = line.split(' ')
      // Before the other options and after them, in a project with Velar and in one without.
      for (const [argv, cwd] of [[[...args, '--help'], installed], [[args[0], '-h', ...args.slice(1)], fresh]] as const) {
        const r = velar(argv, cwd)
        expect(r, argv.join(' ')).toMatchObject({ code: 0 })
        expect(r.stdout, argv.join(' ')).toMatch(new RegExp(`^Usage:\\n  velar ${args[0]}\\b`))
      }
    }
    expect(files()).toEqual(before)
  })

  it('without a command: the whole list', () => {
    for (const w of ['--help', '-h']) expect(velar([w], fresh)).toMatchObject({ code: 0, stdout: `${USAGE}\n` })
    expect(velar([], fresh)).toMatchObject({ code: 1, stdout: '' })
  })

  it('a hook that checks an operation shows it too, and still answers no', () => {
    const r = velar(['hook', 'pre-tool-use', '--help'], installed)
    expect(r.code).toBe(2)
    expect(r.out).toContain('velar hook pre-tool-use')
    const codex = velar(['hook', 'codex-pre-tool-use', '-h'], installed)
    expect(codex.stdout).toMatch(/"permissionDecision":\s*"deny"/)
    expect(velar(['hook', 'post-tool-use', '--help'], installed).code).toBe(0)
  })

  it('belong to the other program where one is named', () => {
    expect(answerInstead(['explain', 'ls', '--help'])).toBeNull()
    expect(answerInstead(['explain', '--json', 'git', 'push', '-h'])).toBeNull()
    expect(answerInstead(['explain', '--json', '--help'])?.code).toBe(0)
    expect(answerInstead(['run', 'claude', '--help'])?.code).toBe(0)
    expect(answerInstead(['run', 'claude', '--model', 'haiku', '-p', 'x'])).toBeNull()
    expect(answerInstead(['run', 'claude', '--', '--help'])).toBeNull()
  })
})

describe('what a command does not know', { timeout: 120_000 }, () => {
  it('ends it, and nothing is changed', () => {
    const before = files()
    for (const line of LINES.filter((l) => l !== 'explain')) {
      const args = line.split(' ')
      for (const [more, cwd] of [['--no-such-option', installed], ['--dry-run=1', fresh], ['-x', installed]] as const) {
        const r = velar([...args, more], cwd)
        expect(r.code, `${line} ${more}`).toBe(1)
        expect(r.out, `${line} ${more}`).toContain(`has no option ${more.split('=')[0]}. Nothing was changed.`)
      }
    }
    for (const argv of [
      ['uninstall', '--target'], ['uninstall', '--target', '--scope', 'user'], ['uninstall', '--target', 'codex'], ['uninstall', '--target', 'claude-code'], ['uninstall', '--target='],
      // `--scope` belongs to `--target cursor`. Without it, this took everything out of the project.
      ['uninstall', '--scope', 'user'], ['uninstall', 'help'], ['uninstall', '-help'], ['uninstall', '--', '--help'], ['uninstall', '/some/other/project'],
      ['init', 'help'], ['init', '--lang'], ['init', '--target', 'codex', '--scope', 'user'], ['codex-init', '--profile', 'safe'], ['debug', 'cursor', 'off', 'now'],
      ['statusline', 'instal'], ['explain', '--jsn', 'ls'], ['report', '--day', '3'],
    ]) expect(velar(argv, installed).code, argv.join(' ')).toBe(1)
    expect(files()).toEqual(before)
  })

  it('a token is not shown again', () => {
    for (const argv of [['login', '--tokn=vlr_made_up'], ['login', 'vlr_made_up'], ['login', '-tvlr_made_up']]) {
      const r = answerInstead(argv)
      expect(r?.code, argv.join(' ')).toBe(1)
      expect(r?.text).not.toContain('made_up')
    }
  })

  it('an option of a hook is passed over: ending there would let the operation through', () => {
    const call = (command: string) => JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's', cwd: installed, tool_use_id: 'x', tool_name: 'Bash', tool_input: { command } })
    expect(velar(['hook', 'pre-tool-use', '--no-such-option'], installed, call('git push --force origin main')).code).toBe(2)
    expect(velar(['hook', 'pre-tool-use', '--no-such-option'], installed, call('git status')).code).toBe(0)
  })
})

describe('what a command knows', () => {
  it.each([
    ...LINES.filter((l) => l !== 'explain'),
    'init --token t --org-id o --api-url http://localhost:3000', 'init --manual', 'init --target=grok --lang=ja',
    'login --device-name=laptop', 'login --token t --org-id o --api-url http://localhost:3000', 'codex-init --lang ja', 'codex-init --emit-policy --profile safe --out x.rules',
    'debug cursor on --minutes 5', 'replay --days 7 --summary', 'coverage --days=7 --json', 'report --from 2026-12-01 --to 2026-12-31 --lang en --out x', 'report --check 1-a',
    'verify --target cursor --scope user', 'explain git push --force', 'explain --json ls', 'explain gh pr list --json title',
  ])('%s', (line) => {
    expect(answerInstead(line.split(' '))).toBeNull()
  })

  it('an empty value is left to the command: a variable that is not set in CI', () => {
    expect(answerInstead(['init', '--token', '', '--org-id', ''])).toBeNull()
  })

  it('every option stands in the help of its command, and every command in the list', () => {
    for (const line of [...LINES, 'debug cursor on']) {
      const argv = line.split(' ')
      const form = formOf(argv)
      const help = answerInstead([argv[0], '--help'])?.text ?? ''
      for (const option of [...(form?.valued ?? []), ...(form?.plain ?? [])]) expect(help, `${line}: ${option}`).toContain(option)
    }
    // The entry knows no command that is not in the list.
    const entry = fs.readFileSync(path.resolve(__dirname, '..', 'src', 'index.ts'), 'utf8')
    for (const [, name] of entry.matchAll(/cmd === '([\w-]+)'/g)) expect(COMMANDS).toContain(name)
  })
})
