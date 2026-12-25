import fs from 'node:fs'
import path from 'node:path'
import { spawn, spawnSync, type ChildProcess, type SpawnOptions, type SpawnSyncOptions, type SpawnSyncReturns } from 'node:child_process'

/**
 * The only sanctioned way for the CLI to launch an external *command by name*
 * (e.g. `claude`, `cursor-agent`). Never uses `shell: true`.
 *
 * Why: with `shell: true`, Node concatenates the args into one string that
 * cmd.exe / sh re-parse, so `&`, `|`, `%VAR%`, `!x!`, `$()` inside an argument
 * become shell syntax (command injection), and Node ≥ 24 emits DEP0190 for it.
 * tests/no-shell-spawn.test.ts fails the build if `shell:` reappears.
 *
 * POSIX: plain `spawnSync(cmd, args)` — execvp resolves PATH, no shell.
 *
 * Windows: CreateProcess cannot run `.cmd`/`.ps1` directly, and Node refuses to
 * spawn `.bat`/`.cmd` without a shell (CVE-2024-27980 "BatBadBut"). So we
 * resolve the command on PATH ourselves and pick a launch that keeps every
 * argument out of cmd.exe:
 *   1. `.exe` / `.com`                 → spawned directly.
 *   2. `.cmd` that is an npm cmd-shim  → we read the shim and spawn its real
 *      target (`…\claude.exe`, or `node …\cli.js`) directly; the shim only
 *      ever forwards `%*`, so skipping it changes nothing but removes cmd.exe.
 *   3. `.ps1`                          → `powershell.exe -File <script> args…`.
 *      With `-File` each argv entry reaches the script as a literal string
 *      (no PowerShell or cmd parsing). Windows PowerShell 5.1 then re-quotes
 *      `$args` when the script calls a native exe and mangles embedded `"`,
 *      empty strings and trailing `\`, so such args are refused, not guessed.
 *   4. any other `.cmd` / `.bat`        → refused. cmd.exe re-parses `%*`
 *      (and `!` under delayed expansion) and no escaping is reliable there.
 * The current directory is deliberately NOT searched (unlike cmd.exe), so a
 * planted `claude.cmd` in an untrusted repo is never picked up.
 */

export type SpawnFn = (command: string, args: string[], options: SpawnSyncOptions) => SpawnSyncReturns<Buffer | string>

export type LaunchPlan =
  | { ok: true; file: string; args: string[]; via: 'direct' | 'npm-shim' | 'powershell-file' }
  | { ok: false; code: 'ENOENT' | 'EUNSAFE_LAUNCH'; message: string }

const DIRECT_EXTS = ['.exe', '.com']

function envPath(env: NodeJS.ProcessEnv): string {
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH')
  return key ? (env[key] ?? '') : ''
}

function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile()
  } catch {
    return false
  }
}

/**
 * The shim's target is written with backslashes ("%dp0%\node_modules\…"). Split on
 * them so the path is built the same on every OS — path.join on Linux/macOS does
 * not treat "\\" as a separator (found by the ubuntu CI, 2026-12-03).
 */
function shimTarget(dir: string, rel: string): string {
  return path.join(dir, ...rel.split(/[\\/]+/).filter(Boolean))
}

/** Returns the npm cmd-shim's real launch, or null if this .cmd is not one we recognize. */
export function readNpmCmdShim(cmdPath: string, args: string[]): { file: string; args: string[] } | null {
  let text: string
  try {
    text = fs.readFileSync(cmdPath, 'utf8')
  } catch {
    return null
  }
  const dir = path.dirname(cmdPath)
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => /%\*\s*$/.test(l))
  if (lines.length !== 1) return null
  const line = lines[0]!
  // "%dp0%\node_modules\pkg\bin\tool.exe"   %*
  const exe = /^"%dp0%\\([^"%]+\.exe)"\s+%\*$/i.exec(line)
  if (exe) {
    const target = shimTarget(dir, exe[1]!)
    return isFile(target) ? { file: target, args } : null
  }
  // "%_prog%"  "%dp0%\node_modules\pkg\cli.js" %*      (also the endLocal/& form)
  const js = /"%_prog%"\s+"%dp0%\\([^"%]+\.[cm]?js)"\s+%\*$/i.exec(line)
  if (js) {
    const target = shimTarget(dir, js[1]!)
    if (!isFile(target)) return null
    const localNode = path.join(dir, 'node.exe')
    return { file: isFile(localNode) ? localNode : process.execPath, args: [target, ...args] }
  }
  return null
}

/** Why an argument cannot be forwarded losslessly through powershell.exe -File → native exe. */
export function ps1UnsafeArgReason(arg: string): string | null {
  if (arg === '') return 'empty argument'
  if (arg.includes('"')) return 'contains a double quote'
  if (/[\0\r\n]/.test(arg)) return 'contains a control character'
  if (/\s/.test(arg) && arg.endsWith('\\')) return 'contains whitespace and ends with a backslash'
  return null
}

function powershellExe(env: NodeJS.ProcessEnv): string {
  const root = env.SystemRoot ?? env.SYSTEMROOT ?? 'C:\\Windows'
  return path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

function planForFile(found: string, args: string[], env: NodeJS.ProcessEnv): LaunchPlan {
  const ext = path.extname(found).toLowerCase()
  if (DIRECT_EXTS.includes(ext)) return { ok: true, file: found, args, via: 'direct' }
  if (ext === '.cmd' || ext === '.bat') {
    const shim = readNpmCmdShim(found, args)
    if (shim) return { ok: true, ...shim, via: 'npm-shim' }
    const ps1 = found.slice(0, -ext.length) + '.ps1'
    if (isFile(ps1)) return planForFile(ps1, args, env)
    return { ok: false, code: 'EUNSAFE_LAUNCH', message: `${found} is a batch file that is not an npm shim; refusing to pass arguments through cmd.exe.` }
  }
  if (ext === '.ps1') {
    for (const a of args) {
      const why = ps1UnsafeArgReason(a)
      if (why) return { ok: false, code: 'EUNSAFE_LAUNCH', message: `cannot pass an argument (${why}) safely to ${path.basename(found)} via PowerShell.` }
    }
    return { ok: true, file: powershellExe(env), args: ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', found, ...args], via: 'powershell-file' }
  }
  return { ok: false, code: 'EUNSAFE_LAUNCH', message: `${found} is not an executable Velar knows how to launch safely.` }
}

/** Windows-only resolution (exported for tests; runs on any OS because it only touches the given PATH). */
export function planWindowsLaunch(command: string, args: string[], env: NodeJS.ProcessEnv = process.env): LaunchPlan {
  const exts = ['.exe', '.com', '.cmd', '.bat', '.ps1']
  const pick = (base: string): string | null => {
    if (path.extname(base) && isFile(base)) return base
    for (const e of exts) if (isFile(base + e)) return base + e
    return null
  }
  if (path.isAbsolute(command) || /[\\/]/.test(command)) {
    const found = pick(path.resolve(command))
    return found ? planForFile(found, args, env) : { ok: false, code: 'ENOENT', message: `${command} not found` }
  }
  for (const dir of envPath(env).split(';')) {
    if (!dir.trim()) continue
    const found = pick(path.join(dir.trim().replace(/^"|"$/g, ''), command))
    if (found) return planForFile(found, args, env)
  }
  return { ok: false, code: 'ENOENT', message: `${command} not found on PATH` }
}

function failed(code: string, message: string, encoding: SpawnSyncOptions['encoding']): SpawnSyncReturns<Buffer | string> {
  const empty = encoding && encoding !== 'buffer' ? '' : Buffer.alloc(0)
  return { pid: 0, output: [null, empty, empty], stdout: empty, stderr: empty, status: null, signal: null, error: Object.assign(new Error(message), { code }) }
}

/** The same for a program Velar talks to while it runs. null = cannot be launched safely, or not found (Windows). */
export function spawnCommand(command: string, args: string[], options: SpawnOptions): ChildProcess | null {
  const opts: SpawnOptions = { ...options, shell: false }
  if (process.platform !== 'win32') return spawn(command, args, opts)
  const plan = planWindowsLaunch(command, args, options.env ?? process.env)
  return plan.ok ? spawn(plan.file, plan.args, { ...opts, windowsHide: options.windowsHide ?? true }) : null
}

/** spawnSync a command by name with args as an array, never through a shell. */
export const spawnCommandSync: SpawnFn = (command, args, options) => {
  const opts: SpawnSyncOptions = { ...options, shell: false }
  if (process.platform !== 'win32') return spawnSync(command, args, opts)
  const plan = planWindowsLaunch(command, args, options.env ?? process.env)
  if (!plan.ok) return failed(plan.code, plan.message, options.encoding)
  return spawnSync(plan.file, plan.args, { ...opts, windowsHide: options.windowsHide ?? true })
}
