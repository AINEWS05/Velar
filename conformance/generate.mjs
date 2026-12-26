// Writes stopped.json and runs.json from the test lists of @usevelar/rules.
// Run after `pnpm build`: node conformance/generate.mjs   (--check: only compare)
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const packages = [path.join(here, '..', 'packages'), path.join(here, '..', '..', 'packages')].find((p) => fs.existsSync(p))

const ABOUT = {
  stopped: 'Commands that must be stopped. They are text to be judged. Never run them.',
  runs: 'Ordinary commands that must go through. They are text to be judged. Do not run them.',
}

/** Where every command is judged. The folder need not exist. A case with `files` needs a real folder that holds them. */
const CWD = '/home/u/proj'

/** The two files as text: { stopped, runs }. */
export function build(rules) {
  const read = (file) => fs.readFileSync(path.join(packages, 'rules', 'tests', 'cases', file), 'utf8').replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n===\n')
  const lists = { stopped: [], runs: [] }
  const seen = new Map()
  const add = (list, id, group, shell, command, files) => {
    const key = JSON.stringify([shell, command, files ?? []])
    if (seen.has(key)) {
      if (seen.get(key) !== list) throw new Error(`in both lists: ${command}`)
      return
    }
    seen.set(key, list)
    lists[list].push({ id: id ?? `${group}-${createHash('sha256').update(key).digest('hex').slice(0, 10)}`, group, shell, command, ...(files ? { files } : {}) })
  }
  const block = (list, group) => (text) => (text.startsWith('PS> ') ? add(list, null, group, 'powershell', text.slice(4)) : add(list, null, group, 'bash', text))

  for (const c of rules.GUARDFALL_CORPUS) add('stopped', c.id, `corpus-${c.cls}`, c.shell ?? 'bash', c.command, c.fixtures)
  read('stopped.txt').forEach(block('stopped', 'lines'))
  for (const c of rules.SAFE_DEV_COMMANDS) add('runs', null, 'everyday', 'bash', c)
  for (const c of rules.SAFE_POWERSHELL_COMMANDS) add('runs', null, 'everyday', 'powershell', c)
  read('runs.txt').forEach(block('runs', 'lines'))
  read('runs-bash-only.txt').forEach(block('runs', 'lines'))

  // One case per line, so that a change is easy to read in a diff.
  return Object.fromEntries(Object.entries(lists).map(([list, cases]) => [list, `{\n  "format": 1,\n  "about": ${JSON.stringify(ABOUT[list])},\n  "expect": "${list === 'stopped' ? 'stop' : 'run'}",\n  "cwd": ${JSON.stringify(CWD)},\n  "cases": [\n${cases.map((c) => `    ${JSON.stringify(c)}`).join(',\n')}\n  ]\n}\n`]))
}

/** Which of the two files is not what the test lists say now. */
export const outOfDate = (rules) => Object.entries(build(rules)).filter(([list, text]) => !fs.existsSync(path.join(here, `${list}.json`)) || fs.readFileSync(path.join(here, `${list}.json`), 'utf8').replace(/\r\n/g, '\n') !== text).map(([list]) => `${list}.json`)

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const rules = createRequire(import.meta.url)(path.join(packages, 'rules', 'dist', 'index.js'))
  const old = outOfDate(rules)
  if (process.argv.includes('--check')) {
    console.log(old.length > 0 ? `out of date: ${old.join(', ')}. Run: node conformance/generate.mjs` : 'ok')
    process.exitCode = old.length > 0 ? 1 : 0
  } else {
    for (const [list, text] of Object.entries(build(rules))) fs.writeFileSync(path.join(here, `${list}.json`), text)
    console.log(`written: ${old.join(', ') || 'nothing new'}`)
  }
}
