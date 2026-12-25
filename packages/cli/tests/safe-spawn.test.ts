import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { planWindowsLaunch, ps1UnsafeArgReason, spawnCommandSync } from '../src/safe-spawn'

let bin: string
let other: string
beforeEach(() => {
  bin = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-safe-spawn-bin-'))
  other = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-safe-spawn-other-'))
})
afterEach(() => {
  for (const d of [bin, other]) fs.rmSync(d, { recursive: true, force: true })
})

/** process.env minus every PATH-cased key, with PATH set to `dir` only. */
const withPath = (dir: string): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PATH')),
  Path: dir,
})
const env = (...dirs: string[]) => ({ Path: dirs.join(';'), SystemRoot: 'C:\\Windows' })
const NPM_EXE_SHIM = '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n"%dp0%\\node_modules\\tool\\bin\\tool.exe"   %*\r\n'
const NPM_JS_SHIM =
  '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\tool\\cli.js" %*\r\n'

describe('planWindowsLaunch', () => {
  it('spawns .exe directly', () => {
    fs.writeFileSync(path.join(bin, 'tool.exe'), '')
    expect(planWindowsLaunch('tool', ['a&b'], env(bin))).toEqual({ ok: true, file: path.join(bin, 'tool.exe'), args: ['a&b'], via: 'direct' })
  })

  it('follows an npm .cmd shim to its real .exe target (no cmd.exe)', () => {
    fs.writeFileSync(path.join(bin, 'tool.cmd'), NPM_EXE_SHIM)
    const target = path.join(bin, 'node_modules', 'tool', 'bin', 'tool.exe')
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, '')
    expect(planWindowsLaunch('tool', ['%PATH%', '!x!'], env(bin))).toEqual({ ok: true, file: target, args: ['%PATH%', '!x!'], via: 'npm-shim' })
  })

  it('follows an npm .cmd shim for a node script', () => {
    fs.writeFileSync(path.join(bin, 'tool.cmd'), NPM_JS_SHIM)
    const target = path.join(bin, 'node_modules', 'tool', 'cli.js')
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, '')
    const plan = planWindowsLaunch('tool', ['x'], env(bin))
    expect(plan).toMatchObject({ ok: true, args: [target, 'x'], via: 'npm-shim' })
  })

  it('falls back from a non-npm .cmd to its sibling .ps1 via powershell -File', () => {
    fs.writeFileSync(path.join(bin, 'agent.cmd'), '@echo off\r\npowershell -File "%~dp0agent.ps1" %*\r\n')
    fs.writeFileSync(path.join(bin, 'agent.ps1'), '')
    const plan = planWindowsLaunch('agent', ['-p', 'cat .env (now)'], env(bin))
    expect(plan).toMatchObject({ ok: true, via: 'powershell-file' })
    if (plan.ok) expect(plan.args.slice(-4)).toEqual(['-File', path.join(bin, 'agent.ps1'), '-p', 'cat .env (now)'])
  })

  it('refuses a non-npm .cmd with no .ps1 (would need cmd.exe)', () => {
    fs.writeFileSync(path.join(bin, 'agent.cmd'), '@echo off\r\nfoo.exe %*\r\n')
    expect(planWindowsLaunch('agent', ['x'], env(bin))).toMatchObject({ ok: false, code: 'EUNSAFE_LAUNCH' })
  })

  it('refuses .ps1 args PowerShell 5.1 cannot forward losslessly', () => {
    fs.writeFileSync(path.join(bin, 'agent.ps1'), '')
    for (const bad of ['', 'say "hi"', 'a\nb', 'C:\\dir with space\\']) {
      expect(planWindowsLaunch('agent', [bad], env(bin))).toMatchObject({ ok: false, code: 'EUNSAFE_LAUNCH' })
      expect(ps1UnsafeArgReason(bad)).toBeTruthy()
    }
  })

  it('honours PATH order and never searches the current directory', () => {
    fs.writeFileSync(path.join(other, 'tool.exe'), '')
    fs.writeFileSync(path.join(bin, 'tool.exe'), '')
    expect(planWindowsLaunch('tool', [], env(other, bin))).toMatchObject({ file: path.join(other, 'tool.exe') })
    expect(planWindowsLaunch('definitely-not-on-path-velar', [], env(bin))).toMatchObject({ ok: false, code: 'ENOENT' })
  })
})

describe.runIf(process.platform === 'win32')('spawnCommandSync on Windows — arguments arrive literally', () => {
  const TRICKY = ['a & echo PWNED', '%PATH%', '!PATH!', 'x|y', '(paren)', "it's", 'caret^', 'semi;colon', 'spaces in arg', '$(whoami)']
  const echoJs = () => {
    const js = path.join(bin, 'echo.js')
    fs.writeFileSync(js, 'process.stdout.write(JSON.stringify(process.argv.slice(2)))')
    return js
  }

  it('through an npm .cmd shim (node script)', () => {
    const js = echoJs()
    fs.mkdirSync(path.join(bin, 'node_modules', 'tool'), { recursive: true })
    fs.copyFileSync(js, path.join(bin, 'node_modules', 'tool', 'cli.js'))
    fs.writeFileSync(path.join(bin, 'tool.cmd'), NPM_JS_SHIM)
    const res = spawnCommandSync('tool', TRICKY, { encoding: 'utf8', env: withPath(bin) })
    expect(res.error).toBeUndefined()
    expect(JSON.parse(String(res.stdout))).toEqual(TRICKY)
  })

  it('through a .ps1 launched with powershell -File', () => {
    const js = echoJs()
    fs.writeFileSync(path.join(bin, 'agent.ps1'), `& '${process.execPath}' '${js}' $args\r\nexit $LASTEXITCODE\r\n`)
    const res = spawnCommandSync('agent', TRICKY, { encoding: 'utf8', env: withPath(bin), timeout: 30_000 })
    expect(res.error).toBeUndefined()
    expect(JSON.parse(String(res.stdout))).toEqual(TRICKY)
  })

  it('returns ENOENT (not a throw) when the command is missing', () => {
    const res = spawnCommandSync('definitely-not-on-path-velar', [], { encoding: 'utf8', env: { Path: bin } })
    expect((res.error as NodeJS.ErrnoException).code).toBe('ENOENT')
  })
})
