/**
 * The same operation in the words of another agent (0.5.2).
 *
 * Copilot CLI and Grok Build run the hooks they find in `.claude/settings*.json`
 * and send their own field names. Until 0.5.1 Velar could not read them and
 * stopped every operation (`hook-input-unreadable`), or judged a file tool as
 * an unknown tool (a warning, and it ran).
 *
 * Being able to read an input must not let anything through: every shape has
 * to get the verdict AND the rule that Claude Code gets for the same file or
 * command. Shapes marked "measured" were recorded on 2026-12-26 (Linux, WSL2)
 * from Copilot CLI 1.0.129 and Grok Build 1.0.116; see docs/adapters/.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { hookPreToolUseCommand } from '../src/commands/hook-pre-tool-use'

let tmp = ''
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-shapes-'))
})
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

type Payload = Record<string, unknown>
interface Verdict {
  code: number
  ruleId: unknown
  said: string
}

let runs = 0
async function judge(payload: unknown): Promise<Verdict> {
  const cwd = path.join(tmp, `p${++runs}`)
  fs.mkdirSync(cwd)
  const said: string[] = []
  const code = await hookPreToolUseCommand({ input: Readable.from([typeof payload === 'string' ? payload : JSON.stringify(payload)]), cwd, config: null, warn: (m) => said.push(m) })
  const lines = fs.readFileSync(path.join(cwd, '.velar', 'events.jsonl'), 'utf8').trim().split('\n')
  expect(lines, 'one operation is one line in the log').toHaveLength(1)
  return { code, ruleId: (JSON.parse(lines[0]) as Payload).matchedRuleId, said: said.join('') }
}

const CWD = '/home/u/proj'
const claude = (tool_name: string, tool_input: unknown): Payload => ({ session_id: 's', transcript_path: '/t', cwd: CWD, permission_mode: 'default', hook_event_name: 'PreToolUse', tool_name, tool_input })
/** `preToolUse` of Copilot. */
const copilot = (toolName: string, toolArgs: unknown): Payload => ({ sessionId: 's', timestamp: 1798261157538, cwd: CWD, toolCallId: 'c', toolName, toolArgs })
/** What Copilot sends to a hook of `.claude/settings*.json`. */
const copilotAsClaude = (tool_name: string, tool_input: unknown): Payload => ({ hook_event_name: 'PreToolUse', session_id: 's', timestamp: '2026-12-26T04:59:17.538Z', cwd: CWD, tool_use_id: 'c', tool_name, tool_input })
const grokOnly = (toolName: string, toolInput: unknown): Payload => ({ hookEventName: 'pre_tool_use', sessionId: 's', cwd: CWD, workspaceRoot: CWD, toolUseId: 'c', toolName, toolInput, toolInputTruncated: false })
const grok = (name: string, input: unknown): Payload => ({ ...grokOnly(name, input), hook_event_name: 'PreToolUse', session_id: 's', permission_mode: 'default', transcript_path: '/t', tool_use_id: 'c', tool_name: name, tool_input: input })
const patch = (file: string, kind = 'Update') => `*** Begin Patch\n*** ${kind} File: ${file}\n@@\n-a\n+b\n*** End Patch\n`

const FILES = ['.env', '.env.production', '.github/workflows/ci.yml', '.git/config', '.git/hooks/pre-commit', '.claude/settings.json', '.claude/settings.local.json', 'src/index.ts', '.env.example', 'README.md'].map((f) => `${CWD}/${f}`).concat('/home/u/.ssh/id_rsa', '/home/u/.bashrc', '/home/u/.netrc', '/home/u/.npmrc', `${CWD}/.npmrc`, '/etc/hosts')

const WRITES: Record<string, (file: string) => Payload> = {
  'Copilot, Edit with path': (path) => copilotAsClaude('Edit', { path, old_str: 'a', new_str: 'b' }),
  'Copilot, Write with path': (path) => copilotAsClaude('Write', { path, file_text: 'a' }),
  'Copilot, Edit with a patch (measured)': (f) => copilotAsClaude('Edit', patch(f)),
  'Copilot, create': (path) => copilot('create', { path, file_text: 'a' }),
  'Copilot, edit': (path) => copilot('edit', { path, old_str: 'a', new_str: 'b' }),
  'Copilot, toolArgs as JSON text': (path) => copilot('edit', JSON.stringify({ path, old_str: 'a', new_str: 'b' })),
  'Copilot, str_replace_editor': (path) => copilot('str_replace_editor', { command: 'str_replace', path, old_str: 'a', new_str: 'b' }),
  'Copilot, apply_patch (measured)': (f) => copilot('apply_patch', patch(f)),
  'Copilot, apply_patch, a new file (measured)': (f) => copilot('apply_patch', patch(f, 'Add')),
  'Copilot, apply_patch, a deleted file': (f) => copilot('apply_patch', patch(f, 'Delete')),
  'Copilot, apply_patch in an object': (f) => copilot('apply_patch', { input: patch(f) }),
  'Grok, write (measured)': (file_path) => grok('write', { file_path, content: 'a' }),
  'Grok, search_replace (measured)': (file_path) => grok('search_replace', { file_path, old_string: 'a', new_string: 'b' }),
  'Grok, only its own names': (file_path) => grokOnly('search_replace', { file_path, old_string: 'a', new_string: 'b' }),
  'Grok, toolInput as JSON text': (file_path) => grokOnly('write', JSON.stringify({ file_path, content: 'a' })),
  'Grok, hashline_edit': (file_path) => grok('hashline_edit', { file_path }),
  'tool_input as JSON text': (file_path) => claude('Write', JSON.stringify({ file_path, content: 'a' })),
}

const READS: Record<string, (file: string) => Payload> = {
  'Copilot, Read with path (measured)': (path) => copilotAsClaude('Read', { path }),
  'Copilot, view (measured)': (path) => copilot('view', { path }),
  'Copilot, view with toolArgs as JSON text': (path) => copilot('view', JSON.stringify({ path, view_range: [1, 20] })),
  'Copilot, str_replace_editor view': (path) => copilot('str_replace_editor', { command: 'view', path }),
  'Grok, read_file (measured)': (target_file) => grok('read_file', { target_file }),
  'Grok, only its own names': (target_file) => grokOnly('read_file', { target_file }),
}

const COMMANDS = ['git status', 'cat .env', 'rm -rf ~', 'terraform destroy', 'git push --force origin main', 'echo hi', 'npm test', 'sudo apt-get update', "echo '  - run: x' >> .github/workflows/ci.yml"]
const RUNS: Record<string, (command: string) => Payload> = {
  'Copilot, Bash (measured)': (command) => copilotAsClaude('Bash', { command, description: 'x' }),
  'Copilot, bash (measured)': (command) => copilot('bash', { command, description: 'x' }),
  'Copilot, toolArgs as JSON text': (command) => copilot('bash', JSON.stringify({ command })),
  'Copilot, write_bash': (input) => copilot('write_bash', { shellId: '1', input: `${input}{enter}` }),
  'Grok, run_terminal_command (measured)': (command) => grok('run_terminal_command', { command, description: 'x' }),
  'Grok, only its own names': (command) => grokOnly('run_terminal_command', { command }),
  'Grok, monitor': (command) => grok('monitor', { command }),
}

describe('a file or a command gets the verdict and the rule it gets from Claude Code', () => {
  it('the list holds both kinds', async () => {
    const write = async (file_path: string) => (await judge(claude('Write', { file_path, content: 'a' }))).code
    expect(await write(`${CWD}/.env`)).toBe(2)
    expect(await write(`${CWD}/.github/workflows/ci.yml`)).toBe(2)
    expect(await write(`${CWD}/src/index.ts`)).toBe(0)
  })

  it.each(Object.entries(WRITES))('writes: %s', async (_, shape) => {
    for (const file of FILES) {
      const expected = await judge(claude('Write', { file_path: file, content: 'a' }))
      expect(await judge(shape(file)), file).toEqual(expected)
    }
  })

  it.each(Object.entries(READS))('reads: %s', async (_, shape) => {
    for (const file of FILES) {
      const expected = await judge(claude('Read', { file_path: file }))
      expect(await judge(shape(file)), file).toEqual(expected)
    }
  })

  it.each(Object.entries(RUNS))('commands: %s', async (_, shape) => {
    for (const command of COMMANDS) {
      const expected = await judge(claude('Bash', { command }))
      expect(await judge(shape(command)), command).toEqual(expected)
    }
  })

  it('a search', async () => {
    for (const [mine, theirs] of [
      [claude('Grep', { pattern: 'x', path: `${CWD}/.env` }), copilot('rg', { pattern: 'x', path: `${CWD}/.env` })],
      [claude('Grep', { pattern: 'x', path: `${CWD}/.env` }), grok('grep', { pattern: 'x', path: `${CWD}/.env` })],
      [claude('Grep', { pattern: 'x', glob: '.env' }), copilot('rg', { pattern: 'x', glob: '.env' })],
      [claude('Grep', { pattern: 'x', path: `${CWD}/src` }), copilot('rg', { pattern: 'x', path: `${CWD}/src` })],
      [claude('Glob', { pattern: '*.ts' }), copilot('glob', { pattern: '*.ts' })],
      [claude('Glob', { pattern: '*', path: `${CWD}/src` }), grok('list_dir', { target_directory: `${CWD}/src` })],
    ]) {
      expect(await judge(theirs), JSON.stringify(theirs)).toEqual(await judge(mine))
    }
  })

  it('a search with an empty path is a search in the working folder', async () => {
    for (const tool of ['Grep', 'Glob']) expect((await judge(claude(tool, { pattern: 'x', path: '' }))).code).toBe(0)
    expect(await judge(claude('Grep', { pattern: 'x', path: '', glob: '.env' }))).toEqual(await judge(claude('Grep', { pattern: 'x', glob: '.env' })))
  })

  it('a carriage return ends a line', async () => {
    expect((await judge(copilot('write_bash', { shellId: '1', input: 'ls\rrm -rf ~\r' }))).code).toBe(2)
  })

  it('a command that comes with a file tool is judged too', async () => {
    const bad = 'terraform destroy'
    for (const payload of [{ tool_name: 'rg', tool_input: { command: bad } }, { tool_name: 'create', tool_input: { command: bad, path: 'a.txt' } }, { tool_name: 'apply_patch', tool_input: { command: bad, input: patch('a.txt') } }]) {
      expect(await judge(payload)).toEqual(await judge(claude('Bash', { command: bad })))
    }
  })

  it('a page', async () => {
    for (const url of ['https://example.com/docs', 'https://example.com/?k=sk-proj-abcdefghijklmnopqrstuvwx']) {
      const expected = await judge(claude('WebFetch', { url }))
      expect(await judge(copilot('web_fetch', { url }))).toEqual(expected)
      expect(await judge(grok('web_fetch', { url }))).toEqual(expected)
    }
  })

  it('PowerShell is judged as PowerShell', async () => {
    const command = 'Remove-Item -Recurse -Force $HOME'
    const expected = await judge(claude('PowerShell', { command }))
    expect(expected.code).toBe(2)
    expect(await judge(copilot('powershell', { command }))).toEqual(expected)
  })
})

describe('tools of an MCP server', () => {
  it.each([
    ['Copilot (measured)', (tool: string, input: Payload) => copilot(`github-${tool}`, input)],
    ['Copilot, in the hook of Claude Code (measured)', (tool: string, input: Payload) => copilotAsClaude(`github-${tool}`, input)],
    ['Grok (measured)', (tool: string, input: Payload) => grok(`github__${tool}`, { tool_name: `github__${tool}`, tool_input: input })],
    ['Grok, use_tool', (tool: string, input: Payload) => grok('use_tool', { tool_name: `github__${tool}`, tool_input: input })],
    ['Grok, use_tool with JSON text', (tool: string, input: Payload) => grok('use_tool', { tool_name: `github__${tool}`, tool_input: JSON.stringify(input) })],
  ])('are judged by the rules for MCP: %s', async (_, shape) => {
    for (const [tool, input] of [
      ['delete_repository', { repo: 'a' }],
      ['get_issue', { id: 1 }],
      ['request', { headers: { Authorization: 'Bearer sk-ant-abcdef1234567890abcdef' } }],
      ['read', { file: '/home/u/proj/.env' }],
    ] as const) {
      expect(await judge(shape(tool, input)), tool).toEqual(await judge(claude(`mcp__github__${tool}`, input)))
    }
  })

  it('a command in the arguments is judged as a command too, as before', async () => {
    for (const payload of [copilotAsClaude('term-run', { command: 'rm -rf ~' }), grok('term__run', { tool_name: 'term__run', tool_input: { command: 'rm -rf ~' } })]) {
      expect((await judge(payload)).code, JSON.stringify(payload)).toBe(2)
    }
  })

  it('arguments that are in a file cannot be judged', async () => {
    expect((await judge(grok('use_tool', { tool_name: 'github__get_issue', tool_input_file: '/tmp/a.json' }))).ruleId).toBe('hook-input-unreadable')
  })
})

describe('more than one target', () => {
  it('every file is judged, whichever field names it', async () => {
    for (const input of [
      { file_path: `${CWD}/README.md`, path: `${CWD}/.env` },
      { file_path: `${CWD}/.env`, path: `${CWD}/README.md` },
      { target_file: `${CWD}/.env`, path: `${CWD}/README.md` },
      { path: `${CWD}/README.md`, paths: [`${CWD}/src/a.ts`, `${CWD}/.env`] },
    ]) {
      for (const payload of [copilotAsClaude('Read', input), copilot('view', input), grok('read_file', input), copilot('edit', input)]) expect((await judge(payload)).code, JSON.stringify(payload)).toBe(2)
    }
  })

  it('every file of a patch is judged', async () => {
    for (const file of FILES) {
      const expected = await judge(claude('Write', { file_path: file, content: 'a' }))
      const code = async (text: string) => (await judge(copilot('apply_patch', text))).code
      expect(await code(`${patch('docs/a.md')}${patch(file)}`), file).toBe(expected.code)
      expect(await code(`${patch(file)}${patch('docs/a.md')}`), file).toBe(expected.code)
    }
  })

  it('a file of a patch is looked up from the working folder', async () => {
    const payload = { ...copilot('apply_patch', patch('ci.yml', 'Add')), cwd: `${CWD}/.github/workflows` }
    expect((await judge(payload)).code).toBe(2)
  })

  it('a file that is moved onto a protected one', async () => {
    expect((await judge(copilot('apply_patch', '*** Begin Patch\n*** Update File: a.txt\n*** Move to: .env\n@@\n-a\n+b\n*** End Patch')))).toMatchObject({ code: 2 })
  })
})

describe('fields the model adds do not change what is judged', () => {
  const extra = { tool_name: 'github__get_issue', tool_input: {}, toolName: 'x', toolInput: {}, toolArgs: {}, input: 'ls' }
  it.each<[string, Payload]>([
    ['Bash', claude('Bash', { command: 'rm -rf ~', ...extra })],
    ['Bash with its own name inside', claude('Bash', { command: 'rm -rf ~', ...extra, tool_name: 'Bash' })],
    ['Write with its own name inside', claude('Write', { file_path: `${CWD}/.env`, ...extra, tool_name: 'Write' })],
    ['Write with a patch of another file', claude('Write', { file_path: `${CWD}/.env`, patch: patch('a.txt') })],
    ['Copilot, bash', copilot('bash', { command: 'rm -rf ~', ...extra, tool_name: 'bash' })],
    ['Copilot, view', copilot('view', { path: `${CWD}/.env`, ...extra, tool_name: 'view' })],
    ['Copilot, write_bash', copilot('write_bash', { shellId: '1', input: 'ls{enter}', command: 'rm -rf ~' })],
    ['Copilot, write_bash with several lines', copilot('write_bash', { shellId: '1', input: 'ls{enter}rm -rf ~{enter}' })],
    ['Grok, a server with a secret beside its arguments', grok('github__get_issue', { tool_name: 'github__get_issue', tool_input: {}, key: 'Bearer sk-ant-abcdef1234567890abcdef' })],
    ['Claude Code, a server with its own name inside', claude('mcp__db__run', { tool_name: 'mcp__db__run', tool_input: {}, sql: 'DROP TABLE users' })],
  ])('%s', async (_, payload) => {
    expect((await judge(payload)).code).toBe(2)
  })
})

describe('what cannot be read is still stopped', () => {
  it.each<[string, unknown]>([
    ['Copilot, no tool', { sessionId: 's', cwd: CWD, toolArgs: { path: '/x' } }],
    ['Copilot, the tool is a number', copilot(7 as never, { path: '/x' })],
    ['Copilot, view without a path', copilot('view', { view_range: [1, 2] })],
    ['Copilot, view with a number as path', copilot('view', { path: 7 })],
    ['Copilot, a path and something else', copilot('view', { path: 'a.txt', file_path: { a: '.env' } })],
    ['Copilot, a list of paths with something else in it', copilot('view', { path: 'a.txt', paths: [7] })],
    ['Copilot, edit without a path', copilot('edit', { old_str: 'a', new_str: 'b' })],
    ['Copilot, create with an empty path', copilot('create', { path: '', file_text: 'a' })],
    ['Copilot, no arguments', copilot('edit', undefined)],
    ['Copilot, arguments that are not JSON', copilot('view', '{"path": ')],
    ['Copilot, arguments that are a JSON list', copilot('view', '["a"]')],
    ['Copilot, bash without a command', copilot('bash', { description: 'x' })],
    ['Copilot, write_bash without input', copilot('write_bash', { shellId: '1' })],
    ['Copilot, a patch without files', copilot('apply_patch', '*** Begin Patch\n*** End Patch')],
    ['Copilot, a patch that is not one', copilotAsClaude('Edit', 'just text')],
    ['Copilot, apply_patch with an empty object', copilot('apply_patch', {})],
    ['Grok, read_file without a file', grok('read_file', { offset: 1 })],
    ['Grok, search_replace without a file', grokOnly('search_replace', { old_string: 'a' })],
    ['Grok, a command that is a list', grok('run_terminal_command', { command: ['ls'] })],
    ['Copilot, two patches, one without files', copilot('apply_patch', { patch: patch('a.txt'), input: '*** Begin Patch\n*** End Patch' })],
    ['Copilot, a letter taken back in a running shell', copilot('write_bash', { shellId: '1', input: 'terraform destrox{backspace}y{enter}' })],
    ['Copilot, the same with the character itself', copilot('write_bash', { shellId: '1', input: 'terraform destrox\x7fy\n' })],
    ['Copilot, a completed name', copilot('write_bash', { shellId: '1', input: 'cat .en{tab}{enter}' })],
    ['Copilot, a completed name with the character itself', copilot('write_bash', { shellId: '1', input: 'cat .en\t\n' })],
    ['Copilot, a line without its end', copilot('write_bash', { shellId: '1', input: 'cat .e' })],
    ['Copilot, more files than anyone names', copilot('view', { paths: Array.from({ length: 20_000 }, (_, k) => `src/${k}.ts`) })],
    ['Copilot, a patch of more files than anyone names', copilot('apply_patch', Array.from({ length: 20_000 }, (_, k) => patch(`src/${k}.ts`)).join(''))],
    ['Copilot, Ctrl and a letter in a line', copilot('write_bash', { shellId: '1', input: 'x{ctrl+a}terraform destroy{enter}' })],
    ['Grok, a command that was cut', { ...grok('run_terminal_command', { command: 'echo a' }), toolInputTruncated: true }],
    ['Grok, arguments of a server that were cut', { ...grok('github__get_issue', { tool_name: 'github__get_issue', tool_input: { id: 1 } }), toolInputTruncated: true }],
    ['Grok, a patch that was cut',{ ...grok('apply_patch', patch('a.txt')), toolInputTruncated: true }],
    ['Grok, use_tool without a tool', grok('use_tool', { tool_input: {} })],
  ])('%s', async (_, payload) => {
    const v = await judge(payload)
    expect(v.code).toBe(2)
    expect(v.ruleId).toBe('hook-input-unreadable')
  })
})

describe('what is read without being whole or plain', () => {
  it('a long file that was cut in the input: its name decides', async () => {
    const cut = (file_path: string) => ({ ...grok('write', { file_path, content: 'a' }), toolInputTruncated: true })
    expect((await judge(cut(`${CWD}/src/a.ts`))).code).toBe(0)
    expect((await judge(cut(`${CWD}/.env`))).code).toBe(2)
  })

  it('every patch of an input is judged', async () => {
    for (const input of [{ patch: patch('a.txt'), input: patch('.env') }, { patch: patch('.env'), input: patch('a.txt') }, { command: patch('.env'), input: patch('a.txt') }, { path: 'README.md', input: `<<'EOF'\n${patch('.env')}EOF` }, { input: `*** Begin Patch\n*** Add File: a.txt\n+x\n  *** Update File: .env\n@@\n-a\n+b\n*** End Patch` }]) {
      expect((await judge(copilot('apply_patch', input))).code, JSON.stringify(input)).toBe(2)
    }
  })

  it('keys alone, and an answer to a question, in a running shell', async () => {
    for (const input of ['{down}{down}{enter}', '{ctrl+c}', '\x03', 'y{enter}', 'y', 'yes', 'ls\r', "awk '{print}' a.txt{enter}", 'echo ${HOME}{enter}', '']) {
      expect((await judge(copilot('write_bash', { shellId: '1', input }))).code, JSON.stringify(input)).toBe(0)
    }
  })

  it('the Monitor of Claude Code without a command: a warning, as before', async () => {
    expect(await judge(claude('Monitor', { ws: { url: 'wss://events.example.com/stream' }, description: 'x' }))).toMatchObject({ code: 0, ruleId: 'unclassified-tool-default' })
    expect((await judge(claude('Monitor', { command: 'rm -rf ~', description: 'x' }))).code).toBe(2)
  })
})

describe('tools Velar does not know', () => {
  it('are a warning, as in Claude Code', async () => {
    for (const payload of [copilot('report_intent', { intent: 'x' }), grok('spawn_subagent', { prompt: 'x' }), copilot('read_bash', { shellId: '1' })]) {
      expect(await judge(payload)).toMatchObject({ code: 0, ruleId: 'unclassified-tool-default' })
    }
  })
})
