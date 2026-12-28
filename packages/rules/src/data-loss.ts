import { gitInvocation, positionals } from './coverage-rules'
import type { LineStep, ShellCommand } from './shell-analysis'

/**
 * Commands that delete a whole database, an app or a published package
 * (2026-12-26). All of them went through until 0.6.0.
 *
 * Rebuilding a database on one's own machine is everyday work and must keep
 * running. The text says which of the two it is only in part, so:
 *   - another machine is named: stopped,
 *   - this machine is named (`-h localhost`): goes through, unless the name
 *     says production,
 *   - nothing is named: stopped, unless the name says test or development, or
 *     the same line creates the database again.
 * What the environment sets before the line (`PGHOST`) cannot be seen
 * (KNOWN_LIMITS, L41).
 */

// ── where, and what ─────────────────────────────────────────────────────────

type Place = 'here' | 'elsewhere' | 'unsaid'

const HERE_RE = /^(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[?::1\]?|host\.docker\.internal)$/i
const PART = String.raw`(?:^|[^a-z])`
const TRY_OUT_RE = new RegExp(String.raw`${PART}(?:tests?|testing|dev|devel|development|local|localhost|tmp|temp|ci|scratch|sandbox|demo|example|spec|e2e|shadow|bench)\d*(?![a-z])`, 'i')
const PRODUCTION_RE = new RegExp(String.raw`${PART}(?:prod|prd|production|live|staging|stg)\d*(?![a-z])`, 'i')
/** `$TEST_DATABASE_URL`: the value is not known, its name says enough. */
const isTryOut = (name: string): boolean => TRY_OUT_RE.test(name) && !PRODUCTION_RE.test(name)

function placeOfHost(host: string | undefined): Place {
  if (host === undefined || host === '') return 'unsaid'
  // A path is a socket of this machine.
  if (HERE_RE.test(host) || host.startsWith('/') || (host.startsWith('$') && isTryOut(host))) return 'here'
  // `-h db`: a name without a dot is mostly a container next to this one. It does not say which.
  return /^[\w-]+$/.test(host) && !PRODUCTION_RE.test(host) ? 'unsaid' : 'elsewhere'
}

/** `postgresql://user@host:5432/name?x`, `file:./dev.db`: the place, and the name of the database. */
function ofUrl(url: string): { place: Place; name: string } {
  if (/^(?:file|sqlite):/i.test(url)) return { place: 'here', name: url }
  const m = /^[a-z][\w+.-]*:\/\/(?:[^/?#]*@)?(\[[^\]]*\]|[^:/?#,]*)[^/?#]*(?:\/([^?#]*))?/i.exec(url)
  if (m) return { place: m[1] === '' ? 'unsaid' : placeOfHost(m[1]), name: m[2] ?? '' }
  return { place: url.startsWith('$') && isTryOut(url) ? 'here' : 'elsewhere', name: url }
}

/** The value of an option: `-h x`, `-hx`, `--host x`, `--host=x`. The last one counts. */
function optionValue(argv: string[], short: string | null, longs: string[]): string | undefined {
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

/** The rebuild of a database that nobody else uses, as far as the line says. */
function isOwnRebuild(place: Place, names: string[], createdAgain = false): boolean {
  if (place === 'elsewhere' || names.some((n) => PRODUCTION_RE.test(n))) return false
  return place === 'here' || createdAgain || (names.length > 0 && names.every(isTryOut))
}

const asksForHelp = (argv: string[]): boolean => argv.some((w) => w === '--help' || w === '--version')

// ── tools that are started through another one ───────────────────────────────

/** The names of packages whose program is called something else. */
const PROGRAM_OF: Record<string, string> = { 'firebase-tools': 'firebase' }
const RUNNER_VALUED = new Set(['-p', '--package', '-c', '--call', '--filter', '-F', '-C', '--dir', '--cwd', '--prefix', '-w', '--workspace'])

/**
 * `npx prisma …`, `pnpm exec prisma …`, `yarn prisma …`, `bunx wrangler@4 …`:
 * the words from the tool on. Any other command: as it is.
 */
export function toolArgv(c: ShellCommand): string[] {
  const direct = [c.name, ...c.argv.slice(1)]
  if (!/^(?:npx|pnpx|bunx|npm|pnpm|yarn|bun)$/.test(c.name)) return direct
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

/** What the command reads on stdin, when that is on the line: a heredoc, `<<< x`, `echo x | …`. */
function textGiven(step: LineStep): string {
  if (step.input !== undefined) return step.input
  const before = step.stages[step.stages.indexOf(step.command) - 1]
  return before && (before.name === 'echo' || before.name === 'printf') ? before.argv.slice(1).join(' ') : ''
}

/**
 * `ssh host dropdb x`, `kubectl exec pod -- dropdb x`: the command that runs on
 * another machine. null = it runs here. A container of this machine
 * (`docker exec db dropdb x`) is the usual way to work with a database of one's
 * own, and is not looked into.
 */
const SSH_VALUED = new Set(['-B', '-b', '-c', '-D', '-E', '-e', '-F', '-I', '-i', '-J', '-L', '-l', '-m', '-O', '-o', '-p', '-Q', '-R', '-S', '-W', '-w'])
function commandElsewhere(c: ShellCommand): string[] | null {
  let words: string[] = []
  if (c.name === 'ssh') {
    let k = 1
    while (k < c.argv.length && c.argv[k].startsWith('-')) k += SSH_VALUED.has(c.argv[k]) ? 2 : 1
    if (HERE_RE.test((c.argv[k] ?? '').replace(/^.*@/, ''))) return null
    words = c.argv.slice(k + 1)
  } else if ((c.name === 'kubectl' || c.name === 'oc') && c.argv.includes('exec') && c.argv.includes('--')) words = c.argv.slice(c.argv.indexOf('--') + 1)
  // `ssh host "sudo -u postgres dropdb x"`: one word that the other shell takes apart.
  const flat = words.length === 1 ? words[0].split(/\s+/) : words
  const at = flat.findIndex((w) => /^(?:dropdb|redis-cli|valkey-cli|mongosh?)$/.test(w.replace(/^.*\//, '')))
  return at < 0 ? null : [flat[at].replace(/^.*\//, ''), ...flat.slice(at + 1)]
}

// ── databases ───────────────────────────────────────────────────────────────

const PG_VALUED = new Set(['-h', '--host', '-p', '--port', '-U', '--username', '--maintenance-db'])
const MONGO_VALUED = new Set(['--host', '--port', '--eval', '-u', '--username', '-p', '--password', '--authenticationDatabase', '--authenticationMechanism', '--file', '-f', '--tlsCAFile', '--tlsCertificateKeyFile', '--apiVersion'])
const REDIS_VALUED = new Set(['-h', '-p', '-t', '-s', '-a', '-u', '-r', '-i', '-n', '-d', '-D', '-X', '--user', '--pass', '--sni', '--cacert', '--cacertdir', '--cert', '--key'])

const DROPS_MONGO_RE = /\bdropDatabase\s*\(/

/** `dropdb x`, and `db.dropDatabase()` given to mongosh. */
export function dropsDatabase(step: LineStep, steps: LineStep[]): boolean {
  const c = step.command
  const remote = commandElsewhere(c)
  const argv = remote ?? [c.name, ...c.argv.slice(1)]
  if (argv[0] === 'dropdb') {
    if (asksForHelp(argv) || argv.includes('-V') || argv.includes('-?')) return false
    if (c.argsFromStdin) return true
    const [name] = positionals(argv, PG_VALUED)
    if (name === undefined) return false
    const place = remote ? 'elsewhere' : placeOfHost(optionValue(argv, '-h', ['--host']) ?? c.places?.PGHOST ?? c.places?.PGHOSTADDR)
    const again = steps.some((s) => s.command.name === 'createdb' && positionals(s.command.argv, PG_VALUED).includes(name))
    return !isOwnRebuild(place, [name], again)
  }
  if (argv[0] === 'mongosh' || argv[0] === 'mongo') {
    if (!DROPS_MONGO_RE.test(argv.join(' ')) && !DROPS_MONGO_RE.test(textGiven(step))) return false
    // `shop`, `mongodb://host/shop`, `host:27017/shop`
    const [target = ''] = positionals(argv, MONGO_VALUED)
    const url = target.includes('://') ? ofUrl(target) : /[/:]/.test(target) ? ofUrl('mongodb://' + target) : { place: 'unsaid' as Place, name: target }
    const host = optionValue(argv, null, ['--host'])
    const place = remote ? 'elsewhere' : host === undefined ? url.place : placeOfHost(host.replace(/:\d+$/, ''))
    // `db.getSiblingDB("shop")` names another one.
    const others = [...(argv.join(' ') + textGiven(step)).matchAll(/getSiblingDB\s*\(\s*['"]([^'"]*)['"]/g)].map((m) => m[1])
    return !isOwnRebuild(place, [url.name, ...others].filter((n) => n !== ''))
  }
  return false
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
  const remote = commandElsewhere(c)
  const argv = remote ?? [c.name, ...c.argv.slice(1)]
  if (argv[0] !== 'redis-cli' && argv[0] !== 'valkey-cli') return false
  const words = positionals(argv, REDIS_VALUED)
  const given = textGiven(step).split(/[\n;]/).some((l) => FLUSH_RE.test(l.trim().split(/\s+/)[0] ?? ''))
  if (!FLUSH_RE.test(words[0] ?? '') && !(/^eval$/i.test(words[0] ?? '') && /['"]flush(?:all|db)['"]/i.test(words[1] ?? '')) && !given) return false
  if (remote) return true
  const url = optionValue(argv, '-u', [])
  const host = optionValue(argv, '-h', [])
  if (url === undefined && host === undefined && argv[0] === 'redis-cli' && /^flushdb$/i.test(words[0] ?? '') && !REDIS_RENAMED_RE.test(line)) return false
  const place = url !== undefined ? ofUrl(url).place : optionValue(argv, '-s', []) !== undefined ? 'here' : placeOfHost(host)
  return !isOwnRebuild(place, [])
}

const SUPABASE_VALUED = new Set(['--db-url', '--version', '--last', '--sql-paths', '--workdir', '--network-id', '--profile', '--project-ref', '--stack', '-o', '--output', '--dns-resolver'])
const PRISMA_VALUED = new Set(['--schema', '--url', '--config'])

/** `supabase db reset` of a hosted project, `prisma db push --accept-data-loss`. */
export function resetsDatabase(c: ShellCommand): boolean {
  const argv = toolArgv(c)
  if ((argv[0] !== 'supabase' && argv[0] !== 'prisma') || asksForHelp(argv)) return false
  if (argv[0] === 'supabase') {
    const w = positionals(argv, SUPABASE_VALUED)
    if (w[0] !== 'db' || w[1] !== 'reset') return false
    // `--remote` is the new name (CLI v3); `--linked` and `--db-url` go away in v4.
    if (argv.some((a) => /^--(?:linked|remote|project-ref)(?:=(?!false$)|$)/.test(a) && !/^--remote=[a-z]+:\/\//.test(a))) return true
    const url = optionValue(argv, null, ['--db-url']) ?? argv.map((a) => /^--remote=([a-z]+:\/\/.*)$/.exec(a)?.[1]).find(Boolean)
    if (url === undefined) return false
    const target = ofUrl(url)
    return !isOwnRebuild(target.place, [target.name])
  }
  const w = positionals(argv, PRISMA_VALUED)
  if (w[0] !== 'db' || w[1] !== 'push' || !argv.some((a) => a === '--accept-data-loss' || a === '--accept-data-loss=true')) return false
  const url = optionValue(argv, null, ['--url']) || c.places?.DATABASE_URL
  if (!url) return true
  const target = ofUrl(url)
  return !isOwnRebuild(target.place, [target.name])
}

// ── apps and stores in a cloud ──────────────────────────────────────────────

/** Every document of a Firestore database, an app on Heroku or Fly.io, a D1 database of Cloudflare. */
export function hostedDelete(c: ShellCommand): boolean {
  const argv = toolArgv(c)
  if (asksForHelp(argv)) return false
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
    case 'wrangler': {
      const w = positionals(argv, new Set(['-c', '--config', '--cwd', '-e', '--env', '--env-file', '--profile']))
      return w[0] === 'd1' && w[1] === 'delete'
    }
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
  if (!g || g.sub !== 'push' || g.rest.some((w) => w === '--dry-run' || w === '-n')) return false
  const words = positionals(['push', ...g.rest], PUSH_VALUED)
  if (words.some((w) => w.startsWith(':') && PROTECTED_RE.test(w.slice(1)))) return true
  const deletes = g.rest.some((w) => (w.length >= 4 && '--delete'.startsWith(w)) || /^-[a-zA-Z]*d[a-zA-Z]*$/.test(w))
  return deletes && words.slice(g.rest.some((w) => w.startsWith('--repo')) ? 0 : 1).some((w) => PROTECTED_RE.test(w))
}

const NPM_VALUED = new Set(['--registry', '--otp', '--userconfig', '--prefix', '-C', '--dir', '-w', '--workspace', '--loglevel', '--tag', '--access', '--cache'])

/** `npm unpublish x@1.0.0`. A registry on this machine is a test. */
export function unpublishes(c: ShellCommand): boolean {
  if (c.name !== 'npm' && c.name !== 'pnpm') return false
  if (asksForHelp(c.argv) || c.argv.some((w) => w === '--dry-run' || w === '--dry-run=true')) return false
  const [sub = ''] = positionals(c.argv, NPM_VALUED)
  // npm takes the beginning of a name for the name.
  if (!(sub.length >= 4 && 'unpublish'.startsWith(sub))) return false
  const registry = optionValue(c.argv, null, ['--registry'])
  return registry === undefined || ofUrl(registry).place !== 'here'
}
