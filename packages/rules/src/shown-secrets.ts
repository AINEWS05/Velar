import type { NormalizedOperation } from '@usevelar/shared'
import { positionals } from './coverage-rules'
import { ofUrl, optionValue, toolArgv } from './data-loss'
import { withStarted } from './on-the-line'
import { showsHelp } from './rehearsal'
import type { LineStep, ShellCommand } from './shell-analysis'
import { stepsOf, VIEW_OF } from './shell-rules'

/**
 * Commands that print a secret out of a store (2026-12-29): `op read op://…`,
 * `aws secretsmanager get-secret-value`, `kubectl get secret -o yaml`. What an
 * agent sees on the screen goes to its model and into its logs. Handed straight
 * on (`DB_PASSWORD=$(op read …) npm start`), nobody sees it: that is only
 * recorded. A store on this machine goes through.
 */

const set = (words: string): ReadonlySet<string> => new Set(words.split(' '))

interface Shows {
  /** Options that take the next word, as far as they can stand between the words below. */
  valued: ReadonlySet<string>
  /** The words that are no options, joined by blanks. */
  words: RegExp
  /** What the options say. true = the secret itself is printed. */
  prints?: (argv: string[], words: string[]) => boolean
}

const option = (argv: string[], short: string | null, ...long: string[]): string | undefined => optionValue(argv, short, long)
/** `--query ARN` leaves out the secret. No `--query` = everything. */
const asksFor = (argv: string[], value: RegExp): boolean => {
  const query = option(argv, null, '--query')
  return query === undefined || value.test(query) || /[*@]|^\[?\]?$/.test(query)
}

const KUBECTL: Shows = {
  valued: set('-n --namespace --context --cluster --user --kubeconfig -s --server --token --as --as-group -l --selector -f --filename -o --output --field-selector --request-timeout --template --sort-by --chunk-size'),
  words: /^get [\w.,/-]*(?<![\w-])secrets?(?![\w-])/,
  prints: (argv) => {
    const format = argv.map((w) => /^-o=?(.+)$/.exec(w)?.[1]).find(Boolean) ?? option(argv, '-o', '--output') ?? (option(argv, null, '--template') === undefined ? '' : 'go-template')
    if (/^(?:yaml|json)$/.test(format)) return true
    // `{.metadata.name}` shows no secret; a template in a file is not known.
    const template = format.includes('=') ? format.slice(format.indexOf('=') + 1) : (option(argv, null, '--template') ?? '')
    return /^(?:jsonpath|go-template|custom-columns|template)/.test(format) && (/(?<!meta)data|\{\s*[.@$]?\s*\}|\[\*\]\s*\}/i.test(template) || format.includes('-file') || template.includes('$'))
  },
}

const TOOLS: Record<string, Shows> = {
  aws: {
    valued: set('--profile --region --output --endpoint-url --query --color --ca-bundle --cli-read-timeout --cli-connect-timeout --cli-binary-format'),
    words: /^(?:secretsmanager (?:batch-)?get-secret-value|ssm get-parameter(?:s|s-by-path|-history)?)(?= |$)/,
    prints: (argv, words) => (words[0] !== 'ssm' || argv.includes('--with-decryption')) && !argv.includes('--generate-cli-skeleton') && asksFor(argv, /secret|value|parameters?\b/i),
  },
  gcloud: { valued: set('--project --account --configuration --format --secret --location --impersonate-service-account --verbosity --billing-project'), words: /^(?:(?:alpha|beta) )?secrets versions access(?= |$)/ },
  az: {
    valued: set('--vault-name -n --name --id --version --subscription -o --output --query'),
    words: /^keyvault secret show(?= |$)/,
    prints: (argv) => option(argv, '-o', '--output') !== 'none' && asksFor(argv, /value/i),
  },
  vault: {
    valued: set(''),
    // `vault read sys/health` is no secret.
    words: /^(?:kv get|read)(?= |$)/,
    prints: (argv, words) =>
      !argv.some((w) => /^--?(?:h|help)$/.test(w)) &&
      (words[0] === 'kv' || /(?:^|\/)(?:secrets?|kv|data|creds|cubbyhole|static-creds)(?:\/|$)/.test(words[1] ?? '') || argv.some((w) => /^--?field=.*(?:token|pass|secret|key)/i.test(w))),
  },
  op: {
    valued: set('--account --session --config --vault --fields --format --cache'),
    words: /^(?:read|item get|document get)(?= |$)/,
    prints: (argv, words) => words[0] !== 'item' || argv.some((w) => w === '--reveal' || w === '--reveal=true' || w === '--otp'),
  },
  firebase: { valued: set('--project -P --account --config -c --token'), words: /^functions:secrets:access(?= |$)/ },
  kubectl: KUBECTL,
  oc: KUBECTL,
  k: KUBECTL,
}

/** The server that the command or the line names is on this machine. */
function isOwnStore(c: ShellCommand, argv: string[]): boolean {
  const url = argv[0] === 'aws' ? (option(argv, null, '--endpoint-url') ?? c.places?.AWS_ENDPOINT_URL) : argv[0] === 'vault' ? (option(argv, null, '-address', '--address') ?? c.places?.VAULT_ADDR) : undefined
  return !!url && ofUrl(url).place === 'here'
}

function printsSecret(c: ShellCommand): boolean {
  const argv = toolArgv(c)
  const tool = Object.prototype.hasOwnProperty.call(TOOLS, argv[0]) ? TOOLS[argv[0]] : undefined
  if (!tool) return false
  const words = positionals(argv, tool.valued)
  if (!tool.words.test(words.join(' ')) || words[words.length - 1] === 'help' || argv.some((w) => w === '--help') || showsHelp({ ...c, name: argv[0], argv })) return false
  return (tool.prints?.(argv, words) ?? true) && !isOwnStore(c, argv)
}

// ── where it goes ───────────────────────────────────────────────────────────

/** They print a count, a sum or names, and nothing of what they read. */
function printsNothingOfIt(c: ShellCommand): boolean {
  if (/^(?:wc|cksum|md5sum|b2sum|sha\d*sum|shasum|true|out-null)$/.test(c.name)) return true
  if (c.name === 'grep') return c.argv.some((w) => /^-[a-zA-Z]*[cq]/.test(w) || w === '--quiet' || w === '--count')
  return c.name === 'jq' && c.argv.some((w) => /(?:^|[|.]\s*|\s)(?:keys|length|type)\s*$/.test(w))
}

/** They take a secret on stdin and keep it: another store, a login, the clipboard. */
function takesIt(c: ShellCommand): boolean {
  const said = c.argv.slice(1).join(' ')
  if (/^(?:pbcopy|xclip|xsel|wl-copy|clip|read)$/.test(c.name)) return !/(?:^|\s)-o\b|--output/.test(said)
  if (/^(?:docker|podman|nerdctl|helm|oras|crane|skopeo|buildah|gh|glab)$/.test(c.name) && /(?:^|\s)login(?:\s|$)/.test(said)) return true
  if (/^(?:kubectl|oc|k)$/.test(c.name)) return /(?:^|\s)(?:create|apply|replace)(?:\s|$)/.test(said) && !/(?:^|\s)-o/.test(said)
  return /^(?:gh|glab|vercel|wrangler|npx|pnpm|firebase|gcloud|fly|flyctl|ssh-add)$/.test(c.name) && /(?:^|\s)(?:secrets? (?:set|put|import)|env add|functions:secrets:set|secrets (?:create|versions add)|variable set|-)(?:\s|$)/.test(said)
}

/** `> /dev/null`, not `2> /dev/null`: the text behind the command, up to the next one. */
function isThrownAway(step: LineStep, line: string): boolean {
  const word = step.command.argv.slice(1).filter((w) => !w.startsWith('-') && line.includes(w)).pop() ?? step.command.argv[0]
  const behind = line.split(word).slice(1)
  if (behind.some((rest) => /^[^;\n]*\|\s*out-null\b/i.test(rest))) return true
  if (!step.targets.some((t) => /^(?:\/dev\/null|\$null|nul)$/i.test(t))) return false
  return behind.some((rest) => /(?<!\d)(?:&|1)?>>?\s*(?:\/dev\/null|\$null|nul)\b/i.test(rest.split(/[;|\n]|&&/)[0]))
}

/** Nothing behind it in the pipe takes the text away. A command that is not known can print it. */
const reachesScreen = (step: LineStep, line: string): boolean =>
  !isThrownAway(step, line) && !step.stages.slice(step.stages.indexOf(step.command) + 1).some((c) => printsNothingOfIt(c) || takesIt(c))

const PRINTERS = /^(?:echo|printf|print|cat|tee|head|tail|jq|yq|base64|sed|awk|grep|tr|cut|xxd|od|column|write-output|write-host)$/

/**
 * What stands in front of `$(…)` in its own command: `echo "key: `, `V=`,
 * `curl -H "Authorization: Bearer `.
 */
function headOf(text: string): string {
  const frames = [{ from: 0, quote: '', at: 0, tick: false }]
  for (let i = 0; i < text.length; i++) {
    const f = frames[frames.length - 1]
    const c = text[i]
    if (f.quote === "'") {
      if (c === "'") f.quote = ''
    } else if (c === '\\') i++
    else if (c === '`') f.tick ? frames.pop() : frames.push({ from: i + 1, quote: '', at: 0, tick: true })
    else if (c === '$' && text[i + 1] === '(') frames.push({ from: ++i + 1, quote: '', at: 0, tick: false })
    else if (c === '"') f.quote = f.quote === '"' ? '' : '"'
    else if (f.quote === '"') continue
    else if (c === "'") Object.assign(f, { quote: "'", at: i })
    else if (c === '(') frames.push({ from: i + 1, quote: '', at: 0, tick: false })
    else if (c === ')') frames.length > 1 && frames.pop()
    else if (/[;|&\n{]/.test(c)) f.from = i + 1
  }
  const f = frames[frames.length - 1]
  // `sh -c 'echo $(…)'`
  if (f.quote === "'") return headOf(text.slice(f.at + 1))
  return text.slice(f.from).trim()
}

const NAME_BEFORE_RE = /(?:^|\s)([A-Za-z_]\w*)\+?=(?:"[^"]*|\S*)$/
const LEADING_RE = /^(?:(?:if|then|do|else|elif|while|until|!|time|sudo|command|[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|\S*))\s+)+/

/** The variables in a text: `$V`, `${V}`, `${V%x}`; not `${#V}`, `${V:+set}` and `${V:0:4}`. In small letters, for PowerShell. */
const usedIn = (text: string): string[] => [...text.matchAll(/\$(?:env:)?(?:(\w+)|\{(\w+)(?!\w|:?\+|:\s*\d+\s*:\s*[1-6]\}))/gi)].map((m) => (m[1] ?? m[2]).toLowerCase())

/** One of the commands that print puts the variable on the screen. */
function isPrinted(name: string, steps: LineStep[], line: string): boolean {
  const names = new Set([name.toLowerCase()])
  const holds = (text: string) => usedIn(text).some((n) => names.has(n))
  // `H="Bearer $V"`
  const assigned = [...line.matchAll(/(?:^|[\s;&(])\$?([A-Za-z_]\w*)\s?=\s?("[^"]*"|[^\s;&|]+)/g)].map((m) => ({ name: m[1].toLowerCase(), used: usedIn(m[2]) }))
  for (let round = 0; round < 3; round++) for (const a of assigned) if (a.used.some((n) => names.has(n))) names.add(a.name)
  if (steps.some((s) => s.command.name === 'printenv' && names.has((s.command.argv[1] ?? '').toLowerCase()) && reachesScreen(s, line))) return true
  // `${V:+set}` and `${V:0:4}` look like `$V` in the words of a command.
  if (!holds(line)) return false
  if (steps.some((s) => s.command.name === 'set' && s.command.argv.some((w) => /^-[a-z]*x/.test(w)))) return true
  return steps.some((s) => PRINTERS.test(s.command.name) && s.targets.length === 0 && holds([...s.command.argv.slice(1), s.input ?? ''].join(' ')) && reachesScreen(s, line))
}

/** The output of `$(inner)` ends on the screen. */
function captureIsShown(inner: string, steps: LineStep[], line: string, depth = 0): boolean {
  if (depth > 4) return true
  const pieces = line.split(inner)
  let before = ''
  for (const piece of pieces.slice(0, -1)) {
    before += piece
    const opened = /(?:\$\(|`|<\()\s*$/.exec(before)
    if (opened) {
      const text = before.slice(0, opened.index)
      const heredoc = shellHeredocAt(steps, inner)
      const head = headOf(text)
      const name = NAME_BEFORE_RE.exec(head)?.[1]
      if (name !== undefined) {
        if (isPrinted(name, steps, line)) return true
      } else {
        const first = /^\S+/.exec(head.replace(LEADING_RE, ''))?.[0].replace(/^.*\//, '').toLowerCase() ?? ''
        const by = heredoc ?? (PRINTERS.test(first) ? steps.filter((s) => s.command.name === first && (s.command.stdinFromOutput || (s.command.origins ?? []).some((o) => o !== 'fixed'))) : [])
        if (by.some((s) => s.targets.length === 0 && reachesScreen(s, line) && (s.command.captured === undefined || captureIsShown(s.command.captured, steps, line, depth + 1)))) return true
      }
    }
    before += inner
  }
  return false
}

/** `cat <<EOF … $(inner) … EOF`: the commands that print the text. */
function shellHeredocAt(steps: LineStep[], inner: string): LineStep[] | undefined {
  const by = steps.filter((s) => s.input?.includes(inner) && s.command.stdinFromOutput === undefined)
  return by.length > 0 ? by.filter((s) => PRINTERS.test(s.command.name)) : undefined
}

let lastLine: NormalizedOperation | undefined
let lastAnswer = false

/** A command of the line prints a secret on the screen, or into a file that lies open. */
export function showsSecret(op: NormalizedOperation): boolean {
  const line = VIEW_OF.get(op) ?? op
  if (line !== lastLine) {
    lastLine = line
    const text = line.command as string
    const steps = stepsOf(line)
    lastAnswer = steps.some((s) => {
      if (!withStarted([s.command]).some(printsSecret)) return false
      const { captured } = s.command
      // `$v = op read …` of PowerShell
      const kept = captured === undefined ? new RegExp(String.raw`\$(?:env:)?([\w]+)\s*=\s*[($&\s]*${s.command.argv[0].replace(/[^\w.-]/g, '.')}(?![\w-])`, 'i').exec(text)?.[1] : undefined
      if (kept !== undefined) return isPrinted(kept, steps, text) || new RegExp(String.raw`(?:^|[;\n])\s*(?:(?:write-(?:output|host)|echo)\b[^;\n|]*)?\$(?:env:)?${kept}\b[^=;\n|]*(?:$|[;\n|])`, 'i').test(text)
      if (captured === undefined) return reachesScreen(s, text)
      if (s.stages.some((c) => c.name === 'tee' && c.argv.some((w) => /^\/dev\/(?:stderr|tty|fd\/2)$/.test(w)))) return true
      return captureIsShown(captured, steps, text)
    })
  }
  return lastAnswer
}
