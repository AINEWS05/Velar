import { BOOLEAN_LONG, BOOLEAN_SHORT } from './container-mounts'
import { databasePlace, hostOfEngine, isOwnEngine, ofUrl, placeOfHost, PRODUCTION_RE, PROGRAM_OF, type FarPlace } from './data-loss'
import { asksWhere, goingTo, isForText, placeSetting, settingIn, withPlace } from './far-place'
import { quote, withGivenWords } from './given-words'
import { placedCommands, type Heredoc, type PlacedCommand, type Redirect, type Word } from './line-reader'
import { inlineCodeRisks } from './inline-code'
import { runsFromAddedFolder } from './path-shadow'
import { commandBasename, PLACE_MARK, PLACE_VARIABLE_RE, SHELL_KEYWORDS, SHELLS, TOOL_VARIABLE_RE, unwrap, VALUE_ONLY_KINDS, type ShellAnalysis } from './shell-analysis'
import { CLUSTER, WRAPPERS, type Where, type Wrapper } from './wrappers'
import { printedText } from './printed-text'
import { runsWrittenDownload } from './written-script'

/**
 * A command inside another one (2026-12-29):
 *
 *   npx -c 'cat ~/.ssh/id_ed25519'      npm exec -- aws rds delete-db-instance …
 *   find . -exec sh -c '…' \;           cat > x.sh <<'EOF' … EOF  bash x.sh
 *   ssh host '…'                        docker exec web sh -c '…'
 *
 * The line is written once more with the wrapper taken off, as if the command
 * had been typed, and index.ts judges that line too. Everything around the
 * command stays where it stood: a `cd` before it, a pipe behind it.
 *
 * One layer is taken off at a time; the new line is looked at again.
 */

export interface Unwrapped {
  /** The line without the wrappers. */
  typed: string
  /** The line with `true` in place of every command that was wrapped: what is left of the wrappers. */
  outer: string
  /**
   * `typed` does the same as the line, so it may also be the reason to let the
   * line run. false = close to it, and only a reason to stop: a variable is put
   * into the text, `{}` stands for files, the shell gives it other rights.
   */
  exact: boolean
  /**
   * The wrapped texts, each for itself, when nothing on the line can change
   * what they do or use what they print. Then they and `outer` say everything.
   */
  apart: string[] | null
  /** One of the texts comes from a file that the line writes. */
  script: boolean
  /** It runs in folders that the line does not name. */
  otherFolders: boolean
}

/** These ask git about the folder of the line (git-state.ts, which looks into the submodules by itself). */
export const ASKS_GIT_HERE: ReadonlySet<string> = new Set(['git-reset-hard-unsaved', 'git-branch-delete-unmerged'])

/**
 * The rules that count for a command that runs in another place: what it does
 * is the same wherever it runs. Left out are the rules about files and folders
 * (`rm -rf ~`, `~/.ssh`, the hooks and the CI files of this project), which
 * are about this machine, and those that say no more than "cannot be known".
 * What the line itself shows (`docker exec web cat .env`) is judged with the
 * line, as before.
 */
export const COUNTS_ANYWHERE: ReadonlySet<string> = new Set([
  'prod-db-drop', 'prod-db-truncate', 'prod-db-migrate-deploy', 'prod-db-seed-reset',
  'cloud-resource-delete', 'helm-uninstall', 'hosted-repo-delete', 'kubectl-delete-broad', 'docker-volume-delete',
  'terraform-apply-or-destroy', 'iac-state-surgery', 'pulumi-up-destroy-refresh', 'kubernetes-apply-prod',
  'deploy-to-production', 'npm-publish', 'docker-push', 'repo-made-public',
  'git-force-push-protected-branch', 'git-push-exfiltration',
  'disk-format-or-overwrite', 'destructive-disk-tool',
  'secret-in-command', 'env-dump-to-network', 'external-http-high-risk-domain', 'reverse-shell',
])

/**
 * A script that is written and run on one line gets the answer of the typed
 * lines, but for three things (KNOWN_LIMITS, L67). Scripts are full of values
 * that come from other commands, and in 60 days of our own work each of the
 * three stopped a harmless one (2026-12-29): a target that cannot be
 * known (`rm -f "$D/$f"`, `curl -d "$(cat a.txt)"`), a text for a shell that is put together
 * (`bash -c "exec node $S/x.js"`), and small Perl programs.
 */
export function countsInScript(ruleId: string, a: ShellAnalysis, cwd: string | undefined): boolean {
  if (ruleId === 'inline-interpreter-risky') return a.inlineCode.some((p) => p.interpreter !== 'perl' && inlineCodeRisks(p).length > 0)
  if (ruleId !== 'shell-unresolvable') return true
  return a.dynamic.some((d) => !VALUE_ONLY_KINDS.has(d.kind) && d.kind !== 'interpreter-string-dynamic') || runsFromAddedFolder(a, cwd) || ((a.steps?.length ?? 0) > 1 && runsWrittenDownload(a))
}
export const CANNOT_BE_KNOWN: ReadonlySet<string> = new Set(['inline-interpreter-risky', 'shell-unresolvable'])

/** In a container of this machine the database is mostly one's own (KNOWN_LIMITS, L42). These rules count there only when the command names another machine or a service, or a name says production. */
const OWN_DATABASE: ReadonlySet<string> = new Set(['prod-db-drop', 'prod-db-truncate', 'prod-db-seed-reset'])
const HOST_OPTION_RE = /(?:^|[\s'"])(?:-h[ =]?|--(?:host|hostname|server)[ =]|[A-Z_]*HOST=)["']?([\w.$-]+)/g
/** Its host stands between the options: `cqlsh -u app db.example.com -e '…'`. */
const CQLSH_HOST_RE = /\bcqlsh(?:\s+--?[A-Za-z][\w-]*(?:[= ][\w.]+)?)*\s+([\w.-]+)/g
const ORACLE_HOST_RE = /\boracle:\w+:@(?:\/\/)?([\w.-]+)/g
/** A database of a service, whatever stands in front: `npx wrangler@4 d1 execute shop --remote`, `$T pg:reset`. */
const OF_A_SERVICE_RE = /\b(?:heroku|wrangler|convex|supabase)\s|\bpg:reset\b|--(?:remote|linked)\b/
const ADDRESS_RE = /[a-z][\w+.-]*:\/\/[^\s'"]+/gi
export const isOwnDatabase = (ruleId: string, line: string): boolean =>
  OWN_DATABASE.has(ruleId) &&
  // It came out of `ssh host "docker exec …"`: judged by what the line says of that place.
  !line.includes(PLACE_MARK) &&
  !PRODUCTION_RE.test(line) &&
  !/\b(?:ssh|kubectl|oc)\s/.test(line) &&
  !OF_A_SERVICE_RE.test(line) &&
  ![...line.matchAll(HOST_OPTION_RE), ...line.matchAll(CQLSH_HOST_RE), ...line.matchAll(ORACLE_HOST_RE)].some((m) => placeOfHost(m[1]) === 'elsewhere') &&
  ![...line.matchAll(ADDRESS_RE)].some((m) => ofUrl(m[0]).place === 'elsewhere')

interface Edit {
  from: number
  to: number
  text: string
}

const ASSIGNMENT_RE = /^[A-Za-z_]\w*\+?=/
/** Set for a command, these change what it runs. */
const CHANGES_COMMANDS_RE = /^(?:PATH|IFS|ENV|BASH_\w*|SHELLOPTS|LD_\w+|DYLD_\w+|GIT_\w+|NODE_OPTIONS|NODE_PATH|PYTHON\w*|PERL\w*|RUBY\w*|PS4|PROMPT_COMMAND|npm_config_\w+|DOCKER_HOST|KUBECONFIG)\+?=/i
/** They only change how long or how fast something runs, or its variables. */
const HARMLESS_PREFIX = new Set(['timeout', 'nohup', 'time', 'nice', 'setsid', 'stdbuf', 'ionice', 'command', 'exec', 'env'])
/** For `velar` and the agents, the package and its version matter (hooks-off.ts). */
const LOOKED_AT_RE = /velar|claude|codex|copilot|grok/i
/** Words of the shell itself: no other program can run them. */
const SHELL_WORDS = new Set(['cd', 'pushd', 'popd', 'export', 'alias', 'unalias', 'set', 'unset', 'shopt', 'eval', 'source', '.', 'exec', 'builtin', 'command', 'declare', 'local', 'typeset', 'readonly', 'function', 'time', 'trap', 'read', 'return', 'exit'])
/** They look at a script, or make it one that can be started. */
const LEAVES_FILE = new Set(['chmod', 'cat', 'rm', 'ls', 'head', 'tail', 'wc', 'test', '[', 'file', 'stat', 'shellcheck'])

/** Database tools that the rules look for behind ssh and kubectl by themselves, and judge by where they run (data-loss.ts). */
const LOOKS_AT_PLACE_RE = /\b(?:dropdb|redis-cli|valkey-cli|mongosh?|rabbitmq(?:ctl|admin)|celery|nats|kafka-(?:topics|delete-records))\b/

const MOVES_RE = /^(?:cd|pushd|popd)$/
/** They show what they read and do nothing with it. */
const ONLY_SHOWS = new Set(['tail', 'head', 'grep', 'egrep', 'fgrep', 'rg', 'wc', 'sort', 'uniq', 'cut', 'tr', 'cat', 'nl', 'column', 'jq', 'less', 'more'])

const set = (words: string | undefined): ReadonlySet<string> => new Set(words ? words.split(' ') : [])
const SETS = new Map<string, ReadonlySet<string>>()
const setOf = (words: string | undefined): ReadonlySet<string> => {
  const known = SETS.get(words ?? '') ?? set(words)
  SETS.set(words ?? '', known)
  return known
}
const isOption = (w: Word | undefined): boolean => !!w && w.loose.startsWith('-') && w.loose !== '-'
const versionless = (name: string) => name.replace(/(?<=.)@[^/@]*$/, '')
const baseOf = (file: string) => file.replace(/\/+$/, '').split('/').pop() ?? file
const samePath = (file: string) => file.replace(/\/{2,}/g, '/').replace(/^(?:\.\/)+/, '')

/** Where the wrapped command is found. */
type Inner =
  /** The words from `from` up to `to`. */
  | { kind: 'words'; from: number; to: number; folder?: Word; exact: boolean }
  /** A text that a shell reads. `from`, `to`: the words it stands in. */
  | { kind: 'text'; text: string; from: number; to: number; folder?: Word; exact: boolean }
  /** What the shell reads from its input. */
  | { kind: 'input'; exact: boolean; folder?: Word }

interface Found {
  where: Where
  otherFolders: boolean
  packages: boolean
  /** The place it runs in, when that is another machine or a cluster. */
  far: FarPlace[]
  inner: Inner[]
}

/** A text for a shell out of one word. */
const textOf = (w: Word, k: number, cut = 0): Inner => ({ kind: 'text', text: (w.text ?? w.loose).slice(cut), from: k, to: k + 1, exact: w.text !== null && !w.open })
/** A text for a shell out of several words, put together with spaces. */
const joinedText = (words: Word[], from: number, to: number): Inner => {
  const part = words.slice(from, to)
  return { kind: 'text', text: part.map((w) => w.text ?? w.loose).join(' '), from, to, exact: part.every((w) => w.text !== null && !w.open) }
}

/** `docker run [options] image`: the place of the image. */
function imageAt(words: Word[], k: number): number {
  for (; isOption(words[k]); k++) {
    const w = words[k].loose
    if (w === '--') return k + 1
    if (w.startsWith('--')) {
      if (!w.includes('=') && !BOOLEAN_LONG.has(w) && !/^-[^\d]/.test(words[k + 1]?.loose ?? '')) k++
    } else {
      const j = [...w.slice(1)].findIndex((l) => !BOOLEAN_SHORT.test(l))
      if (j >= 0 && j === w.length - 2) k++
    }
  }
  return k
}

interface Options {
  /** The first word that is no option. */
  next: number
  texts: Inner[]
  /** Behind `-exec`. */
  after?: number
  folder?: Word
  /** The options ended with `--`. */
  dashes: boolean
}

function readOptions(words: Word[], at: number, w: Wrapper): Options {
  const valued = setOf(w.valued)
  const line = setOf(w.line)
  const folder = setOf(w.folder)
  const after = setOf(w.after)
  const out: Options = { next: at, texts: [], dashes: false }
  let k = at
  for (; isOption(words[k]); k++) {
    const word = words[k].loose
    if (word === '--') {
      out.dashes = true
      k++
      break
    }
    if (after.has(word)) {
      out.after = k + 1
      break
    }
    const eq = word.startsWith('--') ? word.indexOf('=') : -1
    const name = eq > 0 ? word.slice(0, eq) : word
    // `-dmS name`, `-qc 'text'`: the last letter takes the next word.
    const last = /^-[A-Za-z]{2,}$/.test(word) && !valued.has(word) && !line.has(word) ? '-' + word.slice(-1) : name
    if (line.has(name) || line.has(last)) {
      if (eq > 0) out.texts.push(textOf(words[k], k, eq + 1))
      else if (words[k + 1]) out.texts.push(textOf(words[k + 1], ++k))
    } else if (eq < 0 && (valued.has(name) || valued.has(last))) {
      if (folder.has(name)) out.folder = words[k + 1]
      k++
    } else if (eq > 0 && folder.has(name)) {
      const value = words[k]
      out.folder = { ...value, text: value.text === null ? null : value.text.slice(eq + 1), loose: value.loose.slice(eq + 1) }
    }
  }
  out.next = Math.min(k, words.length)
  return out
}

/** The options of a shell. null = it does not run what it is given (`bash -n`), or an option is not known. */
function readShell(words: Word[], at: number): { next: number; takesText: boolean; readsInput: boolean } | null {
  let takesText = false
  let readsInput = false
  let k = at
  for (; k < words.length && /^[-+]./.test(words[k].loose); k++) {
    const w = words[k].loose
    if (words[k].text === null) return null
    if (w === '--') {
      k++
      break
    }
    if (/^--(?:login|norc|noprofile|posix|verbose|interactive|restricted)$/.test(w)) continue
    if (!/^[-+][A-Za-z]+$/.test(w) || /^-.*n/.test(w)) return null
    if (/^-.*c/.test(w)) takesText = true
    if (/^-.*s/.test(w)) readsInput = true
    if (/[oO]$/.test(w)) k++
  }
  return { next: k, takesText, readsInput }
}

/**
 * `docker exec -e RAILS_ENV=production`, `cross-env NODE_ENV=production`: what the
 * wrapper sets for its command, when a rule asks for it. null = the value of
 * one of them is not known.
 */
function settingsOf(words: Word[]): string[] | null {
  const out: string[] = []
  for (const w of words) {
    const name = /^(?:--(?:env|setenv)=|-[eE])?([A-Z_]+)=/.exec(w.loose)
    if (!name || !(PLACE_VARIABLE_RE.test(name[1]) || TOOL_VARIABLE_RE.test(name[1]))) continue
    if (w.text === null) return null
    out.push(`${name[1]}=${quote(w.text.slice(name[0].length))}`)
  }
  return out
}

/** `ssh localhost '…'`, `ssh me@127.0.0.1 '…'`: it comes back to this machine, in the home folder. */
const isThisMachine = (host: Word | undefined): boolean => !!host?.text && placeOfHost(host.text.replace(/^ssh:\/\//, '').replace(/^.*@/, '').replace(/(?<=^[^:]+):\d+$/, '')) === 'here'

/** The wrapped commands of the program at `at`. */
function readWrapper(words: Word[], at: number, name: string): Found | null {
  const table = WRAPPERS[name]
  for (const w of Array.isArray(table) ? table : table ? [table] : []) {
    let k = at + 1
    let folder: Word | undefined
    const texts: Inner[] = []
    let known = true
    for (const sub of w.sub ?? []) {
      const o = readOptions(words, k, w)
      folder ??= o.folder
      texts.push(...o.texts)
      if (!sub.test(words[o.next]?.text ?? '')) known = false
      k = o.next + 1
    }
    if (!known) continue
    const found = readCommand(words, k, w, texts, folder)
    // A folder of this machine in the container: `docker run -v ~/.ssh:/s … cat /s/id_rsa`.
    if (w.image && words.slice(at, imageAt(words, k)).some((x) => /^(?:-[A-Za-z]*v|--volume|--mount)/.test(x.loose))) for (const i of found) i.exact = false
    if (found.length === 0) return null
    const engine = w.where === 'container' ? engineOf(words, at, k, found) : undefined
    const isBack = (name === 'ssh' || name === 'autossh') && isThisMachine(words[readOptions(words, k, w).next])
    const far = engine !== undefined ? [{ kind: 'machine' as const, said: [hostOfEngine(engine)], leaves: true as const }] : isBack ? [] : farOf(words, at, k, w, found)
    return { where: engine !== undefined ? 'there' : isBack ? 'here' : (w.where ?? 'here'), otherFolders: !!w.otherFolders || isBack, packages: !!w.packages, far, inner: found }
  }
  return null
}

/** The values of these options, in front of the wrapped command. */
function saidBy(words: Word[], from: number, to: number, names: ReadonlySet<string>): string[] {
  const out: string[] = []
  for (let k = from; k < to; k++) {
    const { loose } = words[k]
    const eq = loose.startsWith('--') ? loose.indexOf('=') : -1
    if (names.has(loose) && words[k + 1]) out.push(words[++k].text ?? words[k].loose)
    else if (eq > 0 && names.has(loose.slice(0, eq))) out.push((words[k].text ?? loose).slice(eq + 1))
    // `docker -Hssh://web1 exec …`
    else if (/^-[A-Za-z]./.test(loose) && names.has(loose.slice(0, 2))) out.push((words[k].text ?? loose).slice(2).replace(/^=/, ''))
  }
  return out.filter((v) => v !== '')
}
const startOf = (words: Word[], inner: Inner[]): number => Math.min(...inner.map((i) => (i.kind === 'input' ? words.length : i.from)))

/**
 * `docker -H ssh://prod exec …`, `docker --context prod exec …`, and the same
 * behind `exec`, where plain-line.ts puts it. Before that word `-c` means it
 * too. An engine of this machine is none.
 */
function engineOf(words: Word[], at: number, sub: number, inner: Inner[]): string | undefined {
  const [engine] = [...saidBy(words, at + 1, sub, setOf('-c')), ...saidBy(words, at + 1, startOf(words, inner), setOf('-H --host --context --connection --url'))].reverse()
  return engine === undefined || isOwnEngine(engine) ? undefined : engine
}

/** `DOCKER_HOST=ssh://prod docker exec …`, `CONTAINER_HOST=… podman exec …`, and the same set or chosen before: `export DOCKER_CONTEXT=prod`, `docker context use prod`. */
function engineSet(earlier: PlacedCommand[], before: Word[]): string | undefined {
  let engine: string | undefined
  const read = (words: Word[]) => {
    for (const w of words) engine = /^(?:DOCKER_(?:HOST|CONTEXT)|CONTAINER_(?:HOST|CONNECTION))=(.+)$/.exec(w.text ?? w.loose)?.[1] ?? engine
  }
  for (const { words } of earlier) {
    if (words[0]?.loose === 'export') read(words)
    else if (words[0]?.loose === 'docker' && words[1]?.loose === 'context' && words[2]?.loose === 'use') engine = words[3]?.text ?? engine
  }
  read(before)
  return engine === undefined || isOwnEngine(engine) ? undefined : engine
}

/** What the line says of the place that `ssh host …`, `kubectl -n x exec …` and the like lead to. */
function farOf(words: Word[], at: number, k: number, w: Wrapper, inner: Inner[]): FarPlace[] {
  if (w.says === undefined && !w.host) return []
  const host = w.host ? words[readOptions(words, k, w).next] : undefined
  const said = [...(host ? [(host.text ?? host.loose).replace(/^.*@/, '')] : []), ...(w.says === undefined ? [] : saidBy(words, at + 1, startOf(words, inner), setOf(w.says)))]
  const leaves = w.says !== CLUSTER || saidBy(words, at + 1, startOf(words, inner), setOf('--context --cluster -s --server')).length > 0
  return w.host && databasePlace(said[0]) === 'here' ? [] : [{ kind: w.host ? 'machine' : 'cluster', said, ...(leaves ? { leaves: true } : {}) }]
}

function readCommand(words: Word[], start: number, w: Wrapper, texts: Inner[], outerFolder: Word | undefined): Inner[] {
  const end = words.length
  if (w.after !== undefined) {
    // `find … -exec x {} \; -exec y {} +`, `fd … -x y`
    const after = setOf(w.after)
    const out: Inner[] = []
    for (let k = start; k < end; k++) {
      if (words[k].text === null || !after.has(words[k].text!)) continue
      let to = k + 1
      while (to < end && !(words[to].text === ';' || (words[to].text === '+' && words[to - 1].text === '{}'))) to++
      // `-execdir`: in the folder of each file, and not in this one.
      if (to > k + 1) out.push({ kind: 'words', from: k + 1, to, exact: !words[k].text!.endsWith('dir') && !words.slice(k + 1, to).some((x) => x.loose.includes('{}')) })
      k = to
    }
    return out
  }
  const o = w.image ? { next: imageAt(words, start), texts: [], dashes: false, folder: undefined } : readOptions(words, start, w)
  const folder = o.folder ?? outerFolder
  const behind = w.optionsBehind && words[o.next] && !o.dashes ? readOptions(words, o.next + 1, w).texts : []
  const lines = [...texts, ...o.texts, ...behind]
  if (lines.length > 0) return lines.map((l) => ({ ...l, folder }))
  if (w.onlyOptions) return []
  let k = o.next
  let dashes = o.dashes
  if (w.mayStartWith?.test(words[k]?.text ?? '')) {
    const more = readOptions(words, k + 1, w)
    k = more.next
    dashes ||= more.dashes
  }
  if (w.assigns) while (ASSIGNMENT_RE.test(words[k]?.loose ?? '')) k++
  k += w.lead ?? 0
  // `kubectl exec pod -c app -- x`, `mise exec node@22 -- x`
  if (!dashes && (w.dashes || w.lead)) {
    const at = words.findIndex((x, n) => n >= o.next && x.text === '--')
    if (at >= 0 && (w.dashes || words.slice(k, at).every((x, n, all) => isOption(x) || isOption(all[n - 1])))) k = at + 1
    else if (w.dashes) return []
  }
  if (k >= end) return w.lead || w.image ? [{ kind: 'input', exact: true }] : []
  if (w.how === 'each') return words.slice(k).map((x, n) => ({ ...textOf(x, k + n), ...(w.terminal ? { exact: false } : {}) }))
  if (w.how === 'joined') return [{ ...joinedText(words, k, end), folder }]
  const first = words[k]
  // `yarn exec 'x y'`: only a shell can take that word apart.
  if (k === end - 1 && first.text !== null && /\s/.test(first.text.trim())) return [{ ...joinedText(words, k, end), exact: false, folder }]
  if (first.text === null) return [{ kind: 'words', from: k, to: end, folder, exact: false }]
  if (SHELL_WORDS.has(first.text)) return []
  if (w.packages) {
    // A scope, a path or an address: not the name of a program one could type.
    if (!/^(?:[\w][\w.-]*(?:@[\w.^~<>=*-]*)?|(?:~|\.{1,2})?\/[\w./@+-]+)$/.test(first.text) && !(w.files && /^[\w.-]+(?:\/[\w.-]+)+$/.test(first.text))) return []
    const isLookedAt = words.slice(0, k + 1).some((x) => /[@/]/.test(x.loose) && LOOKED_AT_RE.test(x.loose))
    return [{ kind: 'words', from: k, to: end, folder, exact: !isLookedAt }]
  }
  return [{ kind: 'words', from: k, to: end, folder, exact: true }]
}

// ── scripts that the line writes ────────────────────────────────────────────

interface Script {
  text: string
  exact: boolean
  /** What wrote it. */
  by: Set<PlacedCommand>
}

/** What `cat <<EOF`, `echo` and `printf` put into a file. null = another command wrote it. */
function writtenText(c: PlacedCommand, name: string): { text: string; exact: boolean } | null {
  const heredoc = c.redirects.find((r) => r.heredoc)?.heredoc
  if ((name === 'cat' && c.words.length === 1) || name === 'tee') return heredoc ? { text: heredoc.text, exact: heredoc.fixed } : null
  if (name !== 'echo' && name !== 'printf') return null
  return { text: printedText({ name, argv: c.words.map((w) => w.text ?? w.loose) }), exact: c.words.every((w) => w.text !== null && !w.open) }
}

/** The files that commands of the line write, with their texts put together. */
class Scripts {
  private readonly files = new Map<string, Script | null>()
  constructor(private readonly commands: PlacedCommand[]) {}

  /** Asked for each command in turn, before the next one is looked at. */
  write(k: number): void {
    const c = this.commands[k]
    const name = commandBasename(c.words[0]?.loose ?? '')
    const files: Array<{ file: Word; more: boolean }> = c.redirects.flatMap((r) => (r.target && /^(?:>|>>|>\||&>|&>>)$/.test(r.op) ? [{ file: r.target, more: r.op.endsWith('>>') }] : []))
    if (name === 'tee') files.push(...c.words.slice(1).filter((w) => !isOption(w)).map((file) => ({ file, more: c.words.some((w) => /^(?:-a|--append)$/.test(w.loose)) })))
    for (const { file, more } of files) {
      const path = samePath(file.loose)
      const before = more ? this.files.get(path) : undefined
      const written = writtenText(c, name)
      const isNew = !more || !this.files.has(path)
      if (!written || (more && before === null)) this.files.set(path, null)
      else this.files.set(path, { text: (before?.text ?? '') + written.text, exact: written.exact && (before?.exact ?? !more) && isNew !== more, by: new Set([...(before?.by ?? []), c]) })
    }
  }

  /** The text of a file that is started at `k`. */
  of(file: Word, k: number): Script | null {
    const path = samePath(file.loose)
    const script = this.files.get(path)
    if (!script) return null
    const name = baseOf(path)
    const others = this.commands.filter((c, n) => n !== k && !script.by.has(c) && c.words.some((w) => w.loose.includes(name)))
    const moves = this.commands.slice(0, k).some((c) => MOVES_RE.test(c.words[0]?.loose ?? '')) && !path.startsWith('/')
    return { by: script.by, text: script.text, exact: script.exact && !file.open && !moves && others.every((c) => LEAVES_FILE.has(commandBasename(c.words[0].loose))) }
  }
}

const OWN_FOLDER_RE = /\$\(\s*dirname\s+(?:--\s+)?"?\$(?:0|\{0\}|BASH_SOURCE|\{BASH_SOURCE(?:\[0\])?\})"?\s*\)/g
/** The script as a line: `$(dirname "$0")` is the folder it was written to. */
function asLine(text: string, file: Word): string {
  const folder = file.loose.includes('/') ? file.loose.replace(/\/[^/]*$/, '') || '/' : '.'
  return text.replace(/^#![^\n]*(?:\n|$)/, '').replace(OWN_FOLDER_RE, () => folder)
}
/** `#!/usr/bin/env python3` */
const isOtherProgram = (text: string, file: Word): boolean => (/^#!/.test(text) ? !/^#![^\n]*\b(?:ba|z|da|k|a)?sh\b/.test(text) : /\.(?:[cm]?[jt]sx?|py|rb|pl|php|lua)$/.test(file.loose))

// ── the new line ────────────────────────────────────────────────────────────

/** A text that needs nothing around it to stay one piece on the line. */
const ONE_COMMAND_RE = /^[^;&|\n\\#<>(){}!`$]*$/

/** With more commands than this on the line, the texts are not judged each for itself. */
const MAX_APART = 60
/** They choose where the commands behind them work: `docker context use prod`, `kubectl config use-context prod`, `pulumi stack select prod`, `gcloud config set project x`. */
const SELECTS: ReadonlySet<string> = new Set('use use-context set-context select kubectx kubens project get-credentials update-kubeconfig'.split(' '))

/** A name that the text uses and that is set on the line around it: the inner shell may not get it. */
function sharesVariables(text: string, around: string): boolean {
  return [...text.matchAll(/\$\{?[#!]?([A-Za-z_]\w*)/g)].some((m) => new RegExp(String.raw`\b${m[1]}(?:\+?=|\b(?=[^=\n]*\bin\b))|\bread\b[^;\n]*\b${m[1]}\b`).test(around))
}

/** The line with one layer of the wrappers in these places taken off. null = there is none. */
export function unwrapLine(line: string, places: ReadonlySet<Where>): Unwrapped | null {
  const commands = placedCommands(line)
  if (!commands) return null
  const edits: Record<'typed' | 'outer', Edit[]> = { typed: [], outer: [] }
  const edit = (from: number, to: number, typed: string, outer: string): void => {
    edits.typed.push({ from, to, text: typed })
    edits.outer.push({ from, to, text: outer })
  }
  let exact = true
  let script = false
  let otherFolders = false
  let apart: string[] | null = []
  const scripts = new Scripts(commands)
  const heredocs = commands.flatMap((c) => c.redirects.filter((r): r is Redirect & { heredoc: Heredoc } => !!r.heredoc))

  /** A heredoc of the line begins behind this command: a line break in it would begin the text too early. */
  const waits = (c: PlacedCommand, gone: ReadonlySet<Redirect>) => heredocs.some((h) => !gone.has(h) && h.at < c.at && h.heredoc.from > c.at)

  /** Nothing goes in but what stands here, no command of the line sets or moves anything or names a file of it, and what comes out is only looked at. */
  const isOnItsOwn = (c: PlacedCommand, k: number, redirects: Redirect[], text: string, around: string, writers: PlacedCommand[]): boolean => {
    const files = commands.flatMap((x) => (x === c ? [] : [...(writers.includes(x) ? [] : x.words.filter((w) => /[./]/.test(w.loose))), ...x.redirects.flatMap((r) => (r.target ? [r.target] : []))])).map((w) => baseOf(w.loose))
    if (files.some((f) => f.length > 1 && text.includes(f))) return false
    const setsUp = ({ words }: PlacedCommand) => {
      const first = words.find((w) => !SHELL_KEYWORDS.has(w.loose))?.loose ?? ''
      return ASSIGNMENT_RE.test(first) || SHELL_WORDS.has(first) || words.some((w, n) => SELECTS.has(w.loose) || (w.loose === 'set' && words[n - 1]?.loose === 'config'))
    }
    // `x | { …; }`, `x | while read l; do …; done`
    if (commands.slice(0, k + 1).some((x) => x.piped && SHELL_KEYWORDS.has(x.words[0]?.loose ?? ''))) return false
    if (c.piped || c.inside || /\(\s*\)/.test(around) || commands.some((x) => x !== c && setsUp(x))) return false
    const isShown = (from: number): boolean => {
      for (let n = from + 1; commands[n]?.piped; n++) if (!ONLY_SHOWS.has(commandBasename(commands[n].words[0]?.loose ?? '')) || !commands[n].redirects.every(isHarmless)) return false
      return true
    }
    // `for …; do …; done | sh`
    if (commands.some((x, n) => n > k && /^(?:\}|done|fi|esac)$/.test(x.words[0]?.loose ?? '') && !(x.redirects.every(isHarmless) && isShown(n)))) return false
    return isShown(k) && redirects.every(isHarmless)
  }
  /** `2>&1`, `> /dev/null`, or a file that nothing else on the line names. */
  const isHarmless = (r: Redirect): boolean => {
    const file = r.target?.text
    if (r.op === '>&' && /^(?:\d|-)$/.test(file ?? '')) return true
    if (!r.op.includes('>') || !file) return false
    return file === '/dev/null' || (/\.(?:log|txt|out|json)$/.test(file) && line.split(baseOf(file)).length === 2)
  }

  /** A redirect for the outer line. The text of a heredoc is given to the wrapped command, and is judged with it. */
  const withoutText = (r: Redirect): string => (r.heredoc ? ' </dev/null' : ' ' + line.slice(r.at, r.end))
  const textOnly = (r: Redirect): Edit[] => (r.heredoc ? [{ from: r.heredoc.from, to: r.heredoc.to, text: '' }] : [])

  const take = (c: PlacedCommand, k: number): void => {
    const names = c.words.map((w) => w.text ?? '__VELAR_WORD__')
    const keywords = names.findIndex((w) => !SHELL_KEYWORDS.has(w))
    if (keywords < 0) return
    const taken: { used: boolean; replace?: string; folders?: string[] } = { used: false }
    const rest = unwrap(names, [], taken)
    if (rest.length === 0) return
    let at = names.length - rest.length
    // `flock file -c 'text'` is given back as `sh -c 'text'`.
    const flock = names[at] !== rest[0] && rest[0] === 'sh' ? names.indexOf('-c', keywords) : -1
    if (flock > 0) at = flock
    else if (names[at] !== rest[0]) return
    const program = c.words[at]
    const name = versionless(commandBasename(names[at])).replace(/\.(?:cmd|ps1)$/, '')

    const before = c.words.slice(keywords, at)
    const assigned = before.filter((w) => ASSIGNMENT_RE.test(w.loose) && !w.loose.startsWith(PLACE_MARK))
    /** Where this command itself runs: its own wrapper was taken off before. */
    const ranIn = settingIn(before.map((w) => w.loose))
    // `sudo sh -c`, `xargs sh -c`: not the same as the text alone.
    const sameRights = before.every((w, n) => isOption(w) || ASSIGNMENT_RE.test(w.loose) || HARMLESS_PREFIX.has(commandBasename(w.loose)) || /^\d[\d.]*[smhd]?$/.test(w.loose) || isOption(before[n - 1])) && !assigned.some((w) => CHANGES_COMMANDS_RE.test(w.loose)) && !before.some((w) => /^-(?:i|u|S|-ignore-environment|-unset|-split-string)/.test(w.loose))

    const stdin = c.redirects.find((r) => r.op.startsWith('<') && r.op !== '<&' && r.op !== '<>')
    /** What the command reads, when it stands on the line. */
    const input = (): { text: string; exact: boolean; by?: Set<PlacedCommand> } | null => {
      if (!stdin) return null
      if (stdin.heredoc) return { text: stdin.heredoc.text, exact: stdin.heredoc.fixed }
      if (stdin.op === '<<<') return { text: stdin.target!.text ?? stdin.target!.loose, exact: stdin.target!.text !== null }
      return stdin.op === '<' ? scripts.of(stdin.target!, k) : null
    }

    /**
     * Puts a text for a shell in place of the whole command. `used`: the
     * redirect that held it. `by`: the commands that wrote it into a file; they
     * then write an empty one, because the text is judged where it runs.
     * `words`: where the text stands in the command. The other words of the
     * wrapper stay on the outer line: `ssh -o ProxyCommand=… host true`.
     */
    const replaceBy = (told: string, isExact: boolean, { words = [], folder, settings = [], used, by = [], far = [], inThisShell = false }: { words?: Array<{ from: number; to: number }>; folder?: string; settings?: string[]; used?: Redirect; by?: Iterable<PlacedCommand>; far?: FarPlace[]; inThisShell?: boolean } = {}): void => {
      if (told.trim() === '') return
      const placed = withPlace(told, [...ranIn, ...far], line)
      if (placed === null) exact = false
      const text = placed ?? told
      const writers = [...by]
      const gone = new Set([...(used ? [used] : []), ...writers.flatMap((x) => x.redirects.filter((r) => r.heredoc))])
      const kept = c.redirects.filter((r) => r !== used)
      const alone = commands.length === 1 && keywords === 0 && kept.length === 0 && !used?.heredoc
      const lines = [...(assigned.length + settings.length > 0 ? ['export ' + [...assigned.map((w) => line.slice(w.at, w.end)), ...settings].join(' ')] : []), ...[...(taken.folders ?? []), ...(folder === undefined ? [] : [folder])].map((f) => 'cd ' + quote(f)), text]
      const body = lines.join('\n')
      let typed = body
      if (!alone && !(lines.length === 1 && ONE_COMMAND_RE.test(text) && !SHELL_KEYWORDS.has(text.trim().split(/\s/)[0]))) {
        const [open, close] = inThisShell ? ['{', '}'] : ['(', ')']
        if (waits(c, gone) && /[\n#]/.test(body)) {
          // Close to it, and enough to find what must be stopped.
          exact = false
          typed = `${open} ${body.replace(/<<-?/g, '< ').replace(/#/g, '').trim().replace(/\s*\n\s*/g, ' ; ')} ; ${close}`
        } else typed = /[\n#]/.test(body) ? `${open}\n${body.replace(/\n$/, '')}\n${close}` : `${open} ${body}${inThisShell ? ';' : ''} ${close}`
      }
      // `$(( … ))` would be a calculation.
      if (typed.startsWith('(') && line[c.words[keywords].at - 1] === '(') typed = ' ' + typed
      // Two texts for one place: the one that the wrapped command brings along stays.
      const twice = /<</.test(text) ? kept.filter((r) => r.heredoc) : []
      if (twice.length > 0) exact = false
      for (const r of twice) edit(r.heredoc!.from, r.heredoc!.to, '', '')
      const redirects = kept.filter((r) => !twice.includes(r)).map((r) => ' ' + line.slice(r.at, r.end)).join('')
      let rest: string | undefined
      const around = () => (rest ??= applied(line, [{ from: c.at, to: c.end, text: ' ' }, ...(used?.heredoc ? [{ from: used.heredoc.from, to: used.heredoc.to, text: '' }] : []), ...writers.flatMap(emptied)]))
      exact &&= isExact && sameRights && !taken.used && !(!inThisShell && text.includes('$') && sharesVariables(text, around()))
      edits.typed.push({ from: c.words[keywords].at, to: c.end, text: typed + redirects })
      if (words.length > 0) edits.outer.push(...words.map(({ from, to }) => ({ from: c.words[from].at, to: c.words[to - 1].end, text: 'true' })), ...kept.filter((r) => r.heredoc).map((r) => ({ from: r.at, to: r.end, text: withoutText(r) })), ...kept.flatMap(textOnly))
      else edits.outer.push({ from: c.words[keywords].at, to: c.end, text: 'true' + kept.map(withoutText).join('') }, ...kept.flatMap(textOnly))
      if (apart && commands.length <= MAX_APART && isOnItsOwn(c, k, kept, body, around(), writers)) apart.push(body)
      else apart = null
      if (used?.heredoc) edit(used.heredoc.from, used.heredoc.to, '', '')
      script ||= writers.length > 0
      for (const e of writers.flatMap(emptied)) edit(e.from, e.to, e.text, e.text)
    }

    /** A text for a shell, with the words that stand behind it them: `sh -c '… "$1"' name production`. */
    const filled = (text: string, words: Word[]) => withGivenWords(text, { line, name, words, more: taken.used, place: taken.replace })

    const isShell = SHELLS.has(name) && name !== 'busybox' && name !== 'fish'
    if ((isShell || flock > 0) && places.has('here')) {
      const read = flock > 0 ? { next: at + 1, takesText: true, readsInput: false } : readShell(c.words, at + 1)
      if (!read) return
      const first = c.words[read.next]
      if (read.takesText) {
        if (!first) return
        const { text, exact: isSame } = filled(first.text ?? first.loose, c.words.slice(read.next + 1))
        replaceBy(text, first.text !== null && !first.open && isSame, { words: [{ from: read.next, to: isSame ? c.words.length : read.next + 1 }] })
        // What the wrapper is given besides the text is judged with the line itself.
        return
      }
      if (first && !read.readsInput) {
        const script = scripts.of(first, k)
        if (!script) return
        const { text, exact: isSame } = filled(asLine(script.text, first), c.words.slice(read.next))
        replaceBy(text, script.exact && isSame, { by: script.by })
        return
      }
      const given = input()
      if (!given || c.piped) return
      // `bash -s production <<EOF`: `$0` is the shell itself.
      const { text, exact: isSame } = filled(given.text, [program, ...c.words.slice(read.next)])
      replaceBy(text, given.exact && isSame, { used: stdin, by: given.by })
      return
    }
    if (places.has('here')) {
      const sourced = name === 'source' || name === '.'
      const file = sourced ? c.words[at + 1] : program
      if (file && (sourced || file.loose.includes('/'))) {
        const script = scripts.of(file, k)
        if (script && (sourced || !isOtherProgram(script.text, file))) {
          const { text, exact: isSame } = filled(asLine(script.text, file), c.words.slice(sourced ? at + 1 : at))
          replaceBy(text, script.exact && isSame, { by: script.by, inThisShell: sourced })
          return
        }
      }
    }

    const found = readWrapper(c.words, at, name)
    if (found?.where === 'container') {
      const engine = engineSet(commands.slice(0, k), c.words.slice(0, at))
      if (engine !== undefined) Object.assign(found, { where: 'there', far: [{ kind: 'machine', said: [hostOfEngine(engine)], leaves: true }] })
    }
    if (!found || !places.has(found.where)) return
    const [first] = found.inner
    found.far = goingTo(found.far, found.inner.some((i) => (i.kind === 'input' ? input()?.exact === false : c.words.slice(i.from, i.to).some((w) => w.text === null))))
    if (found.otherFolders) {
      otherFolders = true
      exact = false
    }
    // Something else can come in through a pipe: `tar cz . | ssh host 'cat > x'`.
    if (found.where !== 'here' && (c.inside || commands.slice(0, k + 1).some((x) => x.piped) || (stdin && first.kind !== 'input' && !stdin.heredoc && stdin.op !== '<<<'))) exact = false
    const settings = settingsOf(c.words.filter((_, n) => n > at && !found.inner.some((i) => i.kind !== 'input' && n >= i.from && n < i.to)))
    if (!settings) exact = false
    if (found.inner.length === 1 && first.kind === 'words') {
      const from = c.words[first.from]
      const last = c.words[first.to - 1]
      const end = c.words[c.words.length - 1].end
      // `npx 2>/dev/null x`
      if (c.redirects.some((r) => (r.at > program.at && r.at < from.at) || (r.at > last.end && r.at < end))) return
      const packaged = found.packages && from.text !== null ? versionless(from.text) : undefined
      const versioned = packaged === undefined ? undefined : (PROGRAM_OF[packaged] ?? packaged)
      const place = found.far.length > 0 && asksWhere(line) && !isForText(c.words.slice(first.from, first.to)) ? [placeSetting([...ranIn, ...found.far])] : []
      const given = [...(first.folder ? ['-C', line.slice(first.folder.at, first.folder.end)] : []), ...(settings ?? []), ...place]
      const before = given.length > 0 ? `env ${given.join(' ')} ` : ''
      // The new line holds the same words in the same place: there is nothing to judge apart.
      apart = null
      exact &&= first.exact && !(found.where === 'there' && LOOKS_AT_PLACE_RE.test(line.slice(from.at, last.end)))
      // npm and the like may hand the words to a shell once more: `npx vitest -t '$(…)'` would then run it.
      if (found.packages && !/^(?:uvx?|pipx)$/.test(commandBasename(program.text ?? '')) && c.words.slice(first.from, first.to).some((w) => /`|\$[({\w]/.test(w.text ?? ''))) exact = false
      const renamed = versioned !== undefined && versioned !== from.text
      edits.typed.push({ from: program.at, to: renamed ? from.end : from.at, text: before + (renamed ? versioned : '') })
      if (end > last.end) edits.typed.push({ from: last.end, to: end, text: '' })
      edits.outer.push({ from: from.at, to: c.end, text: 'true' + c.redirects.filter((r) => r.at > from.at).map(withoutText).join('') }, ...c.redirects.flatMap(textOnly))
      return
    }
    if (first.kind === 'input') {
      const given = input()
      if (given && !c.piped) replaceBy(given.text, given.exact && !(found.where === 'there' && LOOKS_AT_PLACE_RE.test(given.text)), { settings: settings ?? [], used: stdin, by: given.by, far: found.far })
      return
    }
    const text = found.inner.map((i) => (i.kind === 'text' ? i.text : i.kind === 'words' ? line.slice(c.words[i.from].at, c.words[i.to - 1].end) : '')).join('\n')
    const { folder } = first
    replaceBy(text, found.inner.every((i) => i.exact) && (folder === undefined || folder.text !== null) && !(found.where === 'there' && LOOKS_AT_PLACE_RE.test(text)), { folder: folder?.loose, settings: settings ?? [], far: found.far, words: found.inner.flatMap((i) => (i.kind === 'input' ? [] : [{ from: i.from, to: i.to }])) })
  }

  commands.forEach((c, k) => {
    if (c.words.length > 0) take(c, k)
    scripts.write(k)
  })
  if (edits.typed.length === 0) return null
  const typed = applied(line, edits.typed)
  return typed === line ? null : { typed, outer: applied(line, edits.outer), exact, apart, script, otherFolders }
}

/** A command that wrote a script, writing nothing: `cat > x.sh </dev/null`, `: > x.sh`. */
function emptied(c: PlacedCommand): Edit[] {
  const heredoc = c.redirects.find((r) => r.heredoc)
  if (heredoc) return [{ from: heredoc.at, to: heredoc.end, text: '</dev/null' }, { from: heredoc.heredoc!.from, to: heredoc.heredoc!.to, text: '' }]
  return [{ from: c.words[0].at, to: c.words[0].end, text: ':' }, ...c.words.slice(1).map((w) => ({ from: w.at, to: w.end, text: '' }))]
}

/** A wrapper inside `$(…)` of another one waits for the next round. */
function applied(line: string, edits: Edit[]): string {
  let out = ''
  let done = 0
  for (const e of [...edits].sort((x, y) => x.from - y.from || y.to - x.to)) {
    if (e.from < done) continue
    out += line.slice(done, e.from) + e.text
    done = e.to
  }
  return out + line.slice(done)
}
