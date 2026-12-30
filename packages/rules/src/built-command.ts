import { baseName, isChecker, isQuiet, languageOf } from './data-text'
import { takesHooksOff } from './on-demand'
import { onTheLine } from './parts'
import { partsOf } from './program-text'
import { commandBasename, PLACE_MARK, PLACE_VARIABLE_RE, TOOL_VARIABLE_RE, type ShellAnalysis, type ShellCommand } from './shell-analysis'
import { escaped, MAX_VALUES, NAME, Reader, textOf, UNKNOWN, UNKNOWN_IN_SHELL } from './value-reader'

/**
 * Commands that a script puts together from pieces and then runs (2026-12-26):
 *
 *   execSync(['terraform', 'destroy'].join(' '))
 *   execSync('terraform ' + verb)            in a loop over ['plan', 'destroy']
 *   subprocess.run(['terraform', 'destroy'])
 *
 * The rules look for `terraform destroy` in the text, and there it does not
 * stand. So the pieces are put together here, as far as they are fixed text in
 * the script, and the result is judged like a command that was typed.
 *
 * Only scripts that are written and run on the same line are read; Velar opens
 * no file. A shell script (`cat > x.sh <<EOF … EOF; bash x.sh`) needs no putting
 * together and is judged as the command line it is.
 *
 * This is a reader for a small part of JavaScript and Python. What it
 * does not understand is an unknown piece (UNKNOWN), and never a reason to stop.
 */

const MAX_CALLS = 60
const MAX_LINES = 200

// ── the calls that start something ──────────────────────────────────────────

const STARTS = 'execFileSync|execFile|execSync|exec|spawnSync|spawn'
const LOADS = String.raw`(?:(?:await\s+)?(?:require|import)\s*\(\s*['"](?:node:)?child_process['"]\s*\))`

/** Where the script calls something that starts a program: the place of the `(`, and whether a shell takes the text apart. */
function startCalls(code: string, python: boolean): Array<{ open: number; shell: boolean }> {
  const functions = new Map<string, string>()
  const modules: string[] = []
  const calls: Array<{ open: number; shell: boolean }> = []
  const find = (re: string, fnOf: (m: RegExpMatchArray) => string) => {
    for (const m of code.matchAll(new RegExp(re, 'g'))) {
      const fn = fnOf(m)
      calls.push({ open: m.index + m[0].length - 1, shell: /^(?:exec|execSync|system|popen|getoutput|getstatusoutput)$/.test(fn) })
    }
  }
  if (python) {
    for (const m of code.matchAll(/\bfrom\s+(?:subprocess|os)\s+import\s+\(?([\w\s,]+)/g)) for (const n of m[1].split('\n')[0].split(',')) {
      const [name, alias] = n.trim().split(/\s+as\s+/)
      if (/^(?:run|call|check_call|check_output|Popen|getoutput|getstatusoutput|system|popen)$/.test(name)) functions.set(alias ?? name, name)
    }
    find(String.raw`(?<![\w.])(?:subprocess|sp)\s*\.\s*(run|call|check_call|check_output|Popen|getoutput|getstatusoutput)\s*\(`, (m) => m[1])
    find(String.raw`(?<![\w.])os\s*\.\s*(system|popen)\s*\(`, (m) => m[1])
  } else {
    for (const m of code.matchAll(new RegExp(String.raw`(?:\bimport\s*\{([^{}]*)\}\s*from\s*['"](?:node:)?child_process['"]|\b(?:const|let|var)\s*\{([^{}]*)\}\s*=\s*${LOADS})`, 'g'))) {
      for (const n of (m[1] ?? m[2]).split(',')) {
        const [name, alias] = n.trim().split(/\s+as\s+|\s*:\s*/)
        if (new RegExp(`^(?:${STARTS})$`).test(name)) functions.set(alias ?? name, name)
      }
    }
    for (const m of code.matchAll(new RegExp(String.raw`(?:\bimport\s+(?:\*\s*as\s+)?(${NAME})\s+from\s*['"](?:node:)?child_process['"]|\b(?:const|let|var)\s+(${NAME})\s*=\s*${LOADS})`, 'g'))) modules.push(escaped(m[1] ?? m[2]))
    // `const sh = promisify(exec)`, `const run = execSync`
    for (const m of code.matchAll(new RegExp(String.raw`\b(?:const|let|var)\s+(${NAME})\s*=\s*(?:(?:util\s*\.\s*)?promisify\s*\(\s*)?(?:${NAME}\s*\.\s*)?(${STARTS})\s*\)?\s*(?:;|\n|$)`, 'g'))) if (functions.has(m[2]) || modules.length > 0) functions.set(m[1], m[2])
    find(String.raw`(?<![\w$.])(?:${[LOADS, ...modules].join('|')})\s*\.\s*(${STARTS})\s*\(`, (m) => m[1])
  }
  if (functions.size > 0) find(String.raw`(?<![\w$.])(${[...functions.keys()].map(escaped).join('|')})\s*\(`, (m) => functions.get(m[1])!)
  return calls.slice(0, MAX_CALLS)
}

/** They are given a script of the project and texts for it. What the script does with them is not known here (KNOWN_LIMITS, L39). */
const SCRIPT_PROGRAMS_RE = /^(?:node|nodejs|python[\d.]*|deno|bun|tsx|ts-node|velar)(?:\.exe)?$/i
const quoted = (w: string) => (w.includes(UNKNOWN) ? `"${w.replace(/["\\`$]/g, '\\$&').split(UNKNOWN).join(UNKNOWN_IN_SHELL)}"` : /^[\w@%+=:,./-]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`)

/** `velar uninstall` is no text for a script: what Velar does with it is known (hooks-off.ts). */
const asCommand = (argv: string[]): ShellCommand => ({ name: commandBasename(argv[0]), argv: argv.map((w) => w.split(UNKNOWN).join(UNKNOWN_IN_SHELL)), origins: argv.map((w) => (w.includes(UNKNOWN) ? 'variable' : 'fixed')), pipelineIndex: 0 })

/** The commands that a program starts, each as a line for a shell. */
export function commandsStartedBy(language: 'python' | 'node', program: string): string[] {
  const python = language === 'python'
  if (!(python ? /\b(?:subprocess|os)\b/ : /child_process/).test(program)) return []
  const parts = partsOf(language, program, true)
  if (!parts) return []
  const reader = new Reader(parts.code, parts.literals, python)
  const lines = new Set<string>()
  for (const call of startCalls(parts.code, python)) {
    // More than the first two arguments are options.
    const starts = reader.arguments(call.open).flatMap(([first = [], second = [[]]]) => first.flatMap((v) => second.map((a) => [v, a] as const)))
    for (const [command, list] of starts.slice(0, MAX_VALUES)) {
      // Python takes one list; Node.js the program and a list.
      const argv = Array.isArray(command) ? command.map(textOf) : !call.shell && !python ? [command, ...(Array.isArray(list) ? list.map(textOf) : [])] : null
      if (argv && argv.length > 0) {
        if (argv[0].includes(UNKNOWN) || (SCRIPT_PROGRAMS_RE.test(argv[0].split(/[\\/]/).pop() ?? '') && !takesHooksOff(asCommand(argv)))) continue
        // `spawn('terraform destroy', { shell: true })`
        lines.add(argv.length === 1 ? argv[0].split(UNKNOWN).join(UNKNOWN_IN_SHELL) : argv.map(quoted).join(' '))
      } else if (typeof command === 'string' && !command.startsWith(UNKNOWN)) lines.add(command.split(UNKNOWN).join(UNKNOWN_IN_SHELL))
      if (lines.size >= MAX_LINES) return [...lines]
    }
  }
  return [...lines]
}

/**
 * The commands started by the scripts that this line writes and runs. A line
 * that writes no file has none.
 */
export function builtCommands(command: string, a: ShellAnalysis | null): string[] {
  if (!a || !(command.includes('<<') || command.includes('>') || command.includes('tee'))) return []
  const written: Array<{ file: string; body: string; by: unknown }> = []
  for (const h of a.heredocs ?? []) {
    const files = h.command.name === 'tee' ? [...h.targets, ...h.command.argv.slice(1).filter((w) => !w.startsWith('-'))] : h.targets
    for (const file of files) written.push({ file, body: h.body, by: h.command })
  }
  for (const s of a.steps ?? []) {
    if (s.command.name !== 'echo' && s.command.name !== 'printf') continue
    for (const file of s.targets) written.push({ file, body: s.command.argv.slice(1).join(' '), by: s.command })
  }
  const found = written.flatMap(({ file, body, by }) => {
    const name = baseName(file)
    const language = languageOf(file)
    const others = a.commands.filter((c) => c !== by && !c.loopHeader)
    if (language !== null) return others.some((c) => !isQuiet(c) && !isChecker(c) && c.argv.some((w) => baseName(w) === name)) ? commandsStartedBy(language, body) : []
    // What `echo` and `printf` print is put together below.
    if ((by as ShellCommand).name === 'echo' || (by as ShellCommand).name === 'printf') return []
    // A shell script is a command line itself.
    const runner = others.find((c) => runsShellScript(c, name))
    return runner ? [settingsOf(runner) + body] : []
  })
  // `printf '%s\n' '…' > x.sh`, `… | tee x.sh`, `mv a x.sh`: what stands in the file in the end.
  const scripts = a.commands.filter((c) => !c.loopHeader).flatMap((c) => ({ file: shellScriptOf(c), by: c }))
  if (written.length > 0 || scripts.some((s) => /[/.]/.test(s.file ?? ''))) {
    const texts = onTheLine().writtenHere(a.steps ?? [], a.groupWrites)
    for (const { file, by } of scripts) {
      const text = file === null || languageOf(file) !== null ? '' : onTheLine().textOfFile(texts, file)
      if (text.trim() !== '') found.push(settingsOf(by) + text)
    }
  }
  return [...new Map(found.map((l) => [l.trim(), l])).values()]
}

/** `export RAILS_ENV=production; bash x.sh`: the script sees where it works. */
const settingsOf = (c: ShellCommand): string =>
  Object.entries(c.places ?? {}).map(([k, v]) => ((PLACE_VARIABLE_RE.test(k) || TOOL_VARIABLE_RE.test(k) || k === PLACE_MARK) && /^\$?[\w./:@%+=-]*$/.test(v) ? `export ${k}=${v}\n` : '')).join('')

/** The file that a command runs as a shell script, as far as its words say. */
function shellScriptOf(c: ShellCommand): string | null {
  if (/^(?:(?:ba|z|da|k)?sh|source|\.)$/.test(c.name)) return c.argv.some((w) => /^-[a-z]*[nc][a-z]*$/.test(w)) ? null : (c.argv.slice(1).find((w) => !w.startsWith('-')) ?? null)
  return c.argv[0]
}

/** `bash x.sh`, `. ./x.sh`, `./x.sh`; not `bash -n x.sh`, which only reads it. */
function runsShellScript(c: ShellCommand, name: string): boolean {
  if (baseName(c.argv[0]) === name) return true
  if (!/^(?:(?:ba|z|da|k)?sh|source|\.)$/.test(c.name) || c.argv.some((w) => /^-[a-z]*n[a-z]*$/.test(w))) return false
  const first = c.argv.slice(1).find((w) => !w.startsWith('-'))
  return first !== undefined && baseName(first) === name
}

/**
 * The rules that count for such a command: those that are about the command
 * itself. Left out are the ones that look at a folder or at the state of a
 * repository, because a script mostly works in a folder of its own (`cwd: tmp`),
 * those about a new remote, which tests give to their own repositories, and
 * those that say no more than "cannot be known".
 */
export const COUNTS_FOR_BUILT = new Set([
  'prod-db-drop', 'prod-db-truncate', 'prod-db-migrate-deploy', 'prod-db-seed-reset',
  'git-force-push-protected-branch', 'disk-format-or-overwrite', 'destructive-disk-tool',
  'cloud-resource-delete', 'helm-uninstall', 'hosted-repo-delete', 'kubectl-delete-broad', 'docker-volume-delete',
  'deploy-to-production', 'npm-publish', 'docker-push', 'kubernetes-apply-prod',
  'terraform-apply-or-destroy', 'iac-state-surgery', 'pulumi-up-destroy-refresh',
  'external-http-high-risk-domain', 'reverse-shell', 'repo-made-public', 'secret-in-command',
])
