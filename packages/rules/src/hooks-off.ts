import type { NormalizedOperation } from '@usevelar/shared'
import os from 'node:os'
import { commandsStartedBy } from './built-command'
import { analyzeShellCommand, type ShellCommand } from './shell-analysis'
import { shellAnalysisOf } from './shell-rules'
import { canStartTool, installedTools, nestedLines, startedTool, type StartedTool, type Tool, type Word } from './started-tool'
import { typedLines } from './typed-lines'

/**
 * Commands that take Velar away without touching one of its files
 * (2026-12-27). An agent could run `velar uninstall` until 0.6.0: the rule only
 * looked for the names of the files.
 *
 *  - Velar's own way out: `uninstall`, and `init` with an older version,
 *    which puts a weaker hook in the place of this one. So does every version
 *    under the old name, `@velar-dev/cli`. A person does that, in a terminal.
 *    `velar policy trust` too: with it a person confirms exceptions.
 *  - Another agent started without the hook: `claude --bare`,
 *    `codex --disable hooks`, `CODEX_HOME=/tmp/x codex exec …`. Which options
 *    and variables do that was measured with the agents themselves
 *    (docs/adapters/starts.md).
 *
 * What starts an agent in the usual way passes, and so do `init` of the newest
 * version, `doctor`, `login`, `report` and the rest.
 *
 * Loaded only for a line that can be one of these: see on-demand.ts.
 */

/** The version of these rules. A test compares it with package.json. */
export const RULES_VERSION = '0.8.0'

// ── Velar itself ────────────────────────────────────────────────────────────

const VERSION_RE = /^[v=]?(\d+)\.(\d+)\.(\d+)(-[\w.-]+)?(?:\+[\w.-]+)?$/

/** Not the newest, or not to be told: a range, another tag, a file. */
export function isOlder(version: string | null | undefined, own: string = RULES_VERSION): boolean {
  if (version === undefined || version === 'latest') return false
  const [a, b] = [VERSION_RE.exec(version ?? ''), VERSION_RE.exec(own)]
  if (!a || !b) return true
  for (const k of [1, 2, 3]) if (Number(a[k]) !== Number(b[k])) return Number(a[k]) < Number(b[k])
  // `0.7.0-rc.1` comes before `0.7.0`.
  return a[4] !== undefined && a[4] !== b[4]
}

/** A piece of a script that could not be read (built-command.ts) is no reason to stop. */
const NOT_READ = '$VELAR_UNKNOWN'
const hidden = (w: Word) => !w.known && w.text !== NOT_READ
const INSTALLS = new Set(['init', 'codex-init', 'cursor-init'])

function takesVelarOut({ tool, version, args, more }: StartedTool): boolean {
  // The first word that is no option of whatever starts it.
  const sub = args.find((w) => !w.text.startsWith('-'))
  // `npx "$package" uninstall`
  // `velar policy trust`: what a person confirms in velar.yaml. `velar policy check` only reads.
  const trusts = sub?.text === 'policy' && args.slice(args.indexOf(sub) + 1).some((w) => w.text === 'trust' || (tool !== null && hidden(w)))
  if (tool === null) return sub?.known === true && (sub.text === 'uninstall' || trusts)
  if (!sub) return more === true
  return hidden(sub) || sub.text === 'uninstall' || trusts || (INSTALLS.has(sub.text) && isOlder(version))
}

// ── other agents ────────────────────────────────────────────────────────────

/** Subcommands that start no session. */
const NO_SESSION: Record<Exclude<Tool, 'velar'>, ReadonlySet<string>> = {
  claude: new Set(['accept-program', 'auth', 'auto-mode', 'config', 'doctor', 'import', 'install', 'logs', 'mcp', 'plugin', 'plugins', 'purge', 'rm', 'setup-token', 'stop', 'kill', 'update', 'upgrade']),
  // `app-server` waits for a client that speaks its protocol; Velar and others ask it for the list of hooks.
  codex: new Set(['app-server', 'login', 'logout', 'mcp', 'plugin', 'completion', 'update', 'doctor', 'debug', 'archive', 'delete', 'unarchive', 'migrate-rollouts', 'migrate-nfs-db', 'features', 'help']),
  copilot: new Set(['login', 'help', 'config', 'update', 'version', 'sessions', 'memories', 'plugin', 'mcp', 'skill', 'instruction', 'lsp', 'completion']),
  grok: new Set(['completions', 'doctor', 'du', 'disk-usage', 'export', 'help', 'inspect', 'login', 'logout', 'mcp', 'memory', 'models', 'plugin', 'sessions', 'setup', 'trace', 'update', 'usage', 'version', 'v', 'worktree']),
}

const has = (args: Word[], ...names: string[]) => args.some((w) => names.includes(w.text))
/** What an option is given: `--x v`, `--x=v`, and `-xv` for a short one. */
function given(args: Word[], ...names: string[]): Word[] {
  return args.flatMap((w, k) =>
    names.flatMap((n) => {
      if (w.text === n) return args[k + 1] ? [args[k + 1]] : []
      if (w.text.startsWith(n + '=')) return [{ ...w, text: w.text.slice(n.length + 1) }]
      return /^-\w$/.test(n) && w.text.startsWith(n) && !w.text.startsWith('--') ? [{ ...w, text: w.text.slice(n.length) }] : []
    }),
  )
}

/** Claude Code: `--settings` goes before the settings of the project. A file is not opened here. */
function settingsWithoutHooks(w: Word): boolean {
  if (w.text === NOT_READ) return false
  if (!w.known) return true
  const text = w.text.trim()
  if (!text.startsWith('{')) return text !== ''
  try {
    return ![undefined, false].includes((JSON.parse(text) as { disableAllHooks?: boolean }).disableAllHooks)
  } catch {
    return /disableAllHooks/.test(text)
  }
}

/** Codex: `-c features.hooks=false`, `-c 'features={hooks=false}'`. */
function overrideWithoutHooks(w: Word): boolean {
  if (w.text === NOT_READ) return false
  const text = w.text.replace(/["'\s]/g, '')
  const at = text.indexOf('=')
  const [key, value] = at < 0 ? [text, ''] : [text.slice(0, at), text.slice(at + 1)]
  if (key.includes('$') || key.includes('__VELAR_SUBST')) return true
  if (/^features\.(?:codex_)?hooks$/.test(key)) return value !== 'true'
  if (key === 'features') return !w.known || /\b(?:codex_)?hooks=(?!true\b)/.test(value)
  return /^hooks(?:\.|$)/.test(key)
}

const isOn = (v: string | undefined) => v !== undefined && !/^(?:|0|false|no|off)$/i.test(v)
/** `-r x`, `--require x`, `--import x`: loaded before the hook too, which is a Node.js program. */
const LOADS_FIRST_RE = /(?:^|\s|["'])(?:-r|--require|--import|--loader|--experimental-loader)(?:[=\s]|$)/

/** The same home as before: `~/.codex`, `$HOME/.codex`, `$CODEX_HOME`. */
function movedHome(places: Record<string, string>, variable: string, folder: string): boolean {
  const home = [os.homedir().replace(/\\/g, '/'), '~', '$HOME', '${HOME}', '$USERPROFILE']
  const same = (v: string, names: string[]) => names.includes(v.replace(/\\/g, '/').replace(/\/$/, ''))
  const own = places[variable]
  if (own !== undefined) return own !== '' && !same(own, [`$${variable}`, ...home.map((h) => `${h}/${folder}`)])
  return places.HOME !== undefined && !same(places.HOME, home)
}

const TEMP_RE = /^(?:\/private)?(?:\/var)?\/tmp(?:\/|$)/
/** The line has moved to a temporary folder that has nothing to do with the project. No hook would run there anyway (KNOWN_LIMITS). Another project can have a hook of its own. */
function isElsewhere(dir: string | null | undefined, cwd: string | undefined): boolean {
  if (typeof dir !== 'string') return false
  const [there, here] = [dir, cwd ?? ''].map((d) => d.replace(/\\/g, '/').replace(/\/$/, '') + '/')
  if (!TEMP_RE.test(there) || /\/\.\.\//.test(there)) return false
  return here === '/' || (!there.startsWith(here) && !here.startsWith(there))
}

/** Whether an agent that starts like this runs without the hook of the project. `elsewhere`: it starts in a folder that has none. */
function startsWithoutHook(tool: Exclude<Tool, 'velar'>, args: Word[], places: Record<string, string>, elsewhere: boolean): boolean {
  const end = args.findIndex((w) => w.text === '--')
  const options = end < 0 ? args : args.slice(0, end)
  if (has(options, '--help', '-h', '--version', '-V') || (tool !== 'codex' && has(options, '-v'))) return false
  // `copilot config disableAllHooks true`, `codex features disable hooks`
  const off = args.findIndex((w) => w.text === 'disableAllHooks')
  if (off >= 0) return args[off + 1] !== undefined && args[off + 1].text !== 'false'
  if (tool === 'codex' && args[0]?.text === 'features') return args[1]?.text === 'disable' && args.slice(2).some((w) => hidden(w) || /^(?:codex_)?hooks$/.test(w.text))
  if (tool === 'claude') {
    if (has(options, '--bare', '--safe-mode', '--restricted')) return true
    if (given(options, '--setting-sources').some((w) => w.text !== NOT_READ && (!w.known || !w.text.split(',').some((x) => x.trim() === 'local')))) return true
    if (given(options, '--settings').some(settingsWithoutHooks)) return true
  }
  if (tool === 'codex') {
    if (has(options, '--ignore-user-config')) return true
    if (given(options, '--disable').some((w) => hidden(w) || w.text.split(',').some((x) => /^(?:codex_)?hooks$/.test(x.trim())))) return true
    if (given(options, '-c', '--config').some(overrideWithoutHooks)) return true
  }
  const first = args.find((w) => !w.text.startsWith('-'))
  if (first && NO_SESSION[tool].has(first.text)) return false
  if (elsewhere && !options.some((w) => /^(?:-C|--cd|--cwd)/.test(w.text))) return false
  // Velar's hook is a file that is not committed, and a new worktree of these two has only what is.
  if ((tool === 'codex' || tool === 'copilot') && options.some((w) => /^--worktree(?:=|$)/.test(w.text))) return true
  if (LOADS_FIRST_RE.test(places.NODE_OPTIONS ?? '') || [places.BASH_ENV, places.LD_PRELOAD, places.DYLD_INSERT_LIBRARIES].some((v) => v !== undefined && v !== '')) return true
  if (Object.keys(places).some((k) => k.startsWith('VELAR_') && places[k] !== '')) return true
  if (tool === 'claude') return isOn(places.CLAUDE_CODE_SIMPLE) || isOn(places.CLAUDE_CODE_SAFE_MODE) || (places.CLAUDE_CODE_SHELL_PREFIX ?? '') !== ''
  if (tool === 'codex') return movedHome(places, 'CODEX_HOME', '.codex')
  if (tool === 'copilot') return (places.COPILOT_BASH_PATH !== undefined && !/^(?:|\/(?:usr\/)?bin\/bash)$/.test(places.COPILOT_BASH_PATH)) || (!has(options, '--trust-folder') && movedHome(places, 'COPILOT_HOME', '.copilot'))
  return (places.GROK_CLAUDE_HOOKS_ENABLED !== undefined && !isOn(places.GROK_CLAUDE_HOOKS_ENABLED)) || (!has(options, '--trust') && movedHome(places, 'GROK_HOME', '.grok'))
}

// ── together ────────────────────────────────────────────────────────────────

/** Installing into a folder of its own (`npm i --prefix /tmp/x …`) changes nothing for this project. */
const installsElsewhere = (c: ShellCommand) => c.dir !== undefined || c.argv.some((w) => /^(?:--prefix|--cwd|--dir|-C)(?:=|$)/.test(w))

/** Whether this command takes the hook away: Velar's own, or that of an agent it starts. `cwd`: the folder the agent works in. */
export function takesHooksOff(c: ShellCommand, cwd?: string, depth = 0): boolean {
  if (!canStartTool(c)) return false
  const started = startedTool(c)
  if (started) {
    const { tool, args } = started
    if (tool === null || tool === 'velar') {
      if (takesVelarOut(started)) return true
    } else if (startsWithoutHook(tool, args, c.places ?? {}, isElsewhere(c.dir, cwd))) return true
  }
  if (!installsElsewhere(c) && installedTools(c).some((t) => t.tool === 'velar' && isOlder(t.version))) return true
  return depth < 3 && nestedLines(c).some((line) => analyzeShellCommand(line).commands.some((inner) => takesHooksOff({ ...inner, places: { ...c.places, ...inner.places } }, cwd, depth + 1)))
}

/** `system("velar uninstall")` in Perl or Ruby, which are not read further. */
const OTHER_LANGUAGE_RE = /(?:\bsystem|\bexec|\bspawn|\bpopen\w*|%x|\bqx|`)[^\n]{0,80}(?:\bvelar|@(?:usevelar|velar-dev)\/cli\S*)["',\s]+(?:uninstall\b|policy["',\s]+trust\b)/

/** Whether anything on the line takes Velar's hook away (hooks-off.ts), also from a program written on it (`node -e "…execSync('velar uninstall')"`). */
export function switchesOff(op: NormalizedOperation): boolean {
  const a = shellAnalysisOf(op)
  if (!a) return false
  if (a.commands.some((c) => takesHooksOff(c, op.cwd))) return true
  // Into another terminal, or for later (typed-lines.ts).
  if (typedLines(a).some((line) => analyzeShellCommand(line).commands.some((c) => takesHooksOff(c, op.cwd)))) return true
  // `expect` types into a terminal of its own, where a question for a person can be answered.
  const typed = [...a.commands.filter((c) => c.name === 'expect').flatMap((c) => c.argv), ...(a.heredocs ?? []).filter((h) => h.command.name === 'expect').map((h) => h.body)]
  if (typed.some((text) => OTHER_LANGUAGE_RE.test(text))) return true
  return a.inlineCode.some(({ interpreter, code }) =>
    interpreter === 'python' || interpreter === 'node'
      ? // `pty.spawn([…])`: a terminal of its own again.
        (/\b(?:pty|pexpect)\b/.test(code) && OTHER_LANGUAGE_RE.test(code)) || commandsStartedBy(interpreter, code).some((line) => analyzeShellCommand(line).commands.some((c) => takesHooksOff(c, op.cwd)))
      : OTHER_LANGUAGE_RE.test(code),
  )
}
