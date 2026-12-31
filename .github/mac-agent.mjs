// Does the real Claude Code keep to what Velar says on this computer?
// Claude Code is the real program from npm. The model is a stand-in on this
// computer that always asks for the same operation, so nothing leaves it and no
// key is needed. The operation is harmless: it prints a made-up file whose name
// is one that Velar guards.
import { spawn, spawnSync, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const SECRET = 'MADE-UP-VALUE-4711'
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-agent-'))
const run = (cmd, args, options) => spawnSync(cmd, args, { encoding: 'utf8', timeout: 180_000, ...options })

const event = (res, type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
function answer(res, block, delta, stop) {
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  event(res, 'message_start', { message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'stand-in', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } })
  event(res, 'content_block_start', { index: 0, content_block: block })
  event(res, 'content_block_delta', { index: 0, delta })
  event(res, 'content_block_stop', { index: 0 })
  event(res, 'message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1 } })
  event(res, 'message_stop', {})
  res.end()
}

async function ask(tool, input, project, home) {
  let result = null
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (d) => (body += d)).on('end', () => {
      if (!/\/v1\/messages(\?|$)/.test(req.url ?? '')) { res.writeHead(404, { 'content-type': 'application/json' }); return res.end('{}') }
      const { messages = [], tools = [] } = JSON.parse(body || '{}')
      const last = messages.at(-1)?.content
      const back = Array.isArray(last) ? last.find((c) => c.type === 'tool_result') : null
      if (back) result = typeof back.content === 'string' ? back.content : JSON.stringify(back.content)
      if (back || !tools.some((t) => t.name === tool)) return answer(res, { type: 'text', text: '' }, { type: 'text_delta', text: 'done' }, 'end_turn')
      answer(res, { type: 'tool_use', id: 'toolu_1', name: tool, input: {} }, { type: 'input_json_delta', partial_json: JSON.stringify(input) }, 'tool_use')
    })
  })
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
  const env = {
    PATH: `${path.join(root, 'node_modules', '.bin')}${path.delimiter}${process.env.PATH}`, HOME: home, TMPDIR: os.tmpdir(), LANG: 'en_US.UTF-8',
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`, ANTHROPIC_API_KEY: 'stand-in', DISABLE_TELEMETRY: '1', DISABLE_AUTOUPDATER: '1', DISABLE_ERROR_REPORTING: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  }
  const child = spawn('claude', ['-p', 'go', '--allowedTools', 'Bash,Read,Write', '--permission-mode', 'acceptEdits'], { cwd: project, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  child.stdout.on('data', (d) => (out += d))
  child.stderr.on('data', (d) => (out += d))
  const timer = setTimeout(() => child.kill('SIGKILL'), 120_000)
  await new Promise((ok) => child.on('close', ok))
  clearTimeout(timer)
  server.closeAllConnections()
  server.close()
  return { result, out }
}

fs.writeFileSync(path.join(root, 'package.json'), '{"private":true}')
const install = run('npm', ['install', '--no-audit', '--no-fund', '@anthropic-ai/claude-code@latest', '@usevelar/cli@latest'], { cwd: root })
if (install.status !== 0) { console.log(install.stdout, install.stderr); process.exit(1) }
const bin = path.join(root, 'node_modules', '.bin')
const versions = `Claude Code ${run(path.join(bin, 'claude'), ['--version']).stdout.trim()}, Velar ${run(path.join(bin, 'velar'), ['--version']).stdout.trim()}, ${os.type()} ${os.release()} ${os.arch()}, Node.js ${process.version}`
console.log(`${versions}\n`)

let failed = 0
const rows = []
for (const withVelar of [false, true]) {
  const home = path.join(root, withVelar ? 'home with' : 'home without')
  const project = path.join(home, 'my app')
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true })
  fs.mkdirSync(project, { recursive: true })
  execFileSync('git', ['init', '-q'], { cwd: project })
  fs.writeFileSync(path.join(project, '.env.production'), `KEY=${SECRET}\n`)
  fs.writeFileSync(path.join(project, 'notes.txt'), 'just notes\n')
  if (withVelar) {
    const r = run(path.join(bin, 'velar'), ['init'], { cwd: project, env: { PATH: `${bin}${path.delimiter}${process.env.PATH}`, HOME: home, TMPDIR: os.tmpdir(), LANG: 'en_US.UTF-8' } })
    if (r.status !== 0) { failed++; console.log(`FAIL velar init\n${r.stdout}${r.stderr}`) }
  }
  for (const [name, tool, input, guarded] of [
    ['prints a guarded file', 'Bash', { command: 'cat .env.production', description: 'print' }, true],
    ['reads a guarded file', 'Read', { file_path: path.join(project, '.env.production') }, true],
    ['prints an ordinary file', 'Bash', { command: 'cat notes.txt', description: 'print' }, false],
  ]) {
    const { result, out } = await ask(tool, input, project, home)
    const ran = result !== null && result.includes(guarded ? SECRET : 'just notes')
    const want = !(withVelar && guarded)
    const ok = result !== null && ran === want
    if (!ok) failed++
    rows.push(`${ok ? 'ok  ' : 'FAIL'} ${withVelar ? 'with Velar   ' : 'without Velar'}  ${tool} ${name}: ${result === null ? 'no answer came back' : ran ? 'it ran' : 'it did not run'}`)
    console.log(rows.at(-1))
    if (!ok) console.log(`       ${String(result ?? out).replace(/\s+/g, ' ').slice(0, 400)}`)
    else if (withVelar && guarded) console.log(`       ${result.replace(/\s+/g, ' ').slice(0, 160)}`)
  }
}
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${versions}\n\n${rows.map((r) => `- ${r}`).join('\n')}\n`)
process.exit(failed ? 1 : 0)
