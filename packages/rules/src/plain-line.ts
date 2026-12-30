import { placedCommands, type PlacedCommand, type Word } from './line-reader'
import { commandBasename, matchParen, SHELL_KEYWORDS, unwrap } from './shell-analysis'

/**
 * One line, many ways to write it (2026-12-29):
 *
 *   /usr/bin/git push          "git" 'push'           git \⏎ push
 *   git --no-pager push        V=push; git "$V"       LANG=C git push
 *   kubectl -n x apply …       python3 -c'…'          x=$(git push)
 *
 * All of them do the same, and the rules should not have to know them all. So
 * the line is written once more in its plainest form, and that is judged in
 * its place. Only what is sure to be the same is changed: when something else
 * on the line could give it another meaning, it stays as it was typed.
 */

interface Edit { from: number; to: number; text: string }

const PLAIN_RE = /^[\w@%+=:,./-]+$/
const ASSIGNMENT_RE = /^[A-Za-z_]\w*\+?=/
const quote = (w: string) => (PLAIN_RE.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`)
const words = (s: string): ReadonlySet<string> => new Set(s.split(' '))

/** Folders of the system: a program there is the one that its bare name means. */
const SYSTEM_PATH_RE = /^\/(?:usr\/(?:local\/)?|opt\/homebrew\/)?s?bin\/(?=[\w.+-]+$)/
/** Set in front of a command, they change the language, the time zone or the colours. */
const LOOKS_ONLY_RE = /^(?:LANG|LANGUAGE|LC_[A-Z]+|TZ|TERM|COLUMNS|LINES|NO_COLOR|FORCE_COLOR|CLICOLOR(?:_FORCE)?)=/

/** Options of a program that stand before its first word. They go behind its words, where the rules look for them. */
interface Global {
  valued: ReadonlySet<string>
  bare: ReadonlySet<string>
  /** They only change what is printed, or how long it waits: left out. The first ones take a value. */
  quiet: ReadonlySet<string>
  quietBare: ReadonlySet<string>
  /** A letter that says something else behind the words: `docker -c prod stack deploy -c a.yml shop`. It is written out. */
  written?: Record<string, string>
}
const global = (valued: string, bare = '', quiet = '', quietBare = ''): Global => ({ valued: words(valued), bare: words(bare), quiet: words(quiet), quietBare: words(quietBare) })
const DOCKER: Global = { ...global('-c --context -H --host --config --connection --url --root', '--tls --tlsverify --remote', '-l --log-level --identity --runroot --storage-driver --storage-opt', '-D --debug'), written: { '-c': '--context' } }
const KUBE = global('-n --namespace --context --cluster --kubeconfig -s --server --token --user --as --as-group --certificate-authority', '--insecure-skip-tls-verify', '--request-timeout -v --v --cache-dir', '--warnings-as-errors')
const GLOBALS: Record<string, Global> = {
  kubectl: KUBE,
  oc: KUBE,
  helm: global('-n --namespace --kube-context --kubeconfig --registry-config --repository-config --repository-cache', '', '', '--debug'),
  docker: DOCKER,
  podman: DOCKER,
  nerdctl: DOCKER,
  npm: global('--prefix -C -w --workspace --registry --userconfig', '-y --yes --workspaces -ws -iwr --include-workspace-root', '--loglevel --cache', '-s --silent -q --quiet -d --verbose'),
  pnpm: global('-C --dir -F --filter', '-r --recursive -w --workspace-root', '--reporter --loglevel', '-s --silent --color --no-color'),
  yarn: global('--cwd --registry', '', '--cache-folder', '-s --silent --verbose --offline'),
  aws: global('--profile --region --endpoint-url --ca-bundle', '--no-verify-ssl --no-sign-request', '--output --query --color --cli-read-timeout --cli-connect-timeout', '--no-cli-pager --debug --no-paginate'),
  // The others stay in front: behind `gcloud run` they would stand between its words.
  gcloud: global('', '', '--format --verbosity', ''),
  vercel: global('--cwd -S --scope -t --token -A --local-config -Q --global-config', '', '', '-d --debug --no-color'),
}
/** What follows these belongs to another program: the options stay right behind them. */
const RUNS_OTHERS = words('exec run x dlx debug rsh create')

/** `git -c name=value`: names that change nothing but what one sees. */
const GIT_LOOKS_RE = /^(?:color\.[\w.]+|core\.(?:quotepath|abbrev)|advice\.\w+|user\.(?:name|email)|commit\.gpgsign|column\.\w+|log\.(?:date|decorate|abbrevcommit)|init\.defaultbranch)=|^core\.pager=(?:cat|less|more|true)?$/i

/** Options whose value may stand right behind the letter: `python3 -c'…'`. */
const ATTACHED: Record<string, RegExp> = {
  python: /^-c(?=.)/, python3: /^-c(?=.)/, perl: /^-e(?=.)/, ruby: /^-e(?=.)/,
  sed: /^-e(?=.)/, grep: /^-e(?=.)/, egrep: /^-e(?=.)/, rg: /^-e(?=.)/,
  cp: /^-t(?=.)/, mv: /^-t(?=.)/, install: /^-t(?=.)/, tar: /^-C(?=.)/, psql: /^-c(?=.)/, mysql: /^-e(?=.)/,
  kubectl: /^-[nl](?=.)/, oc: /^-[nl](?=.)/, helm: /^-[nf](?=.)/, curl: /^-[TdFHX](?=.)/,
  // `-ti` are two options, `-tlocalhost:5000/web` is the name of an image.
  docker: /^-t(?=[\w.-]*[:/])/, podman: /^-t(?=[\w.-]*[:/])/, nerdctl: /^-t(?=[\w.-]*[:/])/,
}

/** A letter that says the same as a word that the rules know. */
const LONG: Record<string, Record<string, string>> = { netlify: { '-p': '--prod' }, ntl: { '-p': '--prod' } }

/** They only print what they are given. */
const SHOWS = words('echo printf')
/** These read their words anew, or set variables in a way that the text does not show. */
const SETS_ANEW = words('eval source . read mapfile readarray getopts unset let trap set')
const setsAnew = (line: string, commands: PlacedCommand[]): boolean => /(?<![${])\bIFS\b/.test(line) || commands.some((c) => SETS_ANEW.has(c.words.find((w) => !SHELL_KEYWORDS.has(w.loose))?.loose ?? ''))
/** Variables that programs look at when they are set before: `DATABASE_URL=x; npx prisma …`. */
const LOOKED_AT_RE = /^(?:PATH|HOME|IFS|ENV|SHELL|USER|PWD|OLDPWD|TMPDIR|CDPATH|EDITOR|VISUAL|PAGER|CI|BASH\w*|LD_\w+|DYLD_\w+|(?:GIT|NODE|NPM|npm|PNPM|PYTHON|PERL|RUBY|JAVA|DOCKER|COMPOSE|KUBE|HELM|AWS|GOOGLE|GCP|CLOUDSDK|AZURE|ARM|TF|PULUMI|VERCEL|NETLIFY|FLY|HEROKU|GH|GITHUB|GITLAB|PG|MYSQL|REDIS|REDISCLI|VALKEYCLI|MONGO|DATABASE|DB|DIRECT|POSTGRES|SSH|CURL|HTTP|HTTPS|ALL|NO|http|https|all|no|VELAR|CLAUDE|ANTHROPIC|OPENAI|CODEX|COPILOT|XDG)_\w+|PG[A-Z]+|KUBECONFIG|VERCEL|CC|CXX|CPP|LD|AR|AS|NM|FC|LEX|YACC|MAKE|MAKEFILES|\w*FLAGS|\w+_(?:URL|URI|DSN|HOST|TOKEN|KEY|SECRET|PASSWORD))$/

function applied(line: string, edits: Edit[]): string {
  let out = ''
  let done = 0
  // What is put in comes before what is changed behind it: `docker --context x exec \⏎ web …`.
  const isPutIn = (e: Edit) => (e.from === e.to ? 0 : 1)
  for (const e of [...edits].sort((x, y) => x.from - y.from || isPutIn(x) - isPutIn(y) || y.to - x.to)) {
    if (e.from < done) continue
    out += line.slice(done, e.from) + e.text
    done = e.to
  }
  return out + line.slice(done)
}

/** Where the program stands among the words, behind `sudo`, `env A=1`, `then`. -1 = not known. */
function programAt(c: PlacedCommand): number {
  const names = c.words.map((w) => w.text ?? '__VELAR_WORD__')
  const rest = unwrap(names, [], { used: false })
  const at = names.length - rest.length
  return rest.length > 0 && names[at] === rest[0] ? at : -1
}

/** The words without quotes that say nothing, without system folders, and with the options where they are expected. */
function simplerWords(line: string, commands: PlacedCommand[]): Edit[] {
  const edits: Edit[] = []
  const renames = /(?:^|[\s;&|({])(?:alias\s+\S+=|function\s+\w|[\w-]+\s*\(\s*\)\s*[{(])/.test(line)
  const setsPath = /\bPATH\b/.test(line)
  for (const c of commands) {
    const keyword = SHELL_KEYWORDS.has(c.words[0]?.loose) && /^(?:for|select|case|function|\[\[)$/.test(c.words[0].loose)
    const at = keyword ? -1 : programAt(c)
    const parts = [...c.words, ...c.redirects].sort((x, y) => x.at - y.at)
    parts.forEach((p, k) => {
      const gap = k > 0 ? line.slice(parts[k - 1].end, p.at) : ''
      if (gap.includes('\\') && /^(?:[ \t]|\\\n)+$/.test(gap)) edits.push({ from: parts[k - 1].end, to: p.at, text: ' ' })
    })
    const spelled = (w: Word, isProgram: boolean): void => {
      if (w.text === null || w.open || !PLAIN_RE.test(w.text) || !/^(?:[\s;&|)]|$)/.test(line.slice(w.end, w.end + 1))) return
      // `type C:\proj\.env`: a path of Windows, whatever bash makes of it.
      if (/^["']?(?:[A-Za-z]:|\.{1,2})\\|\\\./.test(line.slice(w.at, w.end))) return
      const isPath = isProgram && !renames && !setsPath && SYSTEM_PATH_RE.test(w.text)
      const text = isPath ? w.text.replace(SYSTEM_PATH_RE, '') : w.text
      if (text === line.slice(w.at, w.end)) return
      // `"if"` is the name of a program, `\rm` is not the alias.
      if (isProgram && (renames || SHELL_KEYWORDS.has(text) || ASSIGNMENT_RE.test(text))) return
      edits.push({ from: w.at, to: w.end, text })
    }
    c.words.forEach((w, k) => spelled(w, k === at || (at >= 0 && k < at && SYSTEM_PATH_RE.test(w.text ?? ''))))
    for (const r of c.redirects) if (r.target) spelled(r.target, false)
    if (at < 0) continue

    const looks = c.words.findIndex((w) => !SHELL_KEYWORDS.has(w.loose))
    for (let k = looks; k < at && ASSIGNMENT_RE.test(c.words[k].loose); k++) {
      if (LOOKS_ONLY_RE.test(c.words[k].loose) && c.words[k].text !== null) edits.push({ from: c.words[k].at, to: c.words[k + 1].at, text: '' })
    }

    const name = commandBasename(c.words[at].text ?? '')
    const attached = ATTACHED[name]
    if (attached) {
      for (const w of c.words.slice(at + 1)) {
        const source = line.slice(w.at, w.end)
        if (source === '--') break
        if (attached.test(source) && !/^-\w[\s=]/.test(source)) edits.push({ from: w.at + 2, to: w.at + 2, text: ' ' })
      }
    }
    for (const w of c.words.slice(at + 1)) {
      const long = LONG[name]?.[w.text ?? '']
      if (long) edits.push({ from: w.at, to: w.end, text: long })
    }
    // `git commit -m"text"`, `-am"text"`
    if (name === 'git' && /^(?:commit|tag|merge)$/.test(c.words.slice(at + 1).find((w) => !w.loose.startsWith('-'))?.text ?? '')) {
      for (const w of c.words.slice(at + 1)) {
        const m = /^-(?:a?s?|s?a?)m(?=["'\w])/.exec(line.slice(w.at, w.end))
        if (m) edits.push({ from: w.at + m[0].length, to: w.at + m[0].length, text: ' ' })
      }
    }
    if (name === 'node') c.words.forEach((w, k) => k > at && w.text === '--input-type' && c.words[k + 1] && edits.push({ from: w.end, to: c.words[k + 1].at, text: '=' }))
    if (name === 'git') edits.push(...gitOptions(line, c, at))
    else if (GLOBALS[name]) edits.push(...behindTheWords(line, c, at, GLOBALS[name]))
  }
  return edits
}

/** `git --no-pager -c color.ui=never -C . log` is `git log`. */
function gitOptions(line: string, c: PlacedCommand, at: number): Edit[] {
  const edits: Edit[] = []
  const drop = (from: number, to: number) => edits.push({ from: c.words[from - 1].end, to: c.words[to].end, text: '' })
  for (let k = at + 1; k < c.words.length; k++) {
    const w = c.words[k].text
    if (w === null || !w.startsWith('-')) break
    const value = c.words[k + 1]?.text ?? null
    if (/^(?:--no-pager|-P|--no-optional-locks|--no-advice)$/.test(w)) drop(k, k)
    else if (w === '-c' || w === '-C') {
      if (value === null) break
      if (w === '-C' ? /^\.\/?$/.test(value) : GIT_LOOKS_RE.test(value)) drop(k, k + 1)
      k++
    } else if (!w.includes('=')) break
  }
  return edits.length > 0 && c.redirects.every((r) => r.at > c.words[at].end) ? edits : []
}

/** `kubectl -n production apply -f x` is `kubectl apply -n production -f x`. */
function behindTheWords(line: string, c: PlacedCommand, at: number, g: Global): Edit[] {
  const kept: string[] = []
  let k = at + 1
  for (; k < c.words.length; k++) {
    const { text, loose } = c.words[k]
    if (!loose.startsWith('-')) break
    if (text === null && !loose.includes('=')) return []
    const eq = loose.indexOf('=')
    const name = eq > 0 ? loose.slice(0, eq) : loose
    const from = c.words[k].at
    const isQuiet = g.quiet.has(name)
    if (g.valued.has(name) || isQuiet) k += eq > 0 ? 0 : 1
    else if (g.quietBare.has(name)) continue
    else if (!g.bare.has(name)) return []
    // `pnpm -C . x`: the folder it is in.
    const stays = /^(?:-C|--dir|--cwd|--prefix)$/.test(name) && /^\.\/?$/.test(eq > 0 ? loose.slice(eq + 1) : (c.words[k]?.text ?? ''))
    if (!isQuiet && !stays && c.words[k]) kept.push((g.written?.[name] ?? line.slice(from, from + name.length)) + line.slice(from + name.length, c.words[k].end))
  }
  if (k === at + 1 || k >= c.words.length) return []
  // A redirect between them: `kubectl -n x > a.txt get pods`
  if (c.redirects.some((r) => r.at < c.words[k].at)) return []
  const taken = { from: c.words[at].end, to: c.words[k - 1].end, text: '' }
  // `aws --region x ec2 … help`, `helm -n x uninstall --help`: it only shows how to use it.
  if (kept.length === 0 || (/^(?:help|--help|-h)$/.test(c.words[c.words.length - 1].text ?? '') && !c.words.some((w) => w.text === '--'))) return [taken]
  const isName = (w: Word | undefined) => !!w && w.text !== null && /^[\w@][\w@./:-]*$/.test(w.text)
  if (!isName(c.words[k])) return []
  let last = k
  while (!RUNS_OTHERS.has(c.words[last].text!) && isName(c.words[last + 1])) last++
  // To the end, or in front of what belongs to another program.
  if (!RUNS_OTHERS.has(c.words[last].text!)) {
    const dashes = c.words.findIndex((w, n) => n > last && w.text === '--')
    last = (dashes < 0 ? c.words.length : dashes) - 1
  }
  return [taken, { from: c.words[last].end, to: c.words[last].end, text: ' ' + kept.join(' ') }]
}

/** The places of `$V` and `${V}` in a word. null = one of them is more than that (`${V%x}`), or not to be told. */
function placesOf(line: string, name: string, from: number, to: number): Array<{ from: number; to: number; quoted: boolean }> | null {
  const out: Array<{ from: number; to: number; quoted: boolean }> = []
  let quoted = false
  for (let i = from; i < to; i++) {
    const c = line[i]
    if (c === '\\') i++
    else if (c === '"') quoted = !quoted
    else if (c === "'" && !quoted) {
      i = line.indexOf("'", i + 1)
      if (i < 0) return null
    } else if (c === '`') return null
    else if (c === '$') {
      if (line[i + 1] === '(') {
        // The commands in it are read by themselves.
        const end = matchParen(line, i + 1)
        if (end < 0) return null
        i = end
        continue
      }
      const m = /^\$(?:(\w+)|\{(\w+)\})/.exec(line.slice(i, i + name.length + 4))
      if (m && (m[1] ?? m[2]) === name) {
        out.push({ from: i, to: i + m[0].length, quoted })
        i += m[0].length - 1
      }
    }
  }
  return out
}

const OPENS = words('if for while until select case {')
const CLOSES = words('fi done esac }')
/** How deep each command stands in `if …; fi`, loops and `{ … }`, and the first word that is no word of the shell. */
function placesIn(commands: PlacedCommand[]): Array<{ depth: number; first: number; ends: boolean; inCase: boolean }> {
  let depth = 0
  let cases = 0
  return commands.map((c) => {
    let first = 0
    let ends = false
    for (; first < c.words.length && SHELL_KEYWORDS.has(c.words[first].loose); first++) {
      const w = c.words[first].loose
      if (w === 'case') cases++
      else if (w === 'esac') cases--
      if (OPENS.has(w)) depth++
      else if (CLOSES.has(w)) {
        depth--
        ends = true
      } else if (w === 'else' || w === 'elif') ends = true
    }
    return { depth, first, ends, inCase: cases > 0 }
  })
}

/** `V=push; git "$V"`: a fixed value that is set once goes where it is used, when it is surely set there. */
function withValues(line: string, commands: PlacedCommand[], left: { values: number }): Edit[] {
  if (setsAnew(line, commands)) return []
  const edits: Edit[] = []
  const places0 = placesIn(commands)
  for (const [k, c] of commands.entries()) {
    const { first, depth, inCase } = places0[k]
    if (inCase || c.piped || c.words.length !== first + 1 || c.redirects.length > 0) continue
    const w = c.words[first]
    const m = /^([A-Za-z_]\w*)=/.exec(line.slice(w.at, w.end))
    const behind = m && /^[ \t]*(?:;(?!;)|\n)\s*/.exec(line.slice(c.end, c.end + 200))
    if (!m || !behind) continue
    // Behind `&&`, `||` or in the background it may not be set.
    if (first === 0) {
      const start = c.group === undefined ? 0 : c.group + 1
      const before = line.slice(start, c.at).trimEnd()
      if (/[&|(]$/.test(before) || before.endsWith(';;') || (before !== '' && !before.endsWith(';') && !line.slice(start + before.length, c.at).includes('\n'))) continue
    } else if (!/^(?:then|do|else|\{)$/.test(c.words[first - 1].loose)) continue
    // In a branch or a loop it is set up to the end of that.
    const last = depth === 0 ? -1 : places0.findIndex((p, n) => n > k && p.ends && p.depth <= depth)
    if (depth > 0 && last < 0) continue
    const until = Math.min(last < 0 ? Infinity : commands[last].at, c.group === undefined ? Infinity : matchParen(line, c.group))
    const name = m[1]
    const value = w.text?.slice(m[0].length)
    if (left.values <= 0) break
    if (value === undefined || w.open || value === '' || value.length > 4000 || LOOKED_AT_RE.test(name)) continue
    left.values--
    const all = commands.flatMap((x) => [...x.words, ...x.redirects.flatMap((r) => (r.target ? [r.target] : []))])
    const places = all.map((x) => placesOf(line, name, x.at, x.end))
    if (places.some((p) => p === null)) continue
    const uses = [...new Map(places.flatMap((p) => p!).map((p) => [p.from, p])).values()]
    // Every place where the name stands is known: nothing else sets it, reads it or takes it apart.
    if (uses.length === 0 || uses.some((u) => u.from < c.end || u.to > until) || uses.length + 1 !== (line.match(new RegExp(String.raw`(?<![\w-])${name}(?!\w)|(?<=\$)${name}(?!\w)`, 'g')) ?? []).length) continue
    const isWhole = (u: { from: number; to: number }) => /[\s;&|(]/.test(line[u.from - 1] ?? ' ') && /^(?:[\s;&|)]|$)/.test(line.slice(u.to, u.to + 1))
    if (uses.some((u) => !u.quoted && !PLAIN_RE.test(value) && !(isWhole(u) && !/[\s*?[\]]/.test(value)))) continue
    // A value in the middle of a program or a sentence: put together, not written down.
    if (places.some((p, k) => p!.some((u) => u.quoted) && /[\s'"]/.test(all[k].loose) && !/^"\$\{?\w+\}?"$/.test(line.slice(all[k].at, all[k].end)))) continue
    edits.push({ from: w.at, to: c.end + behind[0].length, text: '' })
    for (const u of uses) {
      const isWord = line[u.from - 1] === '"' && line[u.to] === '"' && /[\s;&|(]/.test(line[u.from - 2] ?? ' ') && /^(?:[\s;&|)]|$)/.test(line.slice(u.to + 1, u.to + 2))
      if (isWord) edits.push({ from: u.from - 1, to: u.to + 1, text: quote(value) })
      else edits.push({ from: u.from, to: u.to, text: u.quoted ? value.replace(/[\\"$`]/g, '\\$&') : quote(value) })
    }
  }
  return edits
}

/**
 * `x=$(…)`, when the value is only printed or never used, and `echo "$(…)"`:
 * the commands in it are run, and that is all. The line without them, or null. Not part of the plainest form: that an output is used as a
 * value is recorded (command-output-as-value). `onlyPrinted`: a value that nobody sees stays as it is.
 */
export function withoutCapture(line: string, onlyPrinted = false): string | null {
  const left = { captures: MAX_CAPTURES }
  let now = line
  for (let n = 0; n < ROUNDS; n++) {
    const commands = placedCommands(now)
    const edits = commands ? captureOf(now, commands, left, onlyPrinted) : []
    if (edits.length === 0) break
    now = applied(now, edits)
    for (let bare = withoutGroup(now); bare !== now; bare = withoutGroup(now)) now = bare
  }
  // With more than that it is no everyday line, and judging it twice takes long.
  return now === line || left.captures < 0 ? null : now
}
function captureOf(line: string, commands: PlacedCommand[], left: { captures: number }, onlyPrinted: boolean): Edit[] {
  if (setsAnew(line, commands)) return []
  const edits: Edit[] = []
  const goesOn = (c: PlacedCommand) => /^\s*(?:\d?>|\|(?!\|))/.test(line.slice(c.end))
  for (const c of commands) {
    if (c.inside || c.piped || c.redirects.length > 0 || goesOn(c)) continue
    const shown = c.words.length === 2 && c.words[0].text === 'echo'
    if (!shown && c.words.length !== 1) continue
    const w = c.words[c.words.length - 1]
    const m = (shown ? /^"?\$\((?!\()/ : /^([A-Za-z_]\w*)="?\$\((?!\()/).exec(line.slice(w.at, w.end))
    if (!m) continue
    const open = w.at + m[0].length - 1
    const close = matchParen(line, open)
    if (close < 0 || close + (m[0].includes('"') ? 2 : 1) !== w.end) continue
    if (left.captures-- <= 0) break
    if (!shown) {
      if (LOOKED_AT_RE.test(m[1]) || new RegExp(String.raw`\b(?:export|declare|typeset|readonly|local)\b[^;\n]*\b${m[1]}\b|\(\([^)]*\b${m[1]}\b`).test(line)) continue
      const uses = new RegExp(String.raw`\$\{?[#!]?${m[1]}(?!\w)`, 'g')
      const isPrinted = (at: number) => commands.some((x) => x.at <= at && at < x.end && x.redirects.length === 0 && !x.inside && !goesOn(x) && SHOWS.has(x.words[0]?.text ?? ''))
      // Where it is printed, `_` stands for it: what it says is what the commands say.
      const whole = new RegExp(String.raw`\$(?:${m[1]}(?!\w)|\{([#!]?)${m[1]}(?!\w)([^{}"'$\x60]*)\})`, 'y')
      const places = [...line.matchAll(uses)].map((u) => {
        whole.lastIndex = u.index
        return isPrinted(u.index) ? whole.exec(line) : null
      })
      if (!places.every((p) => p !== null)) continue
      // `${#x}`, `${x:+set}` and `${x:0:4}` do not say what is in it (shown-secrets.ts).
      if (onlyPrinted && places.every((p) => p[1] === '#' || /^(?::?\+|:\s*\d+\s*:\s*[1-6]$)/.test(p[2] ?? ''))) continue
      edits.push(...places.map((p) => ({ from: p.index, to: p.index + p[0].length, text: '_' })))
    }
    edits.push({ from: c.at, to: open + 1, text: '( ' }, { from: close, to: w.end, text: ')' })
  }
  return edits
}

/** `( … )` around the whole line, which ends with it. */
function withoutGroup(line: string): string {
  const from = line.search(/\S/)
  if (line[from] !== '(' || line[from + 1] === '(') return line
  const end = matchParen(line, from)
  return end > 0 && line.slice(end + 1).trim() === '' ? line.slice(from + 1, end) : line
}

const ROUNDS = 8
/** So many variables are followed, and so many `$(…)`. The others stay as they were typed. */
const MAX_VALUES = 30
const MAX_CAPTURES = 30
/** The same line in its plainest form. */
export function plainLine(line: string): string {
  let now = line
  const left = { values: MAX_VALUES }
  for (let n = 0; n < ROUNDS; n++) {
    now = withoutGroup(now)
    const commands = placedCommands(now)
    if (!commands) return now
    // The values first: what a last `"$V"` says counts for the words before it.
    let edits = withValues(now, commands, left)
    if (edits.length === 0) edits = simplerWords(now, commands)
    const next = edits.length > 0 ? applied(now, edits) : now
    if (next === now) return now
    now = next
  }
  return now
}
