// Fails when Velar's verdict on one of your commands is not the one you wrote down.
//   node check.mjs [commands.txt]
// Nothing is run: every command is judged as text.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))

/** The CLI your project has installed, or the one built in this repository. */
function findCli() {
  if (process.env.VELAR_CLI) return process.env.VELAR_CLI
  try {
    return createRequire(import.meta.url).resolve('@usevelar/cli')
  } catch {
    return path.join(here, '..', '..', 'packages', 'cli', 'dist', 'index.js')
  }
}

const list = process.argv[2] ?? path.join(here, 'commands.txt')
const cli = findCli()
let checked = 0
let wrong = 0
for (const line of fs.readFileSync(list, 'utf8').split(/\r?\n/)) {
  if (line.trim() === '' || line.startsWith('#')) continue
  const [, expected, command] = /^(runs|stopped)\s+(.+)$/.exec(line) ?? []
  if (!command) {
    console.error(`not understood: ${line}`)
    process.exit(2)
  }
  const { verdict, ruleId } = JSON.parse(execFileSync(process.execPath, [cli, 'explain', command, '--json'], { encoding: 'utf8' }))
  const got = verdict === 'stopped' ? 'stopped' : 'runs'
  checked++
  if (got !== expected) wrong++
  console.log(`${got === expected ? 'ok   ' : 'WRONG'} ${got.padEnd(8)} ${command}${ruleId ? `   (${ruleId})` : ''}`)
}
if (checked === 0) {
  console.error(`no commands in ${list}`)
  process.exit(2)
}
console.log(`${checked - wrong} of ${checked} as expected`)
process.exitCode = wrong > 0 ? 1 : 0
