// vitest setup, after setup-home.ts: `velar init` and `velar doctor` look for the
// agents and ask their version. Stand-ins come first on PATH, so that a test
// neither starts a real one nor depends on which of them this machine has.
// Not for `pnpm test:verify`, which has the real Codex check its rules.
import fs from 'node:fs'
import path from 'node:path'

if (process.platform !== 'win32') {
  const bin = path.join(process.env.HOME!, 'agents')
  fs.mkdirSync(bin)
  const prints = { claude: '2.1.358 (Claude Code)', codex: 'codex-cli 0.180.0', copilot: 'GitHub Copilot CLI 1.0.129.', grok: 'grok 1.0.116 (0000000) [stable]' }
  for (const [name, version] of Object.entries(prints)) fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n[ "$1" = --version ] && echo '${version}'\n`, { mode: 0o755 })
  process.env.PATH = `${bin}:${process.env.PATH ?? ''}`
}
