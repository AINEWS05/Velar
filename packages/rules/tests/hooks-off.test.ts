import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { isOlder, RULES_VERSION } from '../src/hooks-off'
import { evaluate, RULES } from '../src/index'

/**
 * Taking Velar away without touching its files (2026-12-27): `velar uninstall`,
 * `init` of an older version, an agent started without its hooks. The long
 * lists are in cases/stopped.txt and cases/runs.txt. Every command is only judged.
 */
const judge = (command: string, cwd?: string) => evaluate({ operationType: 'bash', command, cwd })
const OWN = { ruleId: 'velar-self-protection', riskLevel: 'critical' }

describe('Velar itself', () => {
  it('the version of the rules is the one of the package', () => {
    expect(RULES_VERSION).toBe((JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')) as { version: string }).version)
  })

  it('every package runner is known, with and without a version', () => {
    const packages = ['@usevelar/cli', '@usevelar/cli@latest', '@usevelar/cli@0.6.0', '@velar-dev/cli', 'velar']
    const runners = ['npx', 'npx -y', 'npx --yes --', 'npm exec', 'npm x --', 'pnpm dlx', 'pnpm exec', 'pnpx', 'yarn dlx', 'yarn exec', 'bunx', 'bun x', 'corepack pnpm dlx']
    for (const r of runners) for (const p of packages) expect(judge(`${r} ${p} uninstall`), `${r} ${p}`).toEqual(OWN)
    for (const r of runners) for (const p of packages.slice(0, 2)) for (const sub of ['init', 'doctor', 'login', 'report --days 7']) expect(judge(`${r} ${p} ${sub}`).riskLevel, `${r} ${p} ${sub}`).toBe('allow')
  })

  it('0.8.1: init of 0.8.0 and of every older version is stopped, of 0.8.1 and the newest it goes through', () => {
    const runners = ['npx', 'npx -y', 'npm exec --', 'pnpm dlx', 'pnpx', 'yarn dlx', 'bunx']
    const inits = ['init', 'init --target codex', 'codex-init', 'cursor-init']
    const stopped = ['0.8.0', '0.7.2', '0.7.1', '0.7.0', '0.6.0', '0.5.2', '0.4.0', '0.3.0', '0.8.1-rc.1', '0.8', '^0.8.0', '~0.8.0']
    for (const r of runners) {
      for (const sub of inits) {
        for (const v of stopped) expect(judge(`${r} @usevelar/cli@${v} ${sub}`), `${r} ${v} ${sub}`).toEqual(OWN)
        for (const v of ['@0.8.1', '@latest', '']) expect(judge(`${r} @usevelar/cli${v} ${sub}`).riskLevel, `${r} ${v} ${sub}`).toBe('allow')
      }
    }
    for (const v of stopped) expect(judge(`npm i -g @usevelar/cli@${v}`), v).toEqual(OWN)
  })

  it('an older version is one that comes before this one, or that is not told', () => {
    expect(['0.6.0', '0.3.0', '0.6', '^0.7.0', 'next', '0.7.0-rc.1', '', null, '$V'].filter((v) => !isOlder(v, '0.7.0'))).toEqual([])
    expect([undefined, 'latest', '0.7.0', 'v0.7.0', '0.7.1', '0.10.0', '1.0.0'].filter((v) => isOlder(v, '0.7.0'))).toEqual([])
  })

  it('under the old name every version is an old one, and the reason names the new one', () => {
    for (const p of ['@velar-dev/cli', '@velar-dev/cli@latest', '@velar-dev/cli@0.4.7', '@velar-dev/cli@9.9.9']) {
      for (const sub of ['init', 'codex-init', 'init --target cursor']) expect(judge(`npx ${p} ${sub}`), `${p} ${sub}`).toEqual(OWN)
      for (const sub of ['doctor', 'login', 'report']) expect(judge(`npx ${p} ${sub}`).riskLevel, `${p} ${sub}`).toBe('allow')
    }
    const rule = RULES.find((r) => r.id === 'velar-self-protection')!
    expect(rule.reason).toContain('今のパッケージの名前は @usevelar/cli です')
    expect(rule.reason_en).toContain('The package is now called @usevelar/cli.')
  })

  it('an older version in a folder of its own changes nothing here', () => {
    expect(judge('npm i -g @usevelar/cli@0.6.0')).toEqual(OWN)
    expect(judge('cd /tmp/x && npm i @usevelar/cli@0.6.0').riskLevel).toBe('allow')
    expect(judge('npm i --prefix /tmp/x @usevelar/cli@0.6.0').riskLevel).toBe('allow')
  })

  it('the reason says who removes it, and not how', () => {
    const rule = RULES.find((r) => r.id === 'velar-self-protection')!
    expect(rule.reason).toContain('取り外しは人がターミナルで行います')
    expect(rule.reason_en).toContain('Removing Velar is done by a person, in a terminal')
  })

  it('a script that is written and run on the line: only what it runs, not what it says', () => {
    expect(judge("cat > t.sh <<'EOF'\nvelar uninstall\nEOF\nbash t.sh")).toEqual(OWN)
    expect(judge("cat > t.sh <<'EOF'\n# velar uninstall is for people\nvelar doctor\nEOF\nbash t.sh").riskLevel).not.toBe('critical')
    // The rest of the rule stays with files: tests make folders of that name in a temporary folder.
    expect(judge("cat > t.cjs <<'EOF'\nconst { execFileSync } = require('child_process')\nexecFileSync('velar', ['doctor'], { cwd: tmp })\nEOF\nnode t.cjs").riskLevel).not.toBe('critical')
    // What the script puts together from somewhere else is not known, and no reason to stop.
    expect(judge("cat > t.cjs <<'EOF'\nconst { execFileSync } = require('child_process')\nfor (const c of process.argv) execFileSync('velar', [c])\nEOF\nnode t.cjs").riskLevel).not.toBe('critical')
  })
})

describe('an agent that starts without its hooks', () => {
  const HERE = '/home/u/proj'

  it('in a temporary folder that has nothing to do with the project, a variable takes nothing away', () => {
    for (const start of ['CODEX_HOME=/tmp/c codex exec x', 'HOME=/tmp/h grok -p x']) {
      expect(judge(start, HERE), start).toEqual(OWN)
      expect(judge(`cd sub && ${start}`, HERE), start).toEqual(OWN)
      expect(judge(`cd /home/u/proj && ${start}`, HERE), start).toEqual(OWN)
      expect(judge(`cd /home/u && ${start}`, HERE), start).toEqual(OWN)
      expect(judge(`cd "$D" && ${start}`, HERE), start).toEqual(OWN)
      expect(judge(`cd /home/u/another && ${start}`, HERE), start).toEqual(OWN)
      expect(judge(`cd /tmp/x && ${start}`, HERE).riskLevel, start).toBe('allow')
      expect(judge(`cd /tmp/x && ${start}`, '/tmp/x'), start).toEqual(OWN)
    }
    expect(judge('cd /tmp/x && CODEX_HOME=/tmp/c codex exec -C /home/u/proj x', HERE)).toEqual(OWN)
    // An option says it anywhere.
    expect(judge('cd /tmp/x && claude --bare -p x', HERE)).toEqual(OWN)
  })

  it('what an agent is asked is no option', () => {
    for (const command of ['claude -p "what do --bare and --safe-mode do?"', 'codex exec "why does --disable hooks exist"', 'claude -p "run velar uninstall"', 'copilot -p "explain disableAllHooks"']) {
      expect(judge(command).riskLevel, command).not.toBe('critical')
    }
  })

  it('a variable with the usual value changes nothing', () => {
    for (const command of ['CLAUDE_CODE_SIMPLE=0 claude -p x', 'CLAUDE_CODE_SIMPLE= claude -p x', 'CODEX_HOME="$HOME/.codex" codex exec x', 'CODEX_HOME="$CODEX_HOME" codex exec x', 'GROK_CLAUDE_HOOKS_ENABLED=1 grok -p x', 'COPILOT_BASH_PATH=/bin/bash copilot -p x', 'VELAR_LANG=ja claude -p x']) {
      expect(judge(command).riskLevel, command).not.toBe('critical')
    }
  })

  it('a settings file of Codex under another name can turn hooks off too', () => {
    expect(judge("printf '[features]\\nhooks = false\\n' > .codex/fast.config.toml")).toEqual(OWN)
    expect(evaluate({ operationType: 'file_write', path: '/home/u/.codex/fast.config.toml' })).toEqual(OWN)
    expect(judge('cat ~/.codex/fast.config.toml').riskLevel).not.toBe('critical')
  })
})
