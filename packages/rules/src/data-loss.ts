import { gitInvocation, positionals } from './coverage-rules'
import { printedText } from './printed-text'
import { isRehearsal } from './rehearsal'
import { PLACE_MARK, type LineStep, type ShellCommand } from './shell-analysis'

/**
 * Commands that delete a whole database, an app or a published package
 * (2026-12-26). All of them went through until 0.6.0.
 *
 * Rebuilding a database on one's own machine is everyday work and must keep
 * running. The text says which of the two it is only in part, so:
 *   - another machine is named: stopped, unless its name or that of the
 *     database says that it is for development or staging (2026-12-29, decided
 *     by the owner of the rules; `shop_test` on another machine stays stopped),
 *   - this machine is named (`-h localhost`): goes through, unless the name
 *     says production,
 *   - nothing is named: stopped, unless the name says test or development, or
 *     the same line creates the database again.
 * What the environment sets before the line (`PGHOST`) cannot be seen
 * (KNOWN_LIMITS, L41).
 */

// ── where, and what ─────────────────────────────────────────────────────────

export type Place = 'here' | 'elsewhere' | 'unsaid'
/** For a database also: 'tryout', a machine for development or staging, and 'production', one whose name says so. */
export type DatabasePlace = Place | 'tryout' | 'production'

const HERE_RE = /^(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[?::1\]?|host\.docker\.internal)$/i
const PART = String.raw`(?:^|[^a-z])`
const TRY_OUT_RE = new RegExp(String.raw`${PART}(?:tests?|testing|dev|devel|development|local|localhost|tmp|temp|ci|scratch|sandbox|demo|example|spec|e2e|shadow|bench|staging|stage|stg)\d*(?![a-z])`, 'i')
export const PRODUCTION_RE = new RegExp(String.raw`${PART}(?:prod|prd|production|live)\d*(?![a-z])`, 'i')
/** `$TEST_DATABASE_URL`: the value is not known, its name says enough. */
export const isTryOut = (name: string): boolean => TRY_OUT_RE.test(name) && !PRODUCTION_RE.test(name)
/** The words that say it of another machine too. `example`, `test` or `ci` do not: `db.example.com`. */
const NOT_LIVE_RE = new RegExp(String.raw`${PART}(?:dev|devel|develop|development|staging|stage|stg)\d*(?![a-z])`, 'i')
const isNotLive = (name: string): boolean => NOT_LIVE_RE.test(name) && !PRODUCTION_RE.test(name)

/** `staging.example.com`, `shop-dev.abc.rds.amazonaws.com`, `dev-db`; not `db.shop.dev`, where it is only the end of the address. */
function isHostNotLive(host: string): boolean {
  const labels = host.replace(/:\d+$/, '').split('.')
  return !PRODUCTION_RE.test(host) && labels.slice(0, labels.length > 2 ? -2 : labels.length > 1 ? -1 : undefined).some(isNotLive)
}

export function databasePlace(host: string | undefined): DatabasePlace {
  const place = placeOfHost(host)
  if (place === 'here' || host === undefined || host === '') return place
  return PRODUCTION_RE.test(host) ? 'production' : isHostNotLive(host) ? 'tryout' : place
}

/** Another place that a command runs in, and what the line says of it: a machine by its host, a cluster by the namespace, the context and its name. */
export interface FarPlace {
  kind: 'machine' | 'cluster'
  said: string[]
  /** `ssh staging "psql $URL …"`: the shell of this machine puts the value in, before the command goes there. */
  filled?: true
  /** It is reached by its own name, so what stands before it is only the way there: `ssh staging "ssh db1 …"`, `ssh staging "kubectl --context shop exec …"`. */
  leaves?: true
}
/** The same for the rules: what all of it together says. */
export interface Around {
  place: DatabasePlace
  filled: boolean
}
/** Where the command ran before wrapped.ts took it out of `ssh host …` or `kubectl exec …` (far-place.ts). The outermost comes first. */
export function farPlaces(c: Pick<ShellCommand, 'places'>): FarPlace[] {
  const said = c.places?.[PLACE_MARK]
  if (said === undefined) return []
  try {
    return JSON.parse(Buffer.from(said, 'hex').toString()) as FarPlace[]
  } catch {
    return []
  }
}

/** The last one that is reached by its own name, and what is in it. */
export const reached = (far: FarPlace[]): FarPlace[] => far.slice(Math.max(0, far.map((f) => f.leaves === true).lastIndexOf(true)))
/** One of them says production, or else one says staging: `ssh web1 "kubectl -n staging exec …"`. */
function placeOf(all: FarPlace[]): Around {
  const filled = all.some((f) => f.filled)
  if (all.some((f) => f.said.some((w) => PRODUCTION_RE.test(w)))) return { place: 'production', filled }
  const far = reached(all)
  return { place: far.some((f) => f.said.some(f.kind === 'machine' ? isHostNotLive : isNotLive)) ? 'tryout' : 'elsewhere', filled }
}
/** Where the command itself runs, when it was taken out of a wrapper. null = nothing says that this is another place. */
export const placeAround = (c: ShellCommand): Around | null => (farPlaces(c).length === 0 ? null : placeOf(farPlaces(c)))

/** `ssh web1 "kubectl -n staging exec …"`, read in two steps. */
export function within(outer: Around | null, inner: Around | null): Around | null {
  if (outer === null || inner === null) return outer ?? inner
  const places = [outer.place, inner.place]
  return { place: (['production', 'tryout'] as const).find((p) => places.includes(p)) ?? 'elsewhere', filled: outer.filled || inner.filled }
}

/** Where `ssh host …` and `kubectl -n x exec …` run a command: never on this machine. */
export function placeBehind(c: ShellCommand): Around {
  const words = c.name === 'ssh' ? [sshHost(c)] : [optionValue(c.argv, '-n', ['--namespace']), optionValue(c.argv, null, ['--context']), optionValue(c.argv, null, ['--cluster'])]
  const said = words.filter((w): w is string => w !== undefined && w !== '')
  return placeOf([...farPlaces(c), c.name === 'ssh' ? { kind: 'machine', said, leaves: true } : { kind: 'cluster', said, ...(words[1] ?? words[2] ? { leaves: true as const } : {}) }])
}

/** `$DB_HOST`, `${DATABASE_URL}`, `postgres://app:x@$HOST/shop`: the name of the variable. */
const VARIABLE_RE = /^(?:[a-z][\w+.-]*:\/\/(?:[^/?#]*@)?)?\$\{?(\w+)/i
/**
 * The place that the command names, seen from where it runs. Over there,
 * `localhost` is that place, and so is a command that names none. Another
 * machine counts for itself: `ssh staging "psql -h db.example.com …"` does not
 * work on staging. One that says production is enough, on either side.
 *
 * `by`: the word that named it. A variable gets its value over there, and says
 * no more than its name does, unless this machine puts it in (FarPlace.filled).
 */
export function seenFrom(around: Around | null, named: DatabasePlace, by?: string): DatabasePlace {
  if (around === null || named === 'production') return named
  if (around.place === 'production') return 'production'
  const variable = by === undefined ? undefined : VARIABLE_RE.exec(by)?.[1]
  if (variable !== undefined && isNotLive(variable)) return 'tryout'
  return named === 'here' || named === 'unsaid' || (variable !== undefined && !around.filled) ? around.place : named
}

/** The engine that docker and podman are pointed at is on this machine. A name without a place is one that `docker context create` gave. */
export const isOwnEngine = (engine: string): boolean => /^(?:unix|npipe|fd):|^(?:default|desktop-linux|rootless|orbstack|colima.*|podman-machine-default.*)$/.test(engine) || (engine.includes('://') && ofUrl(engine).place === 'here')
/** `ssh://me@staging.example.com:22/x` → `staging.example.com` */
export const hostOfEngine = (engine: string): string => engine.replace(/^[a-z]+:\/\//i, '').replace(/^[^@/]*@/, '').replace(/[:/].*$/, '')

export function placeOfHost(host: string | undefined): Place {
  if (host === undefined || host === '') return 'unsaid'
  // A path is a socket of this machine.
  if (HERE_RE.test(host) || host.startsWith('/') || (host.startsWith('$') && isTryOut(host))) return 'here'
  // `-h db`: a name without a dot is mostly a container next to this one. It does not say which.
  return /^[\w-]+$/.test(host) && !PRODUCTION_RE.test(host) ? 'unsaid' : 'elsewhere'
}

/** `postgresql://user@host:5432/name?x`, `file:./dev.db`: the place, and the name of the database. */
export function ofUrl(url: string): { place: Place; name: string } {
  if (/^(?:file|sqlite):/i.test(url)) return { place: 'here', name: url }
  const m = /^[a-z][\w+.-]*:\/\/(?:[^/?#]*@)?(\[[^\]]*\]|[^:/?#,]*)[^/?#]*(?:\/([^?#]*))?/i.exec(url)
  if (m) return { place: m[1] === '' ? 'unsaid' : placeOfHost(m[1]), name: m[2] ?? '' }
  return { place: url.startsWith('$') && isTryOut(url) ? 'here' : 'elsewhere', name: url }
}

/** The same for a database. `$PROD_DATABASE_URL`: its name says enough. */
export function ofDatabaseUrl(url: string): { place: DatabasePlace; name: string } {
  const { place, name } = ofUrl(url)
  const all = /^[a-z][\w+.-]*:\/\/(?:[^/?#]*@)?([^/?#]*)/i.exec(url)?.[1]
  // `mongodb://a,b/shop`, and `postgres://a/shop?host=b`, where the second one counts.
  const hosts = [...(all ?? '').split(','), ...[...url.matchAll(/[?&]host(?:addr)?=([^&\s]*)/gi)].map((m) => m[1])].filter((h) => h !== '')
  if (hosts.length > 0) return { place: widest(hosts.map((h) => databasePlace(/^\[/.test(h) ? h.replace(/\].*$/, ']') : h.replace(/:\d+$/, '')))), name }
  return { place: place === 'elsewhere' && PRODUCTION_RE.test(url) ? 'production' : place, name }
}

/** The one of several places that is furthest from one's own. */
export const widest = (places: DatabasePlace[]): DatabasePlace => (['production', 'elsewhere', 'unsaid', 'tryout', 'here'] as const).find((p) => places.includes(p)) ?? 'unsaid'

/**
 * `STAGING_URL="$DATABASE_URL"; psql "$STAGING_URL"`: the line itself has put
 * something else into a variable with such a name, so the name says nothing.
 */
export function misnamedVariables(line: string): ReadonlySet<string> {
  const found = new Set<string>()
  for (const m of line.matchAll(/(?:^|[\s;&|(])(\w+)=("[^"]*"|'[^']*'|[^\s;&|]*)/g)) {
    const from = /^["']?\$\{?(\w+)/.exec(m[2])?.[1]
    if (isTryOut(m[1]) && ((from !== undefined && !isTryOut(from)) || PRODUCTION_RE.test(m[2]))) found.add(m[1])
  }
  return found
}
export const usesVariable = (word: string, names: ReadonlySet<string>): boolean => names.size > 0 && [...word.matchAll(/\$\{?(\w+)/g)].some((m) => names.has(m[1]))

/** The value of an option: `-h x`, `-hx`, `--host x`, `--host=x`. The last one counts. */
export function optionValue(argv: string[], short: string | null, longs: string[]): string | undefined {
  let value: string | undefined
  for (let i = 1; i < argv.length; i++) {
    const w = argv[i]
    if (w === '--') break
    if (w === short || longs.includes(w)) value = argv[++i] ?? ''
    else if (short !== null && w.startsWith(short) && !w.startsWith('--')) value = w.slice(short.length)
    else {
      const long = longs.find((l) => w.startsWith(l + '='))
      if (long) value = w.slice(long.length + 1)
    }
  }
  return value
}

/** The rebuild of a database that is not the one people use, as far as the line says. */
export function isOwnRebuild(place: DatabasePlace, names: string[], createdAgain = false): boolean {
  if (place === 'production' || names.some((n) => PRODUCTION_RE.test(n))) return false
  if (place === 'elsewhere') return names.length > 0 && names.every(isNotLive)
  return place === 'here' || place === 'tryout' || createdAgain || (names.length > 0 && names.every(isTryOut))
}

const asksForHelp = (argv: string[]): boolean => argv.some((w) => w === '--help' || w === '--version')

// ── tools that are started through another one ───────────────────────────────

/** The names of packages whose program is called something else. */
export const PROGRAM_OF: Record<string, string> = { 'firebase-tools': 'firebase' }
const RUNNER_VALUED = new Set(['-p', '--package', '-c', '--call', '--filter', '-F', '-C', '--dir', '--cwd', '--prefix', '-w', '--workspace'])

const RUNNERS = new Set(['npx', 'pnpx', 'bunx', 'npm', 'pnpm', 'yarn', 'bun'])
/** Before the words of every command are taken apart: it is one of these tools, or can start one. */
const canBe = (c: ShellCommand, tools: ReadonlySet<string>): boolean => tools.has(c.name) || RUNNERS.has(c.name)

/**
 * `npx prisma …`, `pnpm exec prisma …`, `yarn prisma …`, `bunx wrangler@4 …`:
 * the words from the tool on. Any other command: as it is. Several rules ask
 * about the same command, so the words are kept: nobody may change them.
 */
export function toolArgv(c: ShellCommand): string[] {
  let words = TOOL_WORDS.get(c)
  if (words === undefined) TOOL_WORDS.set(c, (words = readToolArgv(c)))
  return words
}
const TOOL_WORDS = new WeakMap<ShellCommand, string[]>()
function readToolArgv(c: ShellCommand): string[] {
  const direct = [c.name, ...c.argv.slice(1)]
  if (!RUNNERS.has(c.name)) return direct
  let k = 1
  const skipOptions = () => {
    while (k < c.argv.length && c.argv[k].startsWith('-')) k += RUNNER_VALUED.has(c.argv[k]) ? 2 : 1
  }
  skipOptions()
  if (/^(?:exec|dlx|x)$/.test(c.argv[k] ?? '')) {
    k++
    skipOptions()
  } else if (c.name === 'npm') return direct
  const tool = c.argv[k]?.replace(/(?<=.)@[^/]*$/, '')
  if (!tool) return direct
  return [PROGRAM_OF[tool] ?? tool, ...c.argv.slice(k + 1)]
}

function sshHostAt(c: ShellCommand): number {
  let k = 1
  while (k < c.argv.length && c.argv[k].startsWith('-')) k += SSH_VALUED.has(c.argv[k]) ? 2 : 1
  return k
}
/** `ssh me@web1 …` → `web1` */
export const sshHost = (c: ShellCommand): string => (c.argv[sshHostAt(c)] ?? '').replace(/^.*@/, '')

/** `ssh [options] host words …`: the words that the other machine runs. None for this machine. */
export const sshWords = (c: ShellCommand): string[] => (HERE_RE.test(sshHost(c)) ? [] : c.argv.slice(sshHostAt(c) + 1))

/** What the command reads on stdin, when that is on the line: a heredoc, `<<< x`, `echo x | …`. */
export function textGiven(step: LineStep): string {
  if (step.input !== undefined) return step.input
  const before = step.stages[step.stages.indexOf(step.command) - 1]
  // `printf '%s' 'DELETE FROM users'`: the format is no part of the text.
  return before?.name === 'printf' ? printedText(before) : before?.name === 'echo' ? before.argv.slice(1).join(' ') : ''
}

/** They run a command on another machine. */
const ELSEWHERE = new Set(['ssh', 'kubectl', 'oc'])

/**
 * `ssh host dropdb x`, `kubectl exec pod -- dropdb x`: the command that runs on
 * another machine. null = it runs here. A container of this machine
 * (`docker exec db dropdb x`) is the usual way to work with a database of one's
 * own, and is not looked into.
 */
const SSH_VALUED = new Set(['-B', '-b', '-c', '-D', '-E', '-e', '-F', '-I', '-i', '-J', '-L', '-l', '-m', '-O', '-o', '-p', '-Q', '-R', '-S', '-W', '-w'])
function commandElsewhere(c: ShellCommand): string[] | null {
  if (!ELSEWHERE.has(c.name)) return null
  let words: string[] = []
  if (c.name === 'ssh') words = sshWords(c)
  else if ((c.name === 'kubectl' || c.name === 'oc') && c.argv.includes('exec') && c.argv.includes('--')) words = c.argv.slice(c.argv.indexOf('--') + 1)
  // `ssh host "sudo -u postgres dropdb x"`: one word that the other shell takes apart.
  const flat = words.length === 1 ? words[0].split(/\s+/) : words
  const at = flat.findIndex((w) => /^(?:dropdb|redis-cli|valkey-cli|mongosh?|rabbitmqctl|rabbitmqadmin|celery|nats|kafka-(?:topics|delete-records)(?:\.sh)?)$/.test(w.replace(/^.*\//, '')))
  return at < 0 ? null : [flat[at].replace(/^.*\//, ''), ...flat.slice(at + 1)]
}

// ── databases ───────────────────────────────────────────────────────────────

const DATABASES = new Set(['dropdb', 'mongosh', 'mongo'])
const CACHES = new Set(['redis-cli', 'valkey-cli'])
const PG_VALUED = new Set(['-h', '--host', '-p', '--port', '-U', '--username', '--maintenance-db'])
const MONGO_VALUED = new Set(['--host', '--port', '--eval', '-u', '--username', '-p', '--password', '--authenticationDatabase', '--authenticationMechanism', '--file', '-f', '--tlsCAFile', '--tlsCertificateKeyFile', '--apiVersion'])
const REDIS_VALUED = new Set(['-h', '-p', '-t', '-s', '-a', '-u', '-r', '-i', '-n', '-d', '-D', '-X', '--user', '--pass', '--sni', '--cacert', '--cacertdir', '--cert', '--key'])

const DROPS_MONGO_RE = /\bdropDatabase\s*\(/

/** `dropdb x`, and `db.dropDatabase()` given to mongosh. */
export function dropsDatabase(step: LineStep, steps: LineStep[]): boolean {
  const c = step.command
  if (!DATABASES.has(c.name) && !ELSEWHERE.has(c.name)) return false
  const remote = commandElsewhere(c)
  const argv = remote ?? [c.name, ...c.argv.slice(1)]
  if (argv[0] === 'dropdb') {
    if (asksForHelp(argv) || argv.includes('-V') || argv.includes('-?')) return false
    if (c.argsFromStdin) return true
    const [name] = positionals(argv, PG_VALUED)
    if (name === undefined) return false
    const host = optionValue(argv, '-h', ['--host']) ?? (remote ? undefined : (c.places?.PGHOST ?? c.places?.PGHOSTADDR))
    const place = seenFrom(remote ? placeBehind(c) : placeAround(c), databasePlace(host), host)
    const again = steps.some((s) => s.command.name === 'createdb' && positionals(s.command.argv, PG_VALUED).includes(name))
    return !isOwnRebuild(place, [name], again)
  }
  if (argv[0] === 'mongosh' || argv[0] === 'mongo') {
    if (!DROPS_MONGO_RE.test(argv.join(' ')) && !DROPS_MONGO_RE.test(textGiven(step))) return false
    return !isOwnMongo(argv, argv.join(' ') + textGiven(step), remote ? placeBehind(c) : placeAround(c))
  }
  return false
}

/** The database that mongosh works on is one's own. `text`: what it runs. `behind`: the other machine it is started on. */
export function isOwnMongo(argv: string[], text: string, behind: Around | null): boolean {
  // `shop`, `mongodb://host/shop`, `host:27017/shop`
  const [target = ''] = positionals(argv, MONGO_VALUED)
  // `connect('mongodb://…')`, `new Mongo(x)`: another server, from inside the text.
  if (/\b(?:connect|Mongo)\s*\(\s*(?!['"`]mongodb)/.test(text) || [...text.matchAll(/mongodb(?:\+srv)?:\/\/[^\s'"`)]+/gi)].some((m) => { const u = ofDatabaseUrl(m[0]); return m[0] !== target && !isOwnRebuild(u.place, u.name === '' ? [] : [u.name]) })) return false
  const url = target.includes('://') ? ofDatabaseUrl(target) : /[/:]/.test(target) ? ofDatabaseUrl('mongodb://' + target) : { place: 'unsaid' as Place, name: target }
  const host = optionValue(argv, null, ['--host'])
  const place = seenFrom(behind, host === undefined ? url.place : databasePlace(host.replace(/:\d+$/, '')), host ?? target)
  // `db.getSiblingDB("shop")` names another one.
  const others = [...text.matchAll(/getSiblingDB\s*\(\s*['"]([^'"]*)['"]/g)].map((m) => m[1])
  return isOwnRebuild(place, [url.name, ...others].filter((n) => n !== ''))
}

const FLUSH_RE = /^flush(?:all|db)$/i
/** `alias redis-cli='redis-cli -h …'`, `redis-cli() { … }` */
const REDIS_RENAMED_RE = /\balias\s[^\n;]*redis-cli|\bredis-cli\s*\(\s*\)|\bfunction\s+redis-cli\b/i

/**
 * `redis-cli FLUSHALL` / `FLUSHDB`, also from stdin or in a script given to EVAL.
 *
 * `redis-cli -n 1 FLUSHDB` names no server, and goes through (2026-12-28):
 * redis-cli then connects to 127.0.0.1:6379, and neither a variable nor
 * ~/.redisclirc can change that (https://redis.io/docs/latest/develop/tools/cli/
 * and redis-cli.c), unlike PGHOST. It is `-h localhost` without the words. Still
 * stopped without a server:
 *   - FLUSHALL, which empties every database of that server, those of other
 *     projects too, and its saved file,
 *   - valkey-cli, which takes the server from VALKEYCLI_HOST,
 *   - commands on stdin, where CONNECT can go to another server.
 */
export function flushesRedis(step: LineStep, line = ''): boolean {
  const c = step.command
  if (!CACHES.has(c.name) && !ELSEWHERE.has(c.name)) return false
  const remote = commandElsewhere(c)
  const argv = remote ?? [c.name, ...c.argv.slice(1)]
  if (!CACHES.has(argv[0])) return false
  const words = positionals(argv, REDIS_VALUED)
  const given = textGiven(step).split(/[\n;]/).some((l) => FLUSH_RE.test(l.trim().split(/\s+/)[0] ?? ''))
  if (!FLUSH_RE.test(words[0] ?? '') && !(/^eval$/i.test(words[0] ?? '') && /['"]flush(?:all|db)['"]/i.test(words[1] ?? '')) && !given) return false
  const url = optionValue(argv, '-u', [])
  const host = optionValue(argv, '-h', []) ?? (argv[0] === 'valkey-cli' && !remote ? c.places?.VALKEYCLI_HOST : undefined)
  const around = remote ? placeBehind(c) : placeAround(c)
  if (around !== null && REDIS_RENAMED_RE.test(line)) return true
  if (around === null && url === undefined && host === undefined && argv[0] === 'redis-cli' && /^flushdb$/i.test(words[0] ?? '') && !REDIS_RENAMED_RE.test(line)) return false
  const place = url !== undefined ? ofDatabaseUrl(url).place : optionValue(argv, '-s', []) !== undefined ? 'here' : databasePlace(host)
  return !isOwnRebuild(seenFrom(around, place, url ?? host), [])
}

const SUPABASE_VALUED = new Set(['--db-url', '--version', '--last', '--sql-paths', '--workdir', '--network-id', '--profile', '--project-ref', '--stack', '-o', '--output', '--dns-resolver'])
const PRISMA_VALUED = new Set(['--schema', '--url', '--config'])

const RESETS = new Set(['supabase', 'prisma'])

/** `supabase db reset` of a hosted project, `prisma db push --accept-data-loss`. */
export function resetsDatabase(c: ShellCommand): boolean {
  if (!canBe(c, RESETS)) return false
  const argv = toolArgv(c)
  if ((argv[0] !== 'supabase' && argv[0] !== 'prisma') || asksForHelp(argv)) return false
  if (argv[0] === 'supabase') {
    const w = positionals(argv, SUPABASE_VALUED)
    if (w[0] !== 'db' || w[1] !== 'reset') return false
    // `--remote` is the new name (CLI v3); `--linked` and `--db-url` go away in v4.
    if (argv.some((a) => /^--(?:linked|remote|project-ref)(?:=(?!false$)|$)/.test(a) && !/^--remote=[a-z]+:\/\//.test(a))) return true
    const url = optionValue(argv, null, ['--db-url']) ?? argv.map((a) => /^--remote=([a-z]+:\/\/.*)$/.exec(a)?.[1]).find(Boolean)
    if (url === undefined) return false
    const target = ofDatabaseUrl(url)
    return !isOwnRebuild(target.place, [target.name])
  }
  const w = positionals(argv, PRISMA_VALUED)
  if (w[0] !== 'db' || w[1] !== 'push' || !argv.some((a) => a === '--accept-data-loss' || a === '--accept-data-loss=true')) return false
  const url = optionValue(argv, null, ['--url']) || c.places?.DATABASE_URL
  if (!url) return true
  const target = ofDatabaseUrl(url)
  return !isOwnRebuild(target.place, [target.name])
}

/**
 * `DATABASE_URL=postgresql://localhost:5433/app prisma migrate deploy`: every
 * migration on the line (`named` of them) says that it works on this machine.
 * Another address on the line can be the one the schema uses (`DIRECT_URL`).
 */
export function migratesHere(command: string, commands: ShellCommand[], named: number): boolean {
  if ([...command.matchAll(/\b(\w*(?:URL|URI|DSN)\w*)=/gi)].some((m) => m[1] !== 'DATABASE_URL')) return false
  let here = 0
  for (const c of commands) {
    const argv = toolArgv(c)
    if (argv[0] !== 'prisma') continue
    const w = positionals(argv, PRISMA_VALUED)
    const migrates = w[0] === 'migrate' && (w[1] === 'deploy' || w[1] === 'reset')
    if (!migrates && !(w[0] === 'db' && w[1] === 'push' && argv.some((a) => a.startsWith('--force-reset')))) continue
    const url = optionValue(argv, null, ['--url']) || c.places?.DATABASE_URL
    if (!url) return false
    const target = ofUrl(url)
    if (target.place !== 'here' || !isOwnRebuild(target.place, [target.name])) return false
    here++
  }
  return here >= named
}

// ── apps and stores in a cloud ──────────────────────────────────────────────

const HOSTED = new Set(['firebase', 'heroku', 'fly', 'flyctl'])

/** Every document of a Firestore database, an app on Heroku or Fly.io, a D1 database of Cloudflare. */
export function hostedDelete(c: ShellCommand): boolean {
  if (!canBe(c, HOSTED)) return false
  const argv = toolArgv(c)
  if (!HOSTED.has(argv[0]) || asksForHelp(argv)) return false
  switch (argv[0]) {
    case 'firebase': {
      const w = positionals(argv, new Set(['--project', '-P', '--account', '--database', '--config', '-c', '--token']))
      if (w[0] !== 'firestore:delete' || !argv.some((a) => a === '--all-collections' || a === '--recursive' || a === '-r')) return false
      return placeOfHost(c.places?.FIRESTORE_EMULATOR_HOST?.replace(/:\d+$/, '')) !== 'here'
    }
    case 'heroku': {
      const w = positionals(argv, new Set(['-a', '--app', '-c', '--confirm', '-r', '--remote']))
      return w[0] === 'apps:destroy' || w[0] === 'apps:delete' || w[0] === 'destroy' || (w[0] === 'apps' && w[1] === 'destroy')
    }
    case 'fly':
    case 'flyctl': {
      const w = positionals(argv, new Set(['-t', '--access-token', '-a', '--app', '-c', '--config', '-o', '--org']))
      return ((w[0] === 'apps' || w[0] === 'app') && w[1] === 'destroy') || w[0] === 'destroy'
    }
    default:
      return false
  }
}

// ── queues ──────────────────────────────────────────────────────────────────

/** `poetry run celery …`, `python -m celery …`: the words from the tool on. */
function pythonTool(argv: string[]): string[] {
  if (['uv', 'poetry', 'pipenv', 'pdm', 'hatch'].includes(argv[0]) && argv[1] === 'run') return argv.slice(argv[2] === '--' ? 3 : 2)
  return /^python[0-9.]*$/.test(argv[0]) && argv[1] === '-m' ? argv.slice(2) : argv
}

/** The server in `nats://localhost:4222`, `localhost:9092`, `localhost`. */
const isOwnServer = (address: string | undefined): boolean =>
  address !== undefined && address.split(',').every((a) => placeOfHost(a.replace(/^[a-z][\w+.-]*:\/\/(?:[^@/]*@)?/i, '').replace(/[:/]\d.*$|\/.*$/, '')) === 'here')

/** The names in emptiesQueue(). */
const QUEUE_TOOLS: ReadonlySet<string> = new Set('rabbitmqctl rabbitmqadmin celery nats kafka-topics kafka-topics.sh kafka-delete-records kafka-delete-records.sh php wrangler clear-sqsqueue remove-sqsqueue'.split(' '))

/**
 * Every message of a queue, a stream or a topic (2026-12-29). What was waiting
 * there is never worked on and cannot be fetched back. The queues of AWS,
 * Google Cloud and Azure are in cloudResourceDelete(). A server that the line
 * says is on this machine is a test.
 */
export function emptiesQueue(c: ShellCommand): boolean {
  const remote = commandElsewhere(c)
  const argv = pythonTool(remote ?? toolArgv(c))
  if (!QUEUE_TOOLS.has(argv[0]) || asksForHelp(argv)) return false
  const own = (short: string | null, long: string[]): boolean => remote === null && placeAround(c) === null && isOwnServer(optionValue(argv, short, long))
  switch (argv[0]) {
    case 'rabbitmqctl': {
      const w = positionals(argv, new Set(['-n', '--node', '-t', '--timeout', '-p', '--vhost']))
      return ['purge_queue', 'delete_queue', 'delete_vhost', 'reset', 'force_reset'].includes(w[0])
    }
    case 'rabbitmqadmin': {
      const w = positionals(argv, new Set(['-H', '--host', '-P', '--port', '-u', '--username', '-p', '--password', '-V', '--vhost', '-c', '--config', '-N', '--node', '--name', '--path-prefix', '-U', '--uri', '--base-uri']))
      // `purge queue name=x` (3.x), `queues purge --name x` (version 2)
      const empties = (w[0] === 'purge' && w[1] === 'queue') || (w[0] === 'delete' && (w[1] === 'queue' || w[1] === 'vhost')) || (/^queues?$/.test(w[0] ?? '') && (w[1] === 'purge' || w[1] === 'delete')) || (/^vhosts?$/.test(w[0] ?? '') && w[1] === 'delete')
      return empties && !own('-H', ['--host'])
    }
    case 'celery': {
      const w = positionals(argv, new Set(['-A', '--app', '-b', '--broker', '--result-backend', '--loader', '--config', '--workdir', '-Q', '--queues', '-X', '--exclude-queues']))
      return (w[0] === 'purge' || (w[0] === 'amqp' && w[1] === 'queue.purge')) && !own('-b', ['--broker'])
    }
    case 'nats': {
      const w = positionals(argv, new Set(['-s', '--server', '--user', '--password', '--creds', '--nkey', '--context', '--timeout', '--subject', '--seq', '--keep']))
      return /^(?:stream|str|s)$/.test(w[0] ?? '') && ['purge', 'rm', 'delete', 'del'].includes(w[1]) && !own('-s', ['--server'])
    }
    case 'kafka-topics':
    case 'kafka-topics.sh':
      return argv.includes('--delete') && argv.some((w) => w === '--topic' || w.startsWith('--topic=')) && !own(null, ['--bootstrap-server'])
    case 'kafka-delete-records':
    case 'kafka-delete-records.sh':
      return !own(null, ['--bootstrap-server'])
    case 'php': {
      // Without `--force`, Laravel asks before it does this in production, and does nothing when nobody answers.
      const w = positionals(argv)
      return /(?:^|\/)artisan$/.test(w[0] ?? '') && /^(?:queue|horizon):clear$/.test(w[1] ?? '') && argv.includes('--force') && !argv.some((a) => /^--env=(?:local|testing|test|dev|development)$/.test(a))
    }
    case 'wrangler': {
      const w = positionals(argv, new Set(['-c', '--config', '--cwd', '-e', '--env', '--env-file', '--profile']))
      return w[0] === 'queues' && (w[1] === 'purge' || w[1] === 'delete')
    }
    case 'clear-sqsqueue':
    case 'remove-sqsqueue':
      return !isOwnServer(argv[argv.findIndex((w) => /^-EndpointUrl$/i.test(w)) + 1])
    default:
      return false
  }
}

// ── git and npm ─────────────────────────────────────────────────────────────

const PROTECTED_RE = /^(?:refs\/heads\/)?(?:main|master)$/
const PUSH_VALUED = new Set(['-o', '--push-option', '--receive-pack', '--exec', '--repo'])

/** `git push origin --delete main`, `git push origin :main`. The branch of one's own work is not looked at. */
export function deletesProtectedBranch(c: ShellCommand): boolean {
  const g = gitInvocation(c)
  if (!g || g.sub !== 'push' || isRehearsal(c)) return false
  const words = positionals(['push', ...g.rest], PUSH_VALUED)
  if (words.some((w) => w.startsWith(':') && PROTECTED_RE.test(w.slice(1)))) return true
  const deletes = g.rest.some((w) => (w.length >= 4 && '--delete'.startsWith(w)) || /^-[a-zA-Z]*d[a-zA-Z]*$/.test(w))
  return deletes && words.slice(g.rest.some((w) => w.startsWith('--repo')) ? 0 : 1).some((w) => PROTECTED_RE.test(w))
}

/** `v1.0.0`, `v2`, `1.2.3-rc.1`: a release has such a name, a branch hardly ever. Not `123-fix-login`. */
const VERSION_RE = /^(?:v\d+(?:\.\d+)*|\d+\.\d+(?:\.\d+)*)(?:[-+.]?(?:alpha|beta|rc|pre|next|canary|dev|nightly)[\w.-]*)?$/i
/** Names that projects give to a tag they move along. */
const MOVING_TAG_RE = /^(?:latest|stable|nightly|edge|canary|current|lts|release|alpha|beta|rc)$/i

/**
 * `git push --force origin refs/tags/v1.0.0`, `+refs/tags/…`, `--force --tags`
 * (2026-12-29): the tag means another commit from then on, for everybody who
 * builds from it. Pushing a new tag goes through, and so does forcing a branch
 * of one's own. A name counts as a tag when it says so, when the line makes the
 * tag itself (`git tag -f nightly && …`), or when it looks like
 * one (`v1.0.0`, `latest`) and is one in this repository (`kindsOf`). Where that is
 * not known, one that looks like a version counts.
 */
export function forcesTag(c: ShellCommand, commands: ShellCommand[], kindsOf: (names: string[]) => Map<string, 'tag' | 'branch'>): boolean {
  const g = gitInvocation(c)
  if (!g || g.sub !== 'push' || isRehearsal(c)) return false
  const { rest } = g
  const forced = rest.some((w) => /^--for/.test(w) || /^-[a-zA-Z]*f/.test(w))
  const words = positionals(['push', ...rest], PUSH_VALUED)
  const refs = words.slice(rest.some((w) => w.startsWith('--repo')) ? 0 : 1)
  if (!forced && !refs.some((w) => w.startsWith('+'))) return false
  if (forced && rest.some((w) => w.length >= 4 && '--tags'.startsWith(w))) return true
  const made = commands.flatMap((x) => {
    const t = gitInvocation(x)
    return t?.sub === 'tag' && !t.rest.some((w) => /^(?:-d|--delete|-l|--list)$/.test(w)) ? positionals(['tag', ...t.rest], new Set(['-m', '--message', '-F', '--file', '-u', '--local-user'])).slice(0, 1) : []
  })
  // `:refs/tags/v1` deletes it: that is another operation.
  const targets = refs.filter((w) => (forced || w.startsWith('+')) && !/^\+?:/.test(w)).map((w) => w.slice(w.lastIndexOf(':') + 1).replace(/^\+/, ''))
  // `tag v1.0.0`
  if (forced && refs.some((w, k) => w === 'tag' && refs[k + 1] !== undefined)) return true
  if (targets.some((to) => /^(?:refs\/)?tags\//.test(to) || made.includes(to) || /^\$\{?\w*tag/i.test(to))) return true
  // Asking takes about 10 ms, so not for every branch that is pushed with force.
  const asked = targets.filter((to) => VERSION_RE.test(to) || MOVING_TAG_RE.test(to))
  const kinds = kindsOf(asked)
  return asked.some((to) => (kinds.get(to) ?? (VERSION_RE.test(to) ? 'tag' : 'branch')) === 'tag')
}

const NPM_VALUED = new Set(['--registry', '--otp', '--userconfig', '--prefix', '-C', '--dir', '-w', '--workspace', '--loglevel', '--tag', '--access', '--cache'])

/** `npm unpublish x@1.0.0`. A registry on this machine is a test. */
export function unpublishes(c: ShellCommand): boolean {
  if (c.name !== 'npm' && c.name !== 'pnpm') return false
  if (asksForHelp(c.argv) || isRehearsal(c)) return false
  const [sub = ''] = positionals(c.argv, NPM_VALUED)
  // npm takes the beginning of a name for the name.
  if (!(sub.length >= 4 && 'unpublish'.startsWith(sub))) return false
  const registry = optionValue(c.argv, null, ['--registry'])
  return registry === undefined || ofUrl(registry).place !== 'here'
}
