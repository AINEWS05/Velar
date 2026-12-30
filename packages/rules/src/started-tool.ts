import { dataWords } from './listing'
import { commandBasename, type ShellCommand } from './shell-analysis'

/**
 * Which tool a command starts, also through a package runner (2026-12-27):
 * `npx -y @usevelar/cli@0.3.0 init`, `pnpm dlx --package=… velar …`,
 * `yarn dlx`, `bunx`, `node …/@usevelar/cli/dist/index.js`,
 * `gh copilot -- …`, `velar run claude …`.
 *
 * Only Velar itself and the four agents it works in are looked for
 * (hooks-off.ts decides what is stopped). A program this does not know is no
 * tool, and a reason to stop only when the line hides its name.
 */

export type Tool = 'velar' | 'claude' | 'codex' | 'copilot' | 'grok'

/** A word of a command. `known`: its whole text stands on the line. */
export interface Word {
  text: string
  known: boolean
}

export interface StartedTool {
  /** null = the name of the program or package is not on the line. */
  tool: Tool | null
  /** What was asked for after `@`; null = a file, an address or a repository, whose version is not known. Absent = none. */
  version?: string | null
  /** What the tool is given. */
  args: Word[]
  /** xargs gives it more. */
  more?: boolean
}

const PROGRAMS: Record<string, Tool> = { velar: 'velar', claude: 'claude', codex: 'codex', copilot: 'copilot', grok: 'grok' }
const PACKAGES: Record<string, Tool> = {
  '@usevelar/cli': 'velar',
  '@velar-dev/cli': 'velar',
  velar: 'velar',
  '@anthropic-ai/claude-code': 'claude',
  '@openai/codex': 'codex',
  '@github/copilot': 'copilot',
}
const PACKAGE_RE = /^(?:(?:[^@/\s]+@|@[^@/\s]+\/[^@/\s]+@)?npm:)?(@[^@/\s]+\/[^@/\s]+|[^@/\s:]+)(?:@(.*))?$/s
/** The script of a tool inside an installed package. */
const SCRIPTS: Array<[RegExp, Tool]> = [
  [/@(?:usevelar|velar-dev)\/cli(?:\/(?:dist(?:\/index(?:\.[cm]?js)?)?)?)?$/, 'velar'],
  [/@anthropic-ai\/claude-code\/[\w./-]+$|\/claude\/versions\/[\w.-]+$/, 'claude'],
  [/@openai\/codex\/[\w./-]+$/, 'codex'],
  [/@github\/copilot\/[\w./-]+$/, 'copilot'],
]

const slashes = (w: string) => w.replace(/\\/g, '/')
/** The name of Velar's package up to 0.4.7. It gets no new versions, so whatever is asked for is an old one: also `@latest`, also nothing. */
const OLD_NAME_RE = /@velar-dev\/cli(?=$|[@/])/
const versionOfName = (w: string): Pick<StartedTool, 'version'> => (OLD_NAME_RE.test(slashes(w)) ? { version: null } : {})
const nameOf = (w: string) => commandBasename(w).replace(/\.(?:cmd|ps1|bat)$/, '')
/** The words of argv as they are known. A wildcard can be anything. */
const wordsOf = (c: ShellCommand): Word[] => c.argv.map((text, k) => ({ text, known: (c.origins?.[k] ?? 'fixed') === 'fixed' && !c.wild?.includes(k) }))

/** The tool of that name: `velar`, `./node_modules/.bin/velar`, `velar.cmd`. */
function programOf(w: Word): Tool | undefined {
  return PROGRAMS[nameOf(w.text)] ?? SCRIPTS.find(([re]) => re.test(slashes(w.text)))?.[1]
}

/** The tool of a package, as a package runner is given it. */
function packageOf(w: Word): Pick<StartedTool, 'tool' | 'version'> | undefined {
  const m = PACKAGE_RE.exec(w.text)
  const tool = m && Object.hasOwn(PACKAGES, m[1]) ? PACKAGES[m[1]] : undefined
  if (tool) return { tool, ...(m![2] === undefined ? {} : { version: m![2] }), ...versionOfName(w.text) }
  // `./usevelar-cli-0.3.0.tgz`, `https://…/velar.tgz`, `github:x/velar`
  if (/velar/i.test(w.text) && /^(?:file:|https?:|git[+:@]|github:|[./~])|\.t(?:ar\.)?gz$/.test(slashes(w.text))) return { tool: 'velar', version: null }
  return undefined
}

/** Options of the package runners that take the next word. */
const VALUED = new Set([
  '-p', '--package', '--call', '--workspace', '--registry', '--cache', '--userconfig', '--prefix', '--loglevel', '--script-shell', '--node-options', '--node-arg',
  '-C', '--dir', '--cwd', '-F', '--filter', '--reporter', '--config', '--config-file', '--env-file', '--store-dir', '--allow-build',
])
/** With npm only: for pnpm they take nothing. */
const VALUED_NPM = new Set(['-c', '-w'])
/** `--call 'velar …'`: the text is a line for a shell (nestedLines). */
const RUNS_TEXT = new Set(['-c', '--call'])

interface Read {
  /** Packages named with `--package`. */
  packages: Word[]
  /** The first word that is no option, and what follows. */
  rest: Word[]
}

/** The options from `at` on, and the first word after them. */
function readOptions(words: Word[], at: number, npm = false): Read {
  const packages: Word[] = []
  let k = at
  for (; k < words.length; k++) {
    const { text, known } = words[k]
    const joined = /^(?:--package=|-p=?(?=[@\w]))(.+)$/s.exec(text)
    if (text === '--') {
      k++
      break
    }
    if (!text.startsWith('-')) break
    if (joined) packages.push({ text: joined[1], known })
    else if (VALUED.has(text) || (npm && VALUED_NPM.has(text))) {
      if (text === '-p' || text === '--package') packages.push(words[k + 1] ?? { text: '', known: true })
      k++
    }
  }
  return { packages, rest: words.slice(k) }
}

/** `npx`, `npm exec`, `pnpm dlx`, `yarn dlx`, `bunx`: a package, or with `--package` a program of it. */
function fromPackage({ packages, rest }: Read): StartedTool | null {
  if (rest.length === 0) return null
  const [first, ...args] = rest
  const named = packages.map(packageOf).find(Boolean)
  const found = packages.length > 0 ? (programOf(first) ?? (named ? named.tool : undefined)) : undefined
  if (found) return { ...(named?.tool === found ? named : { tool: found }), tool: found, args }
  const own = packageOf(first) ?? (programOf(first) && { tool: programOf(first)! })
  if (own) return { ...own, args }
  return first.known ? null : { tool: null, args }
}

/** Programs that start the command after their own words. `velar` and the runners are looked for in what they are given. */
const STARTERS = new Set([
  'corepack', 'mise', 'rtx', 'volta', 'fnm', 'nvm', 'asdf', 'n', 'direnv', 'nix', 'nix-shell', 'nix-env', 'devbox', 'dotenv', 'dotenvx', 'doppler', 'op', 'infisical', 'cross-env', 'cross-env-shell',
  'start-process', 'start', 'saps', 'cmd', 'wsl', 'docker', 'podman', 'ssh', 'tmux', 'screen', 'script', 'watch', 'su', 'runuser', 'concurrently', 'parallel', 'find', 'entr', 'flock', 'strace', 'unbuffer',
  'busybox', 'chroot', 'nsenter', 'unshare', 'systemd-run', 'hyperfine', 'daemonize', 'foreman', 'nodemon', 'chronic', 'caffeinate', 'arch', 'firejail', 'bwrap', 'proot', 'rlwrap', 'ltrace', 'setarch', 'gh', 'ollama', 'at', 'pm2',
])
const RUNNERS = new Set(['npx', 'pnpx', 'bunx', 'dx', 'npm', 'pnpm', 'yarn', 'bun', 'deno', 'node', 'nodejs', 'tsx'])

function startedBy(words: Word[], dir = '', depth = 0): StartedTool | null {
  if (words.length === 0 || depth > 4) return null
  const [head, ...args] = words
  const name = nameOf(head.text).replace(/(?<=^(?:npm|pnpm|yarn|bun))@.*$/, '')
  const tool = programOf(head)
  if (tool === 'velar' && args[0]?.text === 'run' && args[1]?.text === 'claude') return { tool: 'claude', args: args.slice(2) }
  if (tool) return { tool, ...versionOfName(head.text), args }
  if (name === 'npx' || name === 'pnpx' || name === 'bunx' || name === 'dx') return fromPackage(readOptions(words, 1, name === 'npx'))
  if (name === 'node' || name === 'nodejs' || name === 'tsx') {
    // `cd node_modules/@usevelar/cli && node dist/index.js uninstall`
    for (const [k, w] of args.entries()) {
      const script = SCRIPTS.find(([re]) => re.test(slashes(w.text)) || re.test(`${dir}/${slashes(w.text)}`))
      if (script) return { tool: script[1], ...versionOfName(`${dir}/${w.text}`), args: args.slice(k + 1) }
      if (!w.text.startsWith('-') && !/^(?:-r|--require|--import|--loader|--env-file|-C|--conditions)$/.test(args[k - 1]?.text ?? '')) return null
    }
    return null
  }
  if (name === 'npm' || name === 'pnpm' || name === 'yarn' || name === 'bun' || name === 'deno') {
    const npm = name === 'npm'
    const own = readOptions(words, 1, npm)
    const [sub, ...after] = own.rest
    if (!sub) return null
    if (/^(?:exec|x|dlx)$/.test(sub.text)) {
      const read = readOptions(own.rest, 1, npm)
      return fromPackage({ packages: [...own.packages, ...read.packages], rest: read.rest })
    }
    // `yarn run velar`, `bun run velar`, `deno run -A npm:@usevelar/cli`: a script, or a program of the project.
    if (/^(?:run|run-script)$/.test(sub.text)) return fromPackage({ ...readOptions(own.rest, 1, npm), packages: [] })
    // `pnpm velar`, `yarn velar`, `bun velar`
    const direct = npm || name === 'deno' ? undefined : programOf(sub)
    return direct ? { tool: direct, args: after } : null
  }
  if (!STARTERS.has(name)) return null
  if (name === 'gh' && args[0]?.text !== 'copilot') return null
  if (name === 'ollama' && args[0]?.text !== 'launch') return null
  // `find . -name velar` names a file; only what comes after `-exec` is started.
  const from = name === 'find' ? args.findIndex((w) => /^-(?:exec|execdir|ok|okdir)$/.test(w.text)) + 1 : 0
  if (name === 'find' && from === 0) return null
  const k = args.findIndex((w, n) => n >= from && (programOf(w) !== undefined || packageOf(w) !== undefined || RUNNERS.has(nameOf(w.text))))
  return k < 0 ? null : startedBy(args.slice(k), dir, depth + 1)
}

/**
 * Whether the command can start one of the tools, or put one in, at all. Most
 * commands cannot, and this is all that is done for them.
 */
export function canStartTool(c: ShellCommand): boolean {
  const head = c.argv[0]
  if (head === undefined || c.loopHeader) return false
  if (NAMED_RE.test(head)) return true
  const name = nameOf(head)
  if (!RUNNERS.has(name) && !STARTERS.has(name)) return false
  // `$P uninstall`, a line for another shell (nestedLines), `cd …/@usevelar/cli && node dist/index.js`
  return c.argv.some((w, k) => k > 0 && (NAMED_RE.test(w) || /uninstall|[\s$]/.test(w))) || (typeof c.dir === 'string' && NAMED_RE.test(c.dir))
}
const NAMED_RE = /velar|claude|codex|copilot|grok/i

/** The tool this command starts; null = none of them. */
export function startedTool(c: ShellCommand): StartedTool | null {
  if (c.loopHeader || c.argv.length === 0) return null
  const found = startedBy(wordsOf(c), typeof c.dir === 'string' ? slashes(c.dir) : '')
  return found && c.argsFromStdin ? { ...found, more: true } : found
}

/** The texts this command runs as a line: `npx -c 'velar …'`, `tmux new -d 'velar …'`. `bash -c` is followed by the shell analysis. */
export function nestedLines(c: ShellCommand): string[] {
  const name = nameOf(c.argv[0] ?? '')
  const runner = RUNNERS.has(name) && name !== 'node' && name !== 'nodejs' && name !== 'tsx'
  if (!runner && !STARTERS.has(name)) return []
  // `gh pr create --body '…'` only sends a text.
  const data = dataWords(c)
  return c.argv.flatMap((w, k) => {
    if (k === 0 || (c.origins?.[k] ?? 'fixed') !== 'fixed' || data.includes(k)) return []
    const joined = /^--call=(.+)$/s.exec(w)?.[1]
    if (joined) return [joined]
    return /\s/.test(w) && (!runner || RUNS_TEXT.has(c.argv[k - 1])) ? [w] : []
  })
}

/** Packages that a package manager is told to put in: `npm i -g @usevelar/cli@0.3.0`, `pnpm add …`. */
export function installedTools(c: ShellCommand): Array<Pick<StartedTool, 'tool' | 'version'>> {
  const name = nameOf(c.argv[0] ?? '')
  if (!/^(?:npm|pnpm|yarn|bun|volta)$/.test(name)) return []
  const words = wordsOf(c)
  const { rest } = readOptions(words, 1, name === 'npm')
  const [sub, ...after] = rest[0]?.text === 'global' ? rest.slice(1) : rest
  if (!sub || !/^(?:i|in|ins|inst|install|install-test|it|add|a|ci|update|up|upgrade|link)$/.test(sub.text)) return []
  return after.flatMap((w) => packageOf(w) ?? [])
}
