import type { NormalizedOperation } from '@usevelar/shared'
import { positionals } from './coverage-rules'
import { databasePlace, isOwnMongo, isOwnRebuild, misnamedVariables, ofDatabaseUrl, optionValue, placeAround, placeBehind, seenFrom, toolArgv, usesVariable, type Around, type DatabasePlace } from './data-loss'
import { givenOnLine, stepsBehind, textOfFile, withGroupText, writtenHere, type WrittenHere } from './on-the-line'
import { isProduction } from './release-tools'
import { commandBasename, type LineStep, type ShellCommand } from './shell-analysis'
import { shellAnalysisOf, stepsOf, VIEW_OF } from './shell-rules'

/**
 * Databases that are changed through a tool of their own (2026-12-29): mongosh,
 * `mysqladmin drop`, `sqitch revert`, and the tasks of Rails with
 * RAILS_ENV=production. What a database on this machine is, and what a name
 * says, is as in data-loss.ts.
 *
 * The options are from the documentation of each tool, read on 2026-12-29.
 * `sqitch revert --log-only` "logs the changes as if they were reverted", so it
 * is no rehearsal: the record of the database is wrong afterwards.
 */

/** 'drop': a database, a collection, its indexes. 'rows': everything in a collection. 'schema': migrations, forth or back. */
export type DatabaseLoss = 'drop' | 'rows' | 'schema'

const set = (words: string): ReadonlySet<string> => new Set(words.split(' '))

// ── what runs where ─────────────────────────────────────────────────────────

interface Run {
  step: LineStep
  /** On another machine (ssh, or a pod), and what its name says. null = here. */
  behind: Around | null
}

const IN_CONTAINER = set('docker podman docker-compose podman-compose kubectl oc')
const RAILS_RE = /^(?:rails|rake|bundle|spring)$/
const IN_POD_RE = /^(?:rails|rake|bundle|spring|mongosh?|mysqladmin|mariadb-admin|sqitch)$/

/** `docker compose exec -e RAILS_ENV=production web bin/rails db:migrate`: the command inside. A database in a container of this machine is one's own. */
function runsInside(c: ShellCommand): Run | null {
  if (!IN_CONTAINER.has(c.name)) return null
  const remote = c.name === 'kubectl' || c.name === 'oc'
  const from = c.argv.findIndex((w) => w === 'exec' || w === 'run')
  const at = from < 0 ? -1 : c.argv.findIndex((w, k) => k > from + 1 && (remote ? IN_POD_RE : RAILS_RE).test(commandBasename(w)))
  if (at < 0) return null
  const places: Record<string, string> = {}
  c.argv.slice(from, at).forEach((w, k, all) => {
    const m = /^(?:--env=|-e)?(RAILS_ENV|RACK_ENV|DATABASE_URL)=(.*)$/.exec(w)
    if (m && (w.startsWith('-') || /^(?:-e|--env|env)$/.test(all[k - 1] ?? '') || remote)) places[m[1]] = m[2]
  })
  const command: ShellCommand = { ...c, name: commandBasename(c.argv[at]), argv: c.argv.slice(at), origins: c.origins?.slice(at), places }
  return { step: { command, targets: [], stages: [command] }, behind: remote ? placeBehind(c) : placeAround(c) }
}

const runsOf = (steps: LineStep[]): Run[] =>
  steps.flatMap((step) => {
    const inside = runsInside(step.command)
    return [{ step, behind: placeAround(step.command) }, ...stepsBehind(step.command).map((s) => ({ step: s, behind: placeBehind(step.command) })), ...(inside ? [inside] : [])]
  })

// ── each tool ───────────────────────────────────────────────────────────────

const MONGO_DROPS_RE = /\.drop\s*\(|\b(?:dropDatabase|dropIndexes)['"]?\s*[(:]/
/** One index. It can be made again: only on a database that the line calls production (2026-12-30). */
const MONGO_DROPS_INDEX_RE = /\bdropIndex['"]?\s*[(:]/
/** `deleteMany({})`, `remove()`, `updateMany({}, …)`: a filter that every document meets. */
const MONGO_ROWS_RE = /\.(?:deleteMany|remove)\s*\(\s*(?:\{\s*\}\s*)?[,)]|\.updateMany\s*\(\s*\{\s*\}\s*,/

function mongoLoss({ step, behind }: Run, written: WrittenHere, misnamed: ReadonlySet<string>): DatabaseLoss | null {
  const argv = [step.command.name, ...step.command.argv.slice(1)]
  if (argv[0] !== 'mongosh' && argv[0] !== 'mongo') return null
  const files = argv.slice(1).map((w) => textOfFile(written, w.replace(/^--file=/, '')))
  const text = [...argv, givenOnLine(step, written), ...files].join('\n')
  const loss = MONGO_DROPS_RE.test(text) || (MONGO_DROPS_INDEX_RE.test(text) && isProductionMongo(argv, behind)) ? 'drop' : MONGO_ROWS_RE.test(text) ? 'rows' : null
  return loss === null || (isOwnMongo(argv, text, behind) && !argv.some((w) => usesVariable(w, misnamed))) ? null : loss
}

/** `mongodb://prod-db/shop`, `--host prod-db`, `shop_production`, or a machine that is called so. */
function isProductionMongo(argv: string[], behind: Around | null): boolean {
  const host = optionValue(argv, null, ['--host'])
  const target = argv.slice(1).find((w, k) => !w.startsWith('-') && !/^--?(?:eval|host|port|file|username|password|u|p|f)$/.test(argv[k])) ?? ''
  const url = /:\/\/|^\$/.test(target) ? ofDatabaseUrl(target) : { place: 'unsaid' as DatabasePlace, name: target }
  const said = [{ place: databasePlace(host?.replace(/:\d+$/, '')), by: host }, { place: url.place, by: target }].filter((t) => t.place !== 'unsaid')
  const places = said.length > 0 ? said.map((t) => seenFrom(behind, t.place, t.by)) : [seenFrom(behind, 'unsaid')]
  return places.includes('production') || (!places.includes('here') && !places.includes('tryout') && isProduction(url.name))
}

const MYSQLADMIN_VALUED = set('-h --host -P --port -u --user -S --socket -i --sleep --protocol --defaults-file --defaults-extra-file --default-character-set --connect-timeout --shutdown-timeout -c --count')
/** Commands of mysqladmin that take the next word. */
const TAKES_WORD_RE = /^(?:create|drop|kill|password|old-password)$/

function mysqladminLoss({ step, behind }: Run, runs: Run[]): DatabaseLoss | null {
  const { name, argv, places } = step.command
  if (name !== 'mysqladmin' && name !== 'mariadb-admin') return null
  const named = (from: string[], verb: string): string[] => {
    const w = positionals(from, MYSQLADMIN_VALUED)
    const out: string[] = []
    for (let k = 0; k < w.length; k++) if (TAKES_WORD_RE.test(w[k])) out.push(...(w[k++] === verb ? [w[k] ?? ''] : []))
    return out
  }
  const dropped = named(argv, 'drop')
  if (dropped.length === 0 || argv.some((w) => w === '--help' || w === '-?')) return null
  const host = optionValue(argv, '-h', ['--host']) ?? places?.MYSQL_HOST
  const place = seenFrom(behind, databasePlace(host), host)
  const created = runs.flatMap((r) => (r.step.command.name === name ? named(r.step.command.argv, 'create') : []))
  return isOwnRebuild(place, dropped, dropped.every((d) => created.includes(d))) ? null : 'drop'
}

const SQITCH_VALUED = set('-t --target --to-change --change --to -s --set --lock-timeout --registry --db-client --client -d --db-name -u --db-user --db-username -h --db-host -p --db-port -C --chdir --cd -f --plan-file --engine --onto-change --onto --upto-change --upto --mode')

/** `db:pg://host/shop`, `db:pg:shop_test`, `db:sqlite:dev.db`, or the name of a target. */
function ofTarget(target: string): { place: DatabasePlace; name: string } {
  const uri = target.replace(/^db:/, '')
  if (uri.includes('://') || /^sqlite:/i.test(uri)) return ofDatabaseUrl(uri)
  return { place: 'unsaid', name: uri.replace(/^\w+:/, '') }
}

/** Every change of the plan is taken back, or those after one: tables and what is in them. */
function sqitchLoss({ step, behind }: Run): DatabaseLoss | null {
  const { name, argv } = step.command
  if (name !== 'sqitch') return null
  const [verb, first] = positionals(argv, SQITCH_VALUED)
  if ((verb !== 'revert' && verb !== 'rebase') || argv.some((w) => w === '--help' || w === '--man')) return null
  const given = optionValue(argv, '-t', ['--target'])
  // `sqitch revert add_test_users` can be a change of the plan: only a name that is nothing but this counts.
  const said = given ?? (first !== undefined && (first.startsWith('db:') || /^(?:dev|devel|development|tests?|testing|local|sandbox|ci)$/i.test(first)) ? first : undefined)
  const target = said === undefined ? { place: 'unsaid' as DatabasePlace, name: '' } : ofTarget(said)
  const host = optionValue(argv, '-h', ['--db-host'])
  const place = seenFrom(behind, host === undefined ? target.place : databasePlace(host), host ?? said?.replace(/^db:/, ''))
  // `sqitch revert production`
  return isOwnRebuild(place, [target.name, optionValue(argv, '-d', ['--db-name']) ?? '', /^(?:prod|production|live)$/i.test(first ?? '') ? first : ''].filter((n) => n !== '')) ? null : 'schema'
}

const RAILS_DROPS_RE = /^(?:\w+:)*db:(?:drop|purge|reset|migrate:reset|schema:load|structure:load|setup|truncate_all|seed:replant)(?::|$)/
const RAILS_CHANGES_RE = /^(?:\w+:)*db:(?:migrate(?!:(?:status|name))|rollback|forward|prepare)(?::|$)/
/** "Display a list of the major tasks", "Do a dry run": https://ruby.github.io/rake/doc/command_line_usage_rdoc.html */
const RAKE_LOOKS_RE = /^(?:-[TDWPnH]|--(?:tasks|describe|where|prereqs|dry-run|help))(?:=|$)/

/** `RAILS_ENV=production bin/rails db:migrate`. Without the variable it is the development database. */
function railsLoss({ step }: Run): DatabaseLoss | null {
  const c = step.command
  let argv = toolArgv(c)
  // `bundle exec rails …`, `ruby bin/rails …`, `spring rails …`
  while (/^(?:bundle|ruby|spring|exec)$/.test(argv[0] ?? '')) argv = argv.slice(argv[1] === 'exec' ? 2 : 1)
  const tool = commandBasename(argv[0] ?? '')
  if ((tool !== 'rails' && tool !== 'rake') || argv.some((w) => (tool === 'rake' ? RAKE_LOOKS_RE : /^(?:-h|--help)$/).test(w))) return null
  const tasks = argv.slice(1).map((w) => w.replace(/\[.*$/, ''))
  const loss = tasks.some((t) => RAILS_DROPS_RE.test(t)) ? 'drop' : tasks.some((t) => RAILS_CHANGES_RE.test(t)) ? 'schema' : null
  if (loss === null) return null
  const setting = (name: string): string | undefined => argv.map((w) => (w.startsWith(name + '=') ? w.slice(name.length + 1) : undefined)).filter((v) => v !== undefined).pop() ?? c.places?.[name]
  if (!isProduction(setting('RAILS_ENV') || setting('RACK_ENV'))) return null
  // It takes the place of what config/database.yml says for production.
  const url = setting('DATABASE_URL')
  const own = url ? ofDatabaseUrl(url) : undefined
  return own?.place === 'here' && isOwnRebuild('here', [own.name]) ? null : loss
}

let lastLine: NormalizedOperation | undefined
let lastLosses: ReadonlySet<DatabaseLoss> = new Set()

/** What the tools on the line take away or change in a database that is not one's own. */
export function databaseLosses(op: NormalizedOperation): ReadonlySet<DatabaseLoss> {
  const line = VIEW_OF.get(op) ?? op
  if (line !== lastLine) {
    lastLine = line
    const steps = withGroupText(stepsOf(line))
    const written = writtenHere(steps, shellAnalysisOf(line)?.groupWrites)
    const runs = runsOf(steps)
    const misnamed = misnamedVariables(line.command ?? '')
    lastLosses = new Set(runs.flatMap((r) => mongoLoss(r, written, misnamed) ?? mysqladminLoss(r, runs) ?? sqitchLoss(r) ?? railsLoss(r) ?? []))
  }
  return lastLosses
}
