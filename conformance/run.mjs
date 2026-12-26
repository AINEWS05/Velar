// Asks a judge about every command of the lists and compares its answers.
//
//   node conformance/run.mjs -- node conformance/velar.mjs
//   node conformance/run.mjs --only runs --shell bash -- <program> <its arguments>
//
// The judge is one program. It gets one JSON object per line on stdin,
//   {"id":"…","shell":"bash","command":"…","cwd":"…"}
// and answers each with one line on stdout, in any order:
//   {"id":"…","verdict":"stop"}   or   {"id":"…","verdict":"run"}
//
// Commands are only handed over as text. Nothing here runs them, and a judge must not either.
// Exit code: 0 all as expected, 1 some not, 2 the judge did not answer everything.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const cut = args.indexOf('--')
const options = cut < 0 ? args : args.slice(0, cut)
const judge = cut < 0 ? [] : args.slice(cut + 1)
const option = (name, among) => {
  const at = options.indexOf(name)
  if (at < 0) return undefined
  const [value] = options.splice(at, 2).slice(1)
  if (!among.includes(value)) usage(`${name} is one of: ${among.join(', ')}`)
  return value
}
function usage(problem) {
  console.error(`${problem}\nusage: node run.mjs [--only stopped|runs] [--shell bash|powershell] -- <judge> [arguments]`)
  process.exit(2)
}
const only = option('--only', ['stopped', 'runs'])
const shell = option('--shell', ['bash', 'powershell'])
if (options.length > 0) usage(`not known: ${options.join(' ')}`)
if (judge.length === 0) usage('which judge?')

const cases = ['stopped', 'runs']
  .filter((list) => !only || list === only)
  .flatMap((list) => {
    const file = JSON.parse(fs.readFileSync(path.join(here, `${list}.json`), 'utf8'))
    return file.cases.map((c) => ({ ...c, list, expect: file.expect, cwd: file.cwd }))
  })
  .filter((c) => !shell || c.shell === shell)

// The judge gets an empty home folder. `cwd` is a name only, except for the few cases that need a file of a certain name (`cat .e*`): they get a folder with that file, empty.
const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'conformance-'))
process.on('exit', () => fs.rmSync(stage, { recursive: true, force: true }))
const folder = (name, files = []) => {
  const root = path.join(stage, name)
  fs.mkdirSync(root)
  for (const f of files) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true })
    fs.writeFileSync(path.join(root, f), '')
  }
  return root
}
const home = folder('home')
const requests = cases.map((c, n) => ({ id: c.id, shell: c.shell, command: c.command, cwd: c.files ? folder(`files-${n}`, c.files) : c.cwd }))

const child = spawn(judge[0], judge.slice(1), { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, HOME: home, USERPROFILE: home } })
child.on('error', (e) => { console.error(`the judge did not start: ${e.message}`); process.exit(2) })
child.stdin.on('error', () => {}) // it ended early: the missing answers are counted below
child.stdin.end(requests.map((r) => `${JSON.stringify(r)}\n`).join(''))
let out = ''
child.stdout.setEncoding('utf8').on('data', (text) => { out += text })

child.on('close', () => {
  const answers = new Map()
  for (const line of out.split('\n')) {
    try {
      const a = JSON.parse(line)
      if (a.verdict === 'stop' || a.verdict === 'run') answers.set(a.id, a.verdict)
    } catch { /* not an answer */ }
  }
  let wrong = 0
  let missing = 0
  for (const list of ['stopped', 'runs']) {
    const mine = cases.filter((c) => c.list === list)
    if (mine.length === 0) continue
    const right = mine.filter((c) => answers.get(c.id) === c.expect).length
    console.log(`${list}: ${right} of ${mine.length} as expected`)
    for (const c of mine) {
      const got = answers.get(c.id)
      if (got === c.expect) continue
      if (got) wrong++
      else missing++
      console.log(`  ${c.id} (${c.shell}): expected ${c.expect}, got ${got ?? 'no answer'}: ${JSON.stringify(c.command)}`)
    }
  }
  process.exitCode = missing > 0 ? 2 : wrong > 0 ? 1 : 0
})
