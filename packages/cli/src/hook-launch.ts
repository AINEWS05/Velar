import fs from 'node:fs'
import path from 'node:path'
import { codexDenyJson } from './codex-deny'
import { TIME_UP_MESSAGE } from './hook-time-limit'
import { searchFolders, surroundings } from './program-search'

/**
 * Launch guard for the Claude Code PreToolUse hook (SECURITY_HARDENING #17,
 * 2026-12-20).
 *
 * The fail-closed exit code of hook-fail-closed.ts only exists once Velar's
 * process is running. When the hook command itself cannot start — the node
 * path recorded by `velar init` is gone (nvm switched versions), or the
 * settings file is read in another environment (Windows Claude Code opening a
 * WSL folder runs the WSL path through Git Bash) — the shell exits 127 and
 * Claude Code treats that as a non-blocking error: the tool call ran.
 *
 * Two layers, so it holds on every Claude Code version:
 *  1. `onFailure: "block"` on the handler (Claude Code v2.1.295+, per
 *     https://code.claude.com/docs/en/hooks, checked 2026-12-20).
 *  2. The command itself turns any exit other than 0 into 2, and prints a
 *     message when the hook did not decide (anything but 0 or 2). The hook
 *     only ever exits 0 or 2 (#16), so an allow is never turned into a deny
 *     and a deny keeps Velar's own message.
 */

export type HookShell = 'bash' | 'powershell'

/** Shown when the hook did not run at all. `code`: a shell expression for the exit code. The JSON for the agents that read stdout is fixed text and has none. */
export function hookLaunchFailureMessage(code?: string): string {
  return (
    `Velar hook could not start in this environment${code === undefined ? '' : ` (exit ${code})`}, so this operation is blocked. ` +
    'Run velar init again in this environment. / ' +
    'Velar のフックがこの環境で起動できないため、この操作を止めました。この環境で velar init をやり直してください。'
  )
}

/**
 * How the shell sees a hook that its own time limit has ended (END_AFTER_MS in
 * hook-time-limit.ts): SIGKILL is 137. Windows has no signals and says 1, as
 * for a file that Node cannot load, so there the message names both ways on.
 */
const endedByLimit = (platform: NodeJS.Platform): { code: number; message: string } =>
  platform === 'win32'
    ? { code: 1, message: `${TIME_UP_MESSAGE} (If it is blocked every time, run velar init again. / 毎回止まる時は、velar init をやり直してください。)` }
    : { code: 137, message: TIME_UP_MESSAGE }

/** JSON as ASCII and without `'`: it stands in the quotes of a shell, and PowerShell writes other characters in the code page of the console. */
function fixedJson(json: string): string {
  const ascii = json.replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
  if (ascii.includes("'")) throw new Error('deny JSON must not contain a single quote')
  return ascii
}

/** Tells why the hook did not decide; the exit code is in `$c`. `denyJson`: also on stdout, in the form of the agent. */
function sayWhy(form: HookShell, platform: NodeJS.Platform, denyJson?: (reason: string) => string): string {
  const limit = endedByLimit(platform)
  if (form === 'powershell') {
    const say = (reason: string, text: string) => `${denyJson ? `[Console]::Out.WriteLine('${fixedJson(denyJson(reason))}'); ` : ''}[Console]::Error.WriteLine('${text}')`
    return `if ($c -eq ${limit.code}) { ${say(limit.message, limit.message)} } else { ${say(hookLaunchFailureMessage(), hookLaunchFailureMessage("' + $c + '"))} }`
  }
  const say = (reason: string, text: string) => `${denyJson ? `printf '%s\\n' '${fixedJson(denyJson(reason))}'; ` : ''}echo "${text}" >&2`
  return `if [ $c -eq ${limit.code} ]; then ${say(limit.message, limit.message)}; else ${say(hookLaunchFailureMessage(), hookLaunchFailureMessage('$c'))}; fi`
}

/** Double-quoted for bash/sh and PowerShell alike (the paths Velar writes never contain `"` on Windows; POSIX escapes it). */
export function quoteForShell(value: string): string {
  return `"${value.replace(/"/g, '\\"')}"`
}

/**
 * The guarded command string. bash/sh (Linux, macOS, Git Bash on Windows):
 *   "<node>" "<cli>" hook pre-tool-use || { c=$?; [ $c -eq 2 ] || <why>; exit 2; }
 * PowerShell (Windows without Git Bash; `&` is required to call a quoted path):
 *   & "<node>" "<cli>" hook pre-tool-use; $c = $LASTEXITCODE; if ($c -eq 0) { exit 0 }; …; exit 2
 * In PowerShell a command that cannot be found leaves $LASTEXITCODE unset,
 * which is not 0, so it also ends as 2.
 * `denyJson`: how the agent wants a refusal on stdout, for one that does not
 * show stderr to the model (Copilot CLI).
 */
export function buildGuardedHookCommand(
  executable: string,
  entryPath: string,
  subcommand: string,
  form: HookShell,
  denyJson?: (reason: string) => string,
  platform: NodeJS.Platform = process.platform,
): string {
  const call = `${quoteForShell(executable)} ${quoteForShell(entryPath)} hook ${subcommand}`
  const why = sayWhy(form, platform, denyJson)
  if (form === 'powershell') return `& ${call}; $c = $LASTEXITCODE; if ($c -eq 0) { exit 0 }; if ($null -eq $c) { $c = 'none' }; if ($c -ne 2) { ${why} }; exit 2`
  return `${call} || { c=$?; [ $c -eq 2 ] || ${why}; exit 2; }`
}

/**
 * Codex's launch guard. Codex runs a call when its hook fails (non-zero other
 * than 2, or cannot start — measured on Linux with Codex 0.179.0, 2026-12-20),
 * and Codex takes Velar's deny as JSON on stdout + exit 0 (codex-deny.ts). So
 * when Velar did not answer 0, the shell prints the same JSON deny and exits 0:
 *   "<node>" "<cli>" hook codex-pre-tool-use || { c=$?; <why>; exit 0; }
 * Velar itself exits 0 for allow and for a deny it wrote, so its own output
 * passes through untouched.
 *
 * On Windows Codex gives the line to PowerShell: `pwsh.exe -NoProfile -Command`,
 * or Windows PowerShell when there is no `pwsh` (measured 2026-12-29 with
 * 0.144.6, 0.173.0, 0.178.0, 0.179.0 and 0.180.0). There a line that begins
 * with a quoted path is a text and no call. Up to 0.7.0 Velar wrote just that:
 * the hook never started, and with `onFailure: "block"` every operation was
 * blocked.
 */
export function buildCodexGuardedHookCommand(executable: string, entryPath: string, form: HookShell = 'bash'): string {
  const call = `${quoteForShell(executable)} ${quoteForShell(entryPath)} hook codex-pre-tool-use`
  if (form === 'powershell') return `& ${call}; $c = $LASTEXITCODE; if ($c -ne 0) { if ($null -eq $c) { $c = 'none' }; ${sayWhy(form, 'win32', codexDenyJson)} }; exit 0`
  return `${call} || { c=$?; ${sayWhy(form, 'linux', codexDenyJson)}; exit 0; }`
}

/** The unguarded call, for hooks whose failure must not stop work (PostToolUse). */
export function buildPlainHookCommand(executable: string, entryPath: string, subcommand: string, form: HookShell): string {
  const call = `${quoteForShell(executable)} ${quoteForShell(entryPath)} hook ${subcommand}`
  return form === 'powershell' ? `& ${call}` : call
}

/**
 * For a hook that must not even be noticed when it cannot start: every end is
 * exit code 0, and stderr goes nowhere. At the end of a reply 2 makes the agent
 * go on, and others are shown as an error (docs/design/turn-end.md). When
 * Velar's file is gone, Node writes a page about it; the hook itself writes
 * nothing there.
 */
export function buildQuietHookCommand(executable: string, entryPath: string, subcommand: string, form: HookShell): string {
  return buildPlainHookCommand(executable, entryPath, subcommand, form) + (form === 'powershell' ? ' 2>$null; exit 0' : ' 2>/dev/null || exit 0')
}

/**
 * Which shell Claude Code will use for a command hook. Per the docs' `shell`
 * field: "bash" (Git Bash on Windows, sh on macOS/Linux) by default, "powershell"
 * on Windows when Git Bash isn't installed. Velar writes `shell` explicitly on
 * Windows so the command's syntax and the shell always agree.
 */
export function chooseHookShell(platform: NodeJS.Platform, gitBashPath: string | null): HookShell {
  return platform === 'win32' && !gitBashPath ? 'powershell' : 'bash'
}

/** Git Bash as Claude Code looks for it: CLAUDE_CODE_GIT_BASH_PATH, then the Git install next to git.exe on PATH, then the default install folders. Never one of the project (program-search.ts). */
export function findGitBash(env: NodeJS.ProcessEnv = process.env, exists: (p: string) => boolean = fs.existsSync): string | null {
  const explicit = env.CLAUDE_CODE_GIT_BASH_PATH
  if (explicit && exists(explicit)) return explicit
  const candidates: string[] = []
  for (const dir of searchFolders({ env, platform: 'win32' })) {
    if (!exists(path.win32.join(dir, 'git.exe'))) continue
    // <Git>\cmd\git.exe, <Git>\bin\git.exe, <Git>\mingw64\bin\git.exe
    candidates.push(path.win32.join(dir, '..', 'bin', 'bash.exe'), path.win32.join(dir, '..', '..', 'bin', 'bash.exe'))
  }
  for (const base of [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA && path.win32.join(env.LOCALAPPDATA, 'Programs')]) {
    if (base) candidates.push(path.win32.join(base, 'Git', 'bin', 'bash.exe'))
  }
  const { isOfProject } = surroundings({ env, platform: 'win32' })
  return candidates.find((c) => exists(c) && !isOfProject(c)) ?? null
}

const VERSION_MANAGERS: { name: string; pattern: RegExp }[] = [
  { name: 'nvm', pattern: /[\\/]\.nvm[\\/]versions[\\/]/i },
  { name: 'nvm-windows', pattern: /[\\/](nvm|nvm4w)[\\/]v?\d+\.\d+\.\d+[\\/]/i },
  { name: 'fnm', pattern: /[\\/](fnm|\.fnm)[\\/]|fnm_multishells/i },
  { name: 'volta', pattern: /[\\/]\.?volta[\\/]tools[\\/]image[\\/]node[\\/]/i },
  { name: 'asdf', pattern: /[\\/]\.asdf[\\/]installs[\\/]nodejs[\\/]/i },
  { name: 'mise', pattern: /[\\/]mise[\\/]installs[\\/]node[\\/]/i },
  { name: 'nodenv', pattern: /[\\/]\.nodenv[\\/]versions[\\/]/i },
  { name: 'n', pattern: /[\\/]n[\\/]versions[\\/]node[\\/]/i },
  { name: 'nodist', pattern: /[\\/]nodist[\\/]v(-x64)?[\\/]/i },
]

/** The version manager whose folder holds this node, or null. Its path disappears when the version changes or is removed. */
export function detectVersionManagedNode(execPath: string): string | null {
  return VERSION_MANAGERS.find((m) => m.pattern.test(execPath))?.name ?? null
}

/** The node and CLI paths a Velar hook command runs: its first two double-quoted strings. */
export function parseHookCommandPaths(command: string): { executable: string; entryPath: string } | null {
  const quoted = [...command.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1].replace(/\\"/g, '"'))
  if (quoted.length < 2) return null
  return { executable: quoted[0], entryPath: quoted[1] }
}

/** True when the path exists and (on POSIX) is executable by this user. */
export function isRunnableFile(p: string, platform: NodeJS.Platform = process.platform): boolean {
  try {
    if (!fs.statSync(p).isFile()) return false
    if (platform !== 'win32') fs.accessSync(p, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}
