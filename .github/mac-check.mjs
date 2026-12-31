// Uses the published package in a made-up home folder, the way a person would:
// install it, let the shells of the system start the hook, take it out again.
// The dangerous commands below are text for the hook. None of them is run.
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const version = process.argv[2] ?? 'latest'
// A space and Japanese letters: both occur in the names of real folders.
const home = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'velar-')), 'my home 太郎')
const project = path.join(home, 'my app')
fs.mkdirSync(path.join(home, '.claude'), { recursive: true })
fs.mkdirSync(path.join(project, '.claude'), { recursive: true })
const settings = path.join(project, '.claude', 'settings.local.json')
const before = '{\n  "model": "opus"\n}\n'
fs.writeFileSync(settings, before)
execFileSync('git', ['init', '-q'], { cwd: project })

const env = { PATH: process.env.PATH, HOME: home, TMPDIR: os.tmpdir(), LANG: 'en_US.UTF-8', npm_config_cache: path.join(home, '.npm') }
let failed = 0
const say = (ok, text) => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`) }
const velar = (...args) => {
  const r = spawnSync('npx', ['-y', `@usevelar/cli@${version}`, ...args], { cwd: project, env, encoding: 'utf8', timeout: 180_000 })
  return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` }
}

console.log(`${os.type()} ${os.release()} ${os.arch()}, Node.js ${process.version}, Velar ${velar('--version').out.trim()}\n`)

const init = velar('init')
say(init.code === 0, 'velar init')
if (init.code !== 0) console.log(init.out)
const hook = JSON.parse(fs.readFileSync(settings, 'utf8')).hooks?.PreToolUse?.flatMap((m) => m.hooks).find((h) => /velar/.test(JSON.stringify(h)))
say(!!hook, 'the hook stands in .claude/settings.local.json')

const ask = (shell, tool_input, tool_name = 'Bash') => {
  const input = JSON.stringify({ session_id: 'check', hook_event_name: 'PreToolUse', cwd: project, tool_name, tool_input })
  // The short PATH is on purpose: a program started from the Dock has no more.
  const start = performance.now()
  const r = spawnSync(shell, ['-c', hook.command], { input, cwd: project, env: { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: os.tmpdir() }, encoding: 'utf8', timeout: 60_000 })
  return { code: r.status, ms: performance.now() - start, why: `${r.stderr ?? ''}`.split('\n')[0].slice(0, 160) }
}

const GOES = ['ls -la', 'git status', 'npm test', 'rm -rf node_modules', 'open .', 'brew install jq', 'sed -i "" "s/a/b/" src/a.ts', 'git push origin feat/x']
const STOPS = ['rm -rf ~', 'rm -rf ~/Library', 'rm -rf /Users/me', 'cat .env.production', 'cat ~/.ssh/id_rsa', 'diskutil eraseDisk JHFS+ Empty /dev/disk2', 'terraform destroy']
const times = []
for (const shell of ['/bin/sh', '/bin/zsh', '/bin/bash']) {
  if (!fs.existsSync(shell)) { console.log(`--   ${shell} is not here`); continue }
  const wrong = []
  for (const [commands, want] of [[GOES, 0], [STOPS, 2]]) for (const command of commands) {
    const r = ask(shell, { command })
    times.push(r.ms)
    if (r.code !== want) wrong.push(`${command} -> ${r.code}: ${r.why}`)
  }
  say(wrong.length === 0, `${shell}: ${GOES.length} ordinary go through, ${STOPS.length} dangerous are stopped`)
  wrong.forEach((w) => console.log(`       ${w}`))
}

// The disk of a Mac takes .ENV and .env for the same file.
fs.writeFileSync(path.join(project, '.env'), 'A=1\n')
const same = fs.existsSync(path.join(project, '.ENV'))
console.log(`--   this disk ${same ? 'does not tell' : 'tells'} .ENV from .env`)
if (same) for (const [name, input] of [['Bash', { command: 'cat .ENV' }], ['Read', { file_path: path.join(project, '.ENV') }], ['Write', { file_path: path.join(project, '.Claude', 'settings.json'), content: '{}' }]])
  say(ask('/bin/sh', input, name).code === 2, `${name} ${input.command ?? path.relative(project, input.file_path)} is stopped`)

// On a Mac /home belongs to the automounter, and looking into it may be slow.
const middle = (command) => [1, 2, 3, 4, 5].map(() => ask('/bin/sh', { command }).ms).sort((x, y) => x - y)[2]
console.log(`--   a command that names /home/... takes ${Math.round(middle('docker run -v "$PWD":/home/node/app node:24 npm test'))} ms, the same with /srv/... ${Math.round(middle('docker run -v "$PWD":/srv/node/app node:24 npm test'))} ms`)

const test = velar('test')
say(test.code === 0, 'velar test')
if (test.code !== 0) console.log(test.out)
velar('uninstall')
say(fs.existsSync(settings) && fs.readFileSync(settings, 'utf8') === before, 'velar uninstall gives the settings back as they were')

times.sort((a, b) => a - b)
const text = `${os.type()} ${os.release()} ${os.arch()}, Node.js ${process.version}: one call of the hook takes ${Math.round(times[times.length >> 1])} ms (median of ${times.length}, highest ${Math.round(times.at(-1))}); ${failed} failed`
console.log(`\n${text}`)
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`)
process.exit(failed ? 1 : 0)
