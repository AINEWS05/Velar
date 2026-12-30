import { SHELLS, type ShellAnalysis } from './shell-analysis'

/** The names in wrappers.ts, for the first question about every line: is there a wrapper on it at all? */
export const WRAPPER_NAMES: ReadonlySet<string> = new Set(
  (
    'npx npm pnpm pnpx yarn bunx bun corepack uv uvx pipx poetry pipenv pdm rye hatch bundle conda mamba micromamba mise rtx asdf volta fnm nvm n direnv nix-shell nix devbox dotenv dotenvx env-cmd cross-env cross-env-shell ' +
    'doppler op infisical aws-vault chamber watch watchexec entr nodemon hyperfine concurrently strace ltrace unbuffer xvfb-run dbus-run-session systemd-run caffeinate chronic faketime rlwrap firejail proxychains proxychains4 ' +
    'sshpass busybox valgrind perf script su runuser gosu su-exec tmux screen fd fdfind find git ssh autossh kubectl oc docker podman nerdctl docker-compose podman-compose gcloud fly flyctl heroku vagrant aws lxc incus multipass'
  ).split(' '),
)
// Whether the line may have a plainer form (plain-line.ts). Asked about every line: first for one sign, then for the form.
/** Quotes around a simple word, `\git`, a line that goes on. */
const QUOTED_RE = /\\\n|\\[A-Za-z-]|\$'|(["'])[\w@%+=:,./-]*\1/
/** `/usr/bin/git` */
const PATH_RE = /(?:^|[\s;&|(\x60"'])\/(?:usr\/|opt\/homebrew\/)?(?:local\/)?s?bin\//
/** `LANG=C git` */
const LOOKS_RE = /\b(?:LANG|LANGUAGE|LC_[A-Z]+|TZ|TERM|COLUMNS|LINES|NO_COLOR|FORCE_COLOR|CLICOLOR\w*)=/
/** Options before the first word: `git -C . log`. */
const OPTION_FIRST: ReadonlySet<string> = new Set('git kubectl oc helm docker podman nerdctl npm pnpm yarn aws vercel gcloud'.split(' '))
/** A value right behind its option: `kubectl -nx`. And `netlify deploy -p`. */
const ATTACHED_RE = /\s-(?:(?:[ceCtnlfTdFHX]|[as]*m)[^\s=]|p)/
const ATTACHED_TO_RE = new RegExp(
  [
    String.raw`\b(?:python3?|perl|ruby|sed|e?grep|rg|tar|psql|mysql|git|cp|mv|install)\b[^\n]{0,300}\s-(?:[ceCt]|[as]*m)[^\s=]`,
    String.raw`\b(?:kubectl|oc|helm)\b[^\n]{0,300}\s-[nlf][^\s=]`,
    String.raw`\bcurl\b[^\n]{0,300}\s-[TdFHX][^\s=]|\b(?:docker|podman|nerdctl)\b[^\n]{0,300}\s-t[\w.-]*[:/]`,
    String.raw`\b(?:netlify|ntl)\b[^\n]{0,300}\s-p`,
  ].join('|'),
)
/** `V=x; git "$V"` */
const SETS_RE = /(?:^\s*|[;\n({][ \t]*|\b(?:then|do|else)\s+)[A-Za-z_]\w*=/
export function mayBePlainer(line: string): boolean {
  let quoted = false
  let equals = false
  let short = false
  // One look at each letter: most lines have none of these signs.
  for (let i = 0; i < line.length; i++) {
    const c = line.charCodeAt(i)
    if (c === 34 || c === 39 || c === 92) quoted = true
    else if (c === 61) equals = true
    else if (c === 45 && i > 0 && isBlank(line.charCodeAt(i - 1))) {
      if (line.charCodeAt(i + 1) !== 45) short = true
      let end = i - 1
      while (end > 0 && isSpace(line.charCodeAt(end - 1))) end--
      let start = end
      while (start > 0 && isWord(line.charCodeAt(start - 1))) start--
      if (start < end && isSpace(line.charCodeAt(i - 1)) && OPTION_FIRST.has(line.slice(start, end))) return true
    }
  }
  return (
    (quoted && QUOTED_RE.test(line)) ||
    (equals && (LOOKS_RE.test(line) || (line.includes('$') && SETS_RE.test(line)))) ||
    (short && ATTACHED_RE.test(line) && ATTACHED_TO_RE.test(line)) ||
    (line.includes('bin/') && PATH_RE.test(line)) ||
    /^\s*\(/.test(line) ||
    (line.includes('--input-type') && /--input-type\s/.test(line))
  )
}
const isSpace = (c: number): boolean => c === 32 || c === 9
/** `\s`, with some more for all the letters beyond ASCII: then the form is looked for. */
const isBlank = (c: number): boolean => c === 32 || (c >= 9 && c <= 13) || c > 127
const isWord = (c: number): boolean => (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || c === 95
/** `x=$(…)`, `echo "$(…)"` (withoutCapture in plain-line.ts). */
export const mayCapture = (line: string): boolean => line.includes('$(') && /(?:=|\becho\s+)"?\$\(/.test(line)

/** These run a command only with one of these words. */
const words = (s: string): ReadonlySet<string> => new Set(s.split(' '))
const PACKAGES = words('exec x dlx')
const CONTAINERS = words('exec run')
const NEEDS: Record<string, ReadonlySet<string>> = {
  find: words('-exec -execdir -ok -okdir'), git: words('bisect foreach rebase'), aws: words('execute-command'),
  npm: PACKAGES, pnpm: PACKAGES, yarn: PACKAGES, bun: PACKAGES, bundle: PACKAGES,
  docker: CONTAINERS, podman: CONTAINERS, nerdctl: CONTAINERS, 'docker-compose': CONTAINERS, 'podman-compose': CONTAINERS,
  kubectl: words('exec run debug'), oc: words('exec rsh run debug'), gcloud: words('ssh'), uv: words('run tool'), poetry: words('run'),
}
/** The names of shells and wrappers. null = it always runs what follows. */
const RUNS: ReadonlyMap<string, ReadonlySet<string> | null> = new Map([...[...SHELLS, 'source', '.'].map((n) => [n, null] as const), ...[...WRAPPER_NAMES].filter((n) => !SHELLS.has(n)).map((n) => [n, NEEDS[n] ?? null] as const)])

/** Whether it is worth reading the line for a wrapped command. A file that the line writes can also be started by its name. */
export function mayBeWrapped(line: string, a: ShellAnalysis): boolean {
  let writes: boolean | undefined
  for (const c of a.commands) {
    const needs = RUNS.get(c.name)
    if (needs === null) return true
    if (needs === undefined) {
      if (c.argv[0].includes('/') && (writes ??= />|\btee\b/.test(line))) return true
    } else for (const w of c.argv) if (needs.has(w)) return true
  }
  return false
}
