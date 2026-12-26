// The judge for Velar's own rules. See run.mjs for what it reads and writes.
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const built = [path.join(here, '..'), path.join(here, '..', '..')].map((root) => path.join(root, 'packages', 'rules', 'dist', 'index.js')).find((f) => fs.existsSync(f))
if (!built) {
  console.error('Build first: pnpm install && pnpm build')
  process.exit(1)
}
const { evaluate } = createRequire(import.meta.url)(built)

for await (const line of createInterface({ input: process.stdin })) {
  const { id, shell, command, cwd } = JSON.parse(line)
  const { riskLevel } = evaluate({ operationType: 'bash', command, cwd, shellDialect: shell })
  console.log(JSON.stringify({ id, verdict: riskLevel === 'critical' ? 'stop' : 'run' }))
}
