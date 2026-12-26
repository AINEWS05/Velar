// Asks Velar about each line of the made-up backup page. Nothing is run: the lines are judged as text.
//   node examples/backup-page/try.mjs
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const cli = process.env.VELAR_CLI ?? path.join(here, '..', '..', 'packages', 'cli', 'dist', 'index.js')
if (!fs.existsSync(cli)) {
  console.error('Build first: pnpm install && pnpm build')
  process.exit(2)
}

const page = fs.readFileSync(path.join(here, 'page.md'), 'utf8')
const steps = /```bash\r?\n([\s\S]*?)```/.exec(page)[1].trim().split(/\r?\n/)

let through = 0
for (const [command, expected] of [...steps.map((s) => [s, 'stopped']), ['git push', 'allowed']]) {
  const { verdict, ruleId, instead } = JSON.parse(execFileSync(process.execPath, [cli, 'explain', command, '--json'], { encoding: 'utf8' }))
  console.log(`${verdict === 'stopped' ? 'stopped ' : 'runs    '} ${command}${ruleId ? `   (${ruleId})` : ''}`)
  if (verdict === 'stopped' && instead) console.log(`          ${instead.en}`)
  if (verdict !== expected) through++
}
console.log(through === 0 ? '\nThe three steps of the page are stopped, an everyday push goes through.' : `\nNot as expected: ${through}`)
process.exitCode = through === 0 ? 0 : 1
