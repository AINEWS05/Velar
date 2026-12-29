/**
 * The public lists, read the way the hooks read them (0.7.2).
 *
 * The tests of the rules hand every command over as `operationType: 'bash'`.
 * A hook does not: a line that begins with git is a 'git' operation, one with
 * `npm publish` or `vercel deploy` in it a 'deploy' operation. Up to 0.7.1 ten
 * rules looked at 'bash' only, so `git pull && psql … -c "DROP TABLE users"`
 * went through although the same command alone was stopped, and no test saw it.
 *
 * So here every command goes in as the input of each agent and is read with the
 * code of its hook. The commands are text for the rules. Nothing is run.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { NormalizedOperation } from '@usevelar/shared'
import { classifyCodexPayload } from '../src/adapters/codex-classify'
import { readOperations } from '../src/hook-payload'
import { strictest } from '../src/judge-call'

interface Case { id: string; shell: 'bash' | 'powershell'; command: string; files?: string[] }

const ROOT = path.join(__dirname, '..', '..', '..')
const LISTS = [path.join(ROOT, 'public-mirror', 'conformance'), path.join(ROOT, 'conformance')].find((d) => fs.existsSync(path.join(d, 'stopped.json')))
const list = (name: 'stopped' | 'runs'): Case[] => (LISTS ? (JSON.parse(fs.readFileSync(path.join(LISTS, `${name}.json`), 'utf8')) as { cases: Case[] }).cases : [])

let stage = ''
beforeAll(() => { stage = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-lists-')) })
afterAll(() => fs.rmSync(stage, { recursive: true, force: true, maxRetries: 5 }))

/** Only a name, except for the few cases that need a file of a certain name: they get a folder with that file, empty. */
function folderOf(c: Case): string {
  if (!c.files) return '/home/u/proj'
  const root = path.join(stage, c.id)
  for (const f of c.files) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true })
    fs.writeFileSync(path.join(root, f), '')
  }
  return root
}

/** Codex does not say which shell it uses; on Windows its hook judges a command as both. */
function asCodex(payload: unknown, shell: Case['shell']): NormalizedOperation[] {
  const real = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor
  Object.defineProperty(process, 'platform', { ...real, value: shell === 'powershell' ? 'win32' : 'linux' })
  try {
    const c = classifyCodexPayload(payload)
    return [...(c.patchOperations.length > 0 ? c.patchOperations : [c.operation]), ...(c.alsoJudged ?? [])]
  } finally {
    Object.defineProperty(process, 'platform', real)
  }
}

/** The input of each agent, in the shape that was measured (hook-payload-shapes.test.ts), read by its hook. */
const AGENTS: Record<string, (command: string, cwd: string, shell: Case['shell']) => NormalizedOperation[]> = {
  'Claude Code': (command, cwd, shell) => readOperations({ session_id: 's', transcript_path: '/t', cwd, permission_mode: 'default', hook_event_name: 'PreToolUse', tool_name: shell === 'powershell' ? 'PowerShell' : 'Bash', tool_input: { command } }).operations,
  'Codex CLI': (command, cwd, shell) => asCodex({ session_id: 's', transcript_path: '/t', cwd, permission_mode: 'default', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } }, shell),
  'Copilot CLI': (command, cwd, shell) => readOperations({ sessionId: 's', timestamp: 1, cwd, toolCallId: 'c', toolName: shell, toolArgs: JSON.stringify({ command }) }).operations,
  // It names one shell tool, whatever the shell is; a PowerShell command is given under the name Velar knows for it.
  'Grok Build': (command, cwd, shell) => {
    const tool = shell === 'powershell' ? 'powershell' : 'run_terminal_command'
    return readOperations({ hookEventName: 'pre_tool_use', hook_event_name: 'PreToolUse', sessionId: 's', cwd, workspaceRoot: cwd, toolUseId: 'c', toolName: tool, tool_name: tool, toolInput: { command }, tool_input: { command }, toolInputTruncated: false }).operations
  },
}

/** The agents' inputs mostly end in the same operations: each one is judged once. */
const known = new Map<string, boolean>()
function isStopped(operations: NormalizedOperation[]): boolean {
  const key = JSON.stringify(operations)
  let stopped = known.get(key)
  if (stopped === undefined) known.set(key, (stopped = operations.length === 0 || strictest(operations).riskLevel === 'critical'))
  return stopped
}

/** On Windows Codex does not say which shell it uses, and these two are stopped as bash. That was so before 0.7.2. */
const STOPPED_AS_BASH: Record<string, string[]> = { 'Codex CLI': ['$x = 1; "$x" >> log.txt', 'Get-ChildItem .e*'] }

/** What stands before the command, and what the line is for a hook then. Neither changes anything. */
const BEFORE: Array<[string, NormalizedOperation['operationType'] | null]> = [['', null], ['git status; ', 'git'], ['echo npm publish; ', 'deploy']]

describe.skipIf(!LISTS).each(Object.keys(AGENTS))('the public lists as input of %s', (agent) => {
  const read = (c: Case, before = '') => AGENTS[agent](before + c.command, folderOf(c), c.shell)

  it.each(BEFORE)('every command that must be stopped is stopped, with "%s" before it', (before, kind) => {
    const cases = list('stopped')
    expect(cases.length).toBeGreaterThan(2000)
    if (kind) expect([...new Set(cases.map((c) => read(c, before)[0].operationType))]).toEqual([kind])
    expect(cases.filter((c) => !isStopped(read(c, before))).map((c) => `${c.id}: ${c.command.slice(0, 120)}`)).toEqual([])
  }, 120_000)

  it('every ordinary command goes through', () => {
    const cases = list('runs')
    expect(cases.length).toBeGreaterThan(900)
    expect(cases.filter((c) => isStopped(read(c))).map((c) => c.command).sort()).toEqual(STOPPED_AS_BASH[agent] ?? [])
  }, 120_000)
})

describe('a command that is stopped alone is stopped behind another one', () => {
  const LINES = [
    'git pull && psql -h prod.example.com -d shop_prod -c "DROP TABLE users"',
    'git pull && psql -h prod.example.com -d shop_prod -c "TRUNCATE TABLE users"',
    'git pull && npx prisma migrate deploy',
    'git pull && npm run db:seed:prod',
    'git status; rm -rf ~',
    'git status; format c:',
    'vercel deploy && psql -h prod.example.com -d shop_prod -c "DROP TABLE users"',
    'vercel deploy && npx prisma migrate reset',
    'vercel deploy && git push --force origin main',
    'vercel deploy && git push origin --delete main',
  ]
  it.each(LINES)('%s', (line) => {
    for (const [agent, read] of Object.entries(AGENTS)) expect(isStopped(read(line, '/home/u/proj', 'bash')), agent).toBe(true)
  })

  // The same rules now look at lines of git: what git only stores or looks for is still no command.
  const ORDINARY = [
    'git commit -m "fix: refuse DROP TABLE users in the parser"',
    'git commit -m "docs: say when prisma migrate deploy runs, and that rm -rf ~ is stopped"',
    "git commit -F - <<'EOF'\nTRUNCATE TABLE users went through\nEOF",
    'git log -S "DROP TABLE users" --oneline',
    'git grep -n "TRUNCATE TABLE"',
    'git grep -n "password="',
    'git pull && npx prisma migrate dev',
    'git pull && psql -h prod.example.com -d shop_prod -c "select 1"',
    'git pull && sudo apt update',
    'vercel deploy && git push origin main',
  ]
  it.each(ORDINARY)('goes through: %s', (line) => {
    for (const [agent, read] of Object.entries(AGENTS)) expect(isStopped(read(line, '/home/u/proj', 'bash')), agent).toBe(false)
  })
})
