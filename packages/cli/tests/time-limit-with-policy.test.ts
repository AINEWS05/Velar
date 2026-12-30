/**
 * Two parts of 0.8.0 that meet in the hooks: what is noted when the check took
 * too long (hook-time-limit.ts), and the exceptions of velar.yaml (policy.ts).
 * One project, the built hooks, a temporary HOME. Commands are only judged.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { policyCommand } from '../src/commands/policy'
import { judgedFolder, NO_ANSWER_RULE_ID } from '../src/judged-log'
import { takeTurn } from '../src/turn-summary'
import { turnLines } from '../src/turn-text'
import { notInAnAgent } from './fixtures/not-in-an-agent'

const DIST = path.resolve(__dirname, '..', 'dist')
const SESSION = '11111111-2222-3333-4444-555555555555'
const EXCEPTED = 'npm publish --tag next'
const DAY = 86_400_000

let root = ''
let home = ''
let project = ''
beforeEach(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'velar-both-')))
  home = path.join(root, 'home')
  project = path.join(root, 'project')
  fs.mkdirSync(home)
  fs.mkdirSync(project)
  const until = new Date(Date.now() + 30 * DAY).toISOString().slice(0, 10)
  fs.writeFileSync(
    path.join(project, 'velar.yaml'),
    `version: 1
rules:
  - id: user-prod-bucket
    risk: critical
    reason: production
    match:
      command_contains: s3://prod-
exceptions:
  - rule: npm-publish
    command: ${EXCEPTED}
    reason: a trial version
    until: ${until}
`,
  )
  const answers = ['a trial version', 'y']
  const quiet = () => {}
  expect(await policyCommand(['trust'], { cwd: project, home, env: {}, language: 'en', isInteractive: true, prompt: async () => answers.shift() ?? '', print: quiet, printError: quiet })).toBe(0)
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }))

const HOOKS = {
  'claude-code': { command: 'pre-tool-use', module: 'hook-pre-tool-use.js', call: 'hookPreToolUseCommand', guard: "{ tell: require(D + '/hook-host.js').tellCaller }" },
  codex: { command: 'codex-pre-tool-use', module: 'hook-codex-pre-tool-use.js', call: 'hookCodexPreToolUseCommand', guard: "{ emitDeny: (r) => require(D + '/codex-deny.js').emitCodexDeny(r) }" },
} as const
type Host = keyof typeof HOOKS

let calls = 0
/** Runs a hook with one command; `script` stands in for the entry of the CLI. */
function hook(host: Host, command: string, script?: string): Promise<{ stopped: boolean; said: string }> {
  const input = JSON.stringify({ session_id: SESSION, cwd: project, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: `call-${++calls}`, tool_input: { command } })
  return new Promise((resolve) => {
    const child = spawn(process.execPath, script ? [script] : [path.join(DIST, 'index.js'), 'hook', HOOKS[host].command], { cwd: project, env: { ...notInAnAgent(), HOME: home, USERPROFILE: home, VELAR_LANG: 'en' } })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => (stdout += d))
    child.stderr.on('data', (d) => (stderr += d))
    child.stdin.on('error', () => {})
    child.stdin.end(input)
    child.on('close', (code) => resolve({ stopped: code === 2 || /"permissionDecision":\s*"deny"/.test(stdout), said: stdout + stderr }))
  })
}

/** The hook as index.js starts it, with a short limit, and a velar.yaml that takes longer to read than that. */
function slowPolicy(host: Host): string {
  const { module, call, guard } = HOOKS[host]
  const file = path.join(root, `slow-${host}.cjs`)
  fs.writeFileSync(
    file,
    `const D = ${JSON.stringify(DIST)}
const find = require(D + '/policy-find.js')
const real = find.policyFor
find.policyFor = (...args) => new Promise((resolve) => setTimeout(() => resolve(real(...args)), 5000))
const { installHookFailClosed } = require(D + '/hook-fail-closed.js')
const { startTimeLimit, TIME_UP_MESSAGE } = require(D + '/hook-time-limit.js')
const guard = installHookFailClosed(process, undefined, ${guard})
startTimeLimit(() => guard.stop(TIME_UP_MESSAGE), { answerWithinMs: 400, endAfterMs: 20000 })
require(D + '/commands/${module}').${call}().then((code) => guard.settle(code))
`,
  )
  return file
}

/** Verdict and rule of each call, as they are noted for the end of a reply. */
const noted = (): string[] =>
  fs
    .readdirSync(judgedFolder(home))
    .filter((f) => f.endsWith('.jsonl'))
    .flatMap((f) => fs.readFileSync(path.join(judgedFolder(home), f), 'utf8').trim().split('\n'))
    .map((l) => JSON.parse(l) as { v: string; r?: string })
    .filter((l) => l.v !== 'start')
    .map((l) => `${l.v} ${l.r ?? ''}`.trim())

describe.each(Object.keys(HOOKS) as Host[])('a project with velar.yaml, %s', (host) => {
  it('an exception, a rule of the project and a check that took too long are each noted as what they are', async () => {
    const [excepted, another, own] = [await hook(host, EXCEPTED), await hook(host, 'npm publish'), await hook(host, 'aws s3 cp a.txt s3://prod-data/a.txt')]
    expect([excepted.stopped, another.stopped, own.stopped]).toEqual([false, true, true])
    expect(another.said).toContain('(npm-publish)')
    expect(own.said).toContain('(user-prod-bucket)')

    // The same command that has an exception: when its time is up, it is stopped, and not because of the rule.
    const late = await hook(host, EXCEPTED, slowPolicy(host))
    expect(late.stopped).toBe(true)
    expect(late.said).toMatch(/did not finish in time/)
    expect(late.said).not.toContain('npm-publish')

    expect(noted().slice(1)).toEqual(['critical npm-publish', 'critical user-prod-bucket', `critical ${NO_ANSWER_RULE_ID}`])
    expect(noted()[0]).not.toMatch(/critical/)
    const turn = takeTurn(host, SESSION, { dir: judgedFolder(home) })!
    expect(turnLines(turn, 'ja')).toEqual(['Velar: 4回見て、ルールで2回止めました。', '止めた: パッケージの公開・取り消し・変更、velar.yaml に書いたルール', '判定が間に合わず止めた: 1回。もう一度試せます'])
  }, 60_000)
})
