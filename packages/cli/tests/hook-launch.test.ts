import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import {
  buildGuardedHookCommand,
  buildPlainHookCommand,
  buildQuietHookCommand,
  chooseHookShell,
  detectVersionManagedNode,
  findGitBash,
  parseHookCommandPaths,
  type HookShell,
} from '../src/hook-launch'
import { isVelarHookCommand } from '../src/settings-merge'

/**
 * SECURITY_HARDENING #17 (2026-12-20): a hook command that cannot start
 * (node path gone, settings read from another environment) exited 127 and
 * Claude Code ran the operation. The command now ends as exit 2 whenever the
 * hook did not answer 0, and says why.
 */

const SAFE = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' } })
const CRITICAL = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git push --force origin main' } })
const LAUNCH_FAILURE = /Velar hook could not start in this environment \(exit [^)]+\), so this operation is blocked\. Run velar init again in this environment\./
/** Node ends with 1 when it cannot load the file. On Windows that is also how a hook ends that its time limit has stopped. */
const NOT_LOADED = process.platform === 'win32' ? /If it is blocked every time, run velar init again/ : LAUNCH_FAILURE

describe('guarded command shape', () => {
  it('bash: the hook exit is kept for 0 and 2; anything else becomes 2 with a message', () => {
    const c = buildGuardedHookCommand('/n/node', '/v/index.js', 'pre-tool-use', 'bash')
    expect(c.startsWith('"/n/node" "/v/index.js" hook pre-tool-use || { c=$?; [ $c -eq 2 ] || if [ $c -eq ')).toBe(true)
    expect(c.endsWith('" >&2; fi; exit 2; }')).toBe(true)
    expect(c).not.toContain('`') // no command substitution inside the double-quoted message
  })

  it('powershell: call operator, $LASTEXITCODE, exit 2 unless 0', () => {
    const c = buildGuardedHookCommand('C:\\n\\node.exe', 'C:\\v\\index.js', 'pre-tool-use', 'powershell')
    expect(c.startsWith('& "C:\\n\\node.exe" "C:\\v\\index.js" hook pre-tool-use; $c = $LASTEXITCODE; if ($c -eq 0) { exit 0 }')).toBe(true)
    expect(c.endsWith('exit 2')).toBe(true)
  })

  it('a hook that the time limit has ended is told apart, in both shells and on both kinds of system', () => {
    const deny = (reason: string) => JSON.stringify({ reason })
    const reasons = (c: string) => [...c.matchAll(/'(\{"reason".*?\})'/g)].map((m) => JSON.parse(m[1]).reason)
    for (const [form, platform, code] of [['bash', 'linux', '137'], ['bash', 'win32', '1'], ['powershell', 'win32', '1']] as const) {
      const c = buildGuardedHookCommand('/n', '/v', 'pre-tool-use', form, deny, platform)
      expect(c).toContain(`$c -eq ${code}`)
      const [time, start] = reasons(c)
      expect(time).toContain('危険だからではなく、判定が間に合いませんでした。同じ操作をもう一度試してください。')
      expect(time).toContain('Not because it is dangerous: the check did not finish in time. Try the same operation again.')
      expect(start).toContain('could not start')
      // The JSON is ASCII: PowerShell writes in the code page of the console.
      expect(c.match(/\{"reason".*?\}/g)!.join('')).toMatch(/^[\x20-\x7e]+$/)
    }
  })

  it('every form is still recognised as the Velar PreToolUse hook (upgrade, uninstall, doctor)', () => {
    for (const shell of ['bash', 'powershell'] as HookShell[]) {
      expect(isVelarHookCommand(buildGuardedHookCommand('/n', '/v', 'pre-tool-use', shell))).toBe(true)
      expect(isVelarHookCommand(buildPlainHookCommand('/n', '/v', 'post-tool-use', shell))).toBe(false)
    }
    expect(isVelarHookCommand('"/n" "/v" hook pre-tool-use')).toBe(true) // 0.4.x
    expect(isVelarHookCommand('"/n" "/v" hook codex-pre-tool-use')).toBe(false)
  })

  it('parses the node and CLI paths back out of every form', () => {
    for (const shell of ['bash', 'powershell'] as HookShell[]) {
      expect(parseHookCommandPaths(buildGuardedHookCommand('C:\\Program Files\\nodejs\\node.exe', 'C:\\v x\\index.js', 'pre-tool-use', shell))).toEqual({
        executable: 'C:\\Program Files\\nodejs\\node.exe',
        entryPath: 'C:\\v x\\index.js',
      })
    }
  })
})

describe('shell choice and node location', () => {
  it('PowerShell only on Windows without Git Bash', () => {
    expect(chooseHookShell('linux', null)).toBe('bash')
    expect(chooseHookShell('darwin', null)).toBe('bash')
    expect(chooseHookShell('win32', 'C:\\Program Files\\Git\\bin\\bash.exe')).toBe('bash')
    expect(chooseHookShell('win32', null)).toBe('powershell')
  })

  it('finds Git Bash from CLAUDE_CODE_GIT_BASH_PATH, from git.exe on PATH, or the default folder', () => {
    const has = (set: string[]) => (p: string) => set.includes(path.win32.normalize(p))
    expect(findGitBash({ CLAUDE_CODE_GIT_BASH_PATH: 'D:\\g\\bash.exe' }, has(['D:\\g\\bash.exe']))).toBe('D:\\g\\bash.exe')
    expect(findGitBash({ PATH: 'C:\\x;D:\\Git\\cmd' }, has(['D:\\Git\\cmd\\git.exe', 'D:\\Git\\bin\\bash.exe']))).toBe('D:\\Git\\bin\\bash.exe')
    expect(findGitBash({ PATH: 'D:\\Git\\mingw64\\bin' }, has(['D:\\Git\\mingw64\\bin\\git.exe', 'D:\\Git\\bin\\bash.exe']))).toBe('D:\\Git\\bin\\bash.exe')
    expect(findGitBash({ PATH: '', ProgramFiles: 'C:\\Program Files' }, has(['C:\\Program Files\\Git\\bin\\bash.exe']))).toBe('C:\\Program Files\\Git\\bin\\bash.exe')
    expect(findGitBash({ PATH: 'C:\\x' }, () => false)).toBeNull()
  })

  it('detects node under a version manager', () => {
    expect(detectVersionManagedNode('/home/u/.nvm/versions/node/v24.24.0/bin/node')).toBe('nvm')
    expect(detectVersionManagedNode('C:\\Users\\u\\AppData\\Local\\nvm\\v20.11.0\\node.exe')).toBe('nvm-windows')
    expect(detectVersionManagedNode('/home/u/.local/share/fnm/node-versions/v22/installation/bin/node')).toBe('fnm')
    expect(detectVersionManagedNode('/run/user/1000/fnm_multishells/123_456/bin/node')).toBe('fnm')
    expect(detectVersionManagedNode('/home/u/.volta/tools/image/node/22.1.0/bin/node')).toBe('volta')
    expect(detectVersionManagedNode('/home/u/.asdf/installs/nodejs/22.1.0/bin/node')).toBe('asdf')
    expect(detectVersionManagedNode('/home/u/.local/share/mise/installs/node/22/bin/node')).toBe('mise')
    expect(detectVersionManagedNode('/usr/bin/node')).toBeNull()
    expect(detectVersionManagedNode('C:\\Program Files\\nodejs\\node.exe')).toBeNull()
    expect(detectVersionManagedNode('/opt/homebrew/bin/node')).toBeNull()
  })
})

// The command run through real shells, the way Claude Code runs a hook
// (`bash -c` / `sh -c` / `powershell -Command`), against the built CLI.
const dist = path.resolve(__dirname, '../dist/index.js')

interface ShellUnderTest {
  name: string
  form: HookShell
  run: (command: string) => [string, string[]]
}

function shellsHere(): ShellUnderTest[] {
  const out: ShellUnderTest[] = []
  if (process.platform === 'win32') {
    const gitBash = findGitBash()
    if (gitBash) out.push({ name: 'Git Bash', form: 'bash', run: (c) => [gitBash, ['-c', c]] })
    for (const ps of ['pwsh', 'powershell']) {
      if (spawnSync(ps, ['-NoProfile', '-Command', 'exit 0']).status === 0) {
        out.push({ name: ps, form: 'powershell', run: (c) => [ps, ['-NoProfile', '-NonInteractive', '-Command', c]] })
      }
    }
  } else {
    out.push({ name: 'sh', form: 'bash', run: (c) => ['/bin/sh', ['-c', c]] })
    if (fs.existsSync('/bin/bash')) out.push({ name: 'bash', form: 'bash', run: (c) => ['/bin/bash', ['-c', c]] })
  }
  return out
}

/** A node path from the OTHER environment — what a settings file written there points at. */
const foreignNode =
  process.platform === 'win32'
    ? '/home/u/.nvm/versions/node/v24.24.0/bin/node' // WSL-written settings opened by Windows Claude Code (Git Bash)
    : 'C:\\Program Files\\nodejs\\node.exe' // Windows-written settings read on Linux/WSL

describe.skipIf(!fs.existsSync(dist))('guarded command through real shells (dist)', () => {
  const shells = shellsHere()
  if (shells.length === 0) console.warn('[hook-launch] SKIPPED: no shell found to run the hook command through')

  function launch(sh: ShellUnderTest, executable: string, entry: string, input: string) {
    const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-launch-'))
    try {
      const [file, args] = sh.run(buildGuardedHookCommand(executable, entry, 'pre-tool-use', sh.form))
      return spawnSync(file, args, {
        input,
        cwd: proj,
        encoding: 'utf8',
        timeout: 30_000,
        env: { ...process.env, HOME: proj, USERPROFILE: proj, MSYS_NO_PATHCONV: '1' },
      })
    } finally {
      fs.rmSync(proj, { recursive: true, force: true })
    }
  }

  for (const sh of shells) {
    describe(sh.name, () => {
      it('a working hook: allow stays 0, with no launch message', () => {
        const r = launch(sh, process.execPath, dist, SAFE)
        expect(r.status, r.stderr).toBe(0)
        expect(r.stderr).not.toMatch(LAUNCH_FAILURE)
      })

      it("a working hook: deny stays 2, with Velar's own message and no launch message", () => {
        const r = launch(sh, process.execPath, dist, CRITICAL)
        expect(r.status, r.stderr).toBe(2)
        expect(r.stderr).toMatch(/Velar blocked this operation/)
        expect(r.stderr).not.toMatch(LAUNCH_FAILURE)
      })

      it('node path does not exist (e.g. nvm switched versions) → 2 with the launch message', () => {
        const r = launch(sh, path.join(os.tmpdir(), 'velar-no-such-dir', 'v0.0.0', 'bin', process.platform === 'win32' ? 'node.exe' : 'node'), dist, SAFE)
        expect(r.status, r.stderr).toBe(2)
        expect(r.stderr).toMatch(LAUNCH_FAILURE)
      })

      it('node path from the other environment (Windows <-> WSL) → 2 with the launch message, even for a safe operation', () => {
        const r = launch(sh, foreignNode, dist, SAFE)
        expect(r.status, r.stderr).toBe(2)
        expect(r.stderr).toMatch(LAUNCH_FAILURE)
      })

      it('CLI path does not exist (node runs, exits 1) → 2 with the launch message', () => {
        const r = launch(sh, process.execPath, path.join(os.tmpdir(), 'velar-no-such-dir', 'index.js'), SAFE)
        expect(r.status, r.stderr).toBe(2)
        expect(r.stderr).toMatch(NOT_LOADED)
      })

      it('the hook at the end of a reply: Velar is gone, and nothing is said about it', () => {
        const [file, args] = sh.run(buildQuietHookCommand(process.execPath, path.join(os.tmpdir(), 'velar-no-such-dir', 'index.js'), 'turn-end', sh.form))
        const r = spawnSync(file, args, { input: '{}', encoding: 'utf8', timeout: 30_000 })
        expect([r.status, r.stdout, r.stderr]).toEqual([0, '', ''])
      })
    })
  }
})
