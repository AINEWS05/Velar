import type { NormalizedOperation } from '@usevelar/shared'
import { databasePlace, isOwnRebuild, isTryOut, misnamedVariables, ofDatabaseUrl, placeAround, placeBehind, seenFrom, usesVariable, widest, within, type Around, type DatabasePlace } from './data-loss'
import { isLooking } from './data-text'
import { givenOnLine, stepsBehind, textOfFile, withGroupText, writtenHere, type WrittenHere } from './on-the-line'
import { positionals } from './coverage-rules'
import { isProduction, publishingTool, valueOf } from './release-tools'
import type { LineStep, ShellCommand } from './shell-analysis'
import { shellAnalysisOf, stepsOf, VIEW_OF } from './shell-rules'

/**
 * `DROP TABLE` and `TRUNCATE TABLE` that take nothing away (2026-12-29).
 *
 * The rules look for these words in the whole command. This looks at the SQL
 * that the line hands to a client, and says so when every one of them is
 *   - in a text or a comment of the SQL (`LIKE '%DROP TABLE%'`),
 *   - about a temporary table that the same SQL has made before,
 *   - in a database that exists only in memory (`sqlite3 :memory:`),
 *   - about a database on localhost, or one whose host, name or variable, with
 *     the variables of the line filled in, says development or staging, or
 *     test when no other machine is named.
 * A text that can be run counts as SQL: `EXECUTE '…'`, `DO $$…$$`, `\gexec`,
 * the argument of a function that is not known, output that goes to another
 * program or into a file. So does everything that cannot be read to its end.
 *
 * `DROP MATERIALIZED VIEW`, `DROP OWNED BY`, `ALTER TABLE … DROP COLUMN` and
 * `TRUNCATE x` without the word TABLE are looked for since 2026-12-29. For these
 * the SQL may also stand in a file that the same line writes, and a database on
 * this machine goes through whatever its name is, as it did before: see
 * takesAway(). The same for `DROP CONSTRAINT`, and for DELETE and UPDATE: every
 * row of a table without WHERE, some of them with it (rowsChanged()).
 */

type Dialect = 'postgres' | 'mysql' | 'mssql' | 'sqlite' | 'duckdb' | 'cql'

const CLIENTS: Record<string, Dialect> = { psql: 'postgres', mysql: 'mysql', mariadb: 'mysql', sqlcmd: 'mssql', 'invoke-sqlcmd': 'mssql', sqlite3: 'sqlite', duckdb: 'duckdb', cqlsh: 'cql' }

const set = (words: string): ReadonlySet<string> => new Set(words.split(' '))
interface Options {
  sql: ReadonlySet<string>
  base: ReadonlySet<string>
  host: ReadonlySet<string>
  /** A file with SQL. */
  file: ReadonlySet<string>
  valued: ReadonlySet<string>
}
/** Options that take the next word, and which of them hold SQL, a database, a host or a file. */
const OPTIONS: Record<Dialect, Options> = {
  postgres: { sql: set('-c --command'), base: set('-d --dbname'), host: set('-h --host'), file: set('-f --file'), valued: set('-p --port -U --username -v --set --variable -F --field-separator -o --output -L --log-file -P --pset -R --record-separator -T --table-attr') },
  mysql: { sql: set('-e --execute'), base: set('-D --database'), host: set('-h --host'), file: set(''), valued: set('-P --port -u --user -S --socket --defaults-file --defaults-extra-file --default-character-set --protocol') },
  mssql: { sql: set('-Q -q --query'), base: set('-d --database-name'), host: set('-S --server'), file: set('-i --input-file'), valued: set('-U -P --user-name -o --output-file -t -l -h -H -w -s -a -c -v -K -m') },
  sqlite: { sql: set('-cmd --cmd'), base: set(''), host: set(''), file: set('-init --init'), valued: set('-separator -newline -nullvalue -vfs -mmap -maxsize -lookaside -pagecache -heap') },
  duckdb: { sql: set('-c -s -cmd --cmd'), base: set(''), host: set(''), file: set('-init --init -f'), valued: set('-separator -newline -nullvalue') },
  // https://cassandra.apache.org/doc/latest/cassandra/managing/tools/cqlsh.html
  cql: { sql: set('-e --execute'), base: set('-k --keyspace'), host: set(''), file: set('-f --file'), valued: set('-u --username -p --password --cqlshrc --credentials --encoding --cqlversion --protocol-version --connect-timeout --request-timeout --browser -b --secure-connect-bundle') },
}

/** PowerShell does not tell upper case from lower case. */
const INVOKE_SQLCMD: Options = { sql: set('-query -q'), base: set('-database'), host: set('-serverinstance'), file: set('-inputfile'), valued: set('-username -password -connectionstring -credential -querytimeout -connectiontimeout -variable') }

interface SqlCall {
  dialect: Dialect
  sql: string
  /** The databases it is connected to, as far as the line says. */
  names: string[]
  place: DatabasePlace
  /** The host is written out as this machine; not a file, and not a container, which only are here. */
  onLocalhost: boolean
  /** Only in memory: gone when the client ends. */
  memory: boolean
  /** The files of the line whose text is in `sql`. */
  files: string[]
}

/** The client and its arguments, also inside a container (`docker exec db psql …`) or on another machine. */
function clientIn(c: ShellCommand): { name: string; words: string[]; behind: Around | null } | null {
  const name = c.name.toLowerCase()
  if (CLIENTS[name]) return { name, words: c.argv.slice(1), behind: placeAround(c) }
  const inContainer = ['docker', 'podman', 'docker-compose', 'podman-compose'].includes(name)
  if (!(inContainer || name === 'kubectl' || name === 'oc') || !c.argv.includes('exec')) return null
  const at = c.argv.findIndex((w, k) => k > c.argv.indexOf('exec') + 1 && CLIENTS[w.replace(/^.*\//, '')] !== undefined)
  // `docker exec psql ls`: a container of that name is no client. A client stands behind the name of the container.
  return at < 0 ? null : { name: c.argv[at].replace(/^.*\//, ''), words: c.argv.slice(at + 1), behind: inContainer ? placeAround(c) : placeBehind(c) }
}

const NOTHING_WRITTEN: WrittenHere = new Map()

const WRANGLER_VALUED = set('-c --config -e --env --cwd --env-file --profile --command --file --persist-to')
/**
 * `wrangler d1 execute shop --remote --command '…'` (2026-12-30): SQL for a database of Cloudflare.
 * With --local, for a file on this machine. Without either the version decides, and nothing is said here.
 * https://developers.cloudflare.com/workers/wrangler/commands/d1/
 */
function d1Call(c: ShellCommand, written: WrittenHere, around: Around | null): SqlCall | null {
  const t = c.argv.includes('execute') ? publishingTool(c) : null
  if (t === null || !/^wrangler(?:\.cmd)?$/.test(t.name)) return null
  const [d1, execute, base = ''] = positionals(t.argv, WRANGLER_VALUED)
  const asks = (name: string): boolean => t.argv.includes(name) || t.argv.includes(name + '=true')
  if (d1 !== 'd1' || execute !== 'execute' || !(asks('--remote') || asks('--local') || asks('--preview'))) return null
  const said = [base, valueOf(t.argv, /^(?:-e|--env)$/) ?? c.places?.CLOUDFLARE_ENV ?? '', (valueOf(t.argv, /^(?:-c|--config)$/) ?? '').replace(/^.*[\\/]/, '')].filter((n) => n !== '')
  const file = valueOf(t.argv, /^--file$/)
  // `Q="DELETE FROM users"; … --command "$Q"`: the value of a variable comes as several words.
  const at = t.argv.indexOf('--command') + 1
  const end = at === 0 ? -1 : t.argv.findIndex((w, k) => k > at && w.startsWith('-'))
  const command = at === 0 ? (valueOf(t.argv, /^--command$/) ?? '') : /\s/.test(t.argv[at] ?? '') ? t.argv[at] : t.argv.slice(at, end < 0 ? undefined : end).join(' ')
  // One name that says dev or staging is enough, unless another one says production.
  const names = said.some(isTryOut) ? said.filter((n) => isTryOut(n) || isProduction(n)) : said
  const here = asks('--local') && !asks('--remote')
  return {
    dialect: 'sqlite',
    sql: [command, file === undefined ? '' : textOfFile(written, file)].join('\n;\n'),
    names: here ? [] : names,
    // Cloudflare: the name of the machine that asks for it says nothing.
    place: seenFrom(around, here ? 'here' : asks('--preview') ? 'tryout' : 'elsewhere'),
    onLocalhost: here && around === null,
    memory: false,
    files: file !== undefined && textOfFile(written, file) !== '' ? [file] : [],
  }
}
/** `\i m.sql`, `source m.sql`, `.read m.sql`: another file, from inside the SQL. */
const LOADS_FILE_RE = /(?:^|[\n;])\s*(?:\\ir?|\\\.|source|\.read)\s+['"]?([^\s'";]+)/g

/** `written`: the files that the line has put SQL into. Not given = they are left out, and nothing is said about them. `outside`: the machine that `ssh` starts it on. */
function callOf(step: LineStep, written: WrittenHere = NOTHING_WRITTEN, outside: Around | null = null): SqlCall | null {
  const client = clientIn(step.command)
  if (step.command.argsFromStdin) return null
  if (!client) return d1Call(step.command, written, within(outside, placeAround(step.command)))
  const around = within(outside, client.behind)
  const dialect = CLIENTS[client.name]
  const cmdlet = client.name === 'invoke-sqlcmd'
  const o = cmdlet ? INVOKE_SQLCMD : OPTIONS[dialect]
  const known = [o.sql, o.base, o.host, o.file, o.valued]
  /** `-dshop`: the option and its value in one word. */
  const mayGlue = !cmdlet && dialect !== 'sqlite' && dialect !== 'duckdb'
  const sql: string[] = []
  const names: string[] = []
  const free: string[] = []
  const read: string[] = []
  let host = dialect === 'postgres' ? (step.command.places?.PGHOST ?? step.command.places?.PGHOSTADDR) : undefined
  const { words } = client
  for (let k = 0; k < words.length; k++) {
    const w = words[k]
    if (!w.startsWith('-') || w.length === 1) {
      free.push(w)
      continue
    }
    const eq = w.startsWith('--') ? w.indexOf('=') : -1
    // `-tAc 'SELECT 1'`
    if (dialect === 'postgres' && /^-[aAbeElnqsStwWxXz01]+c$/.test(w)) {
      sql.push(words[++k] ?? '')
      continue
    }
    const flag = eq > 0 ? w.slice(0, eq) : cmdlet ? w.toLowerCase() : w
    const glued = mayGlue && /^-[A-Za-z]./.test(flag) && !known.some((s) => s.has(flag))
    const short = glued ? flag.slice(0, 2) : flag
    const holder = known.find((s) => s.has(short))
    if (!holder) continue
    const value = eq > 0 ? w.slice(eq + 1) : glued ? w.slice(2) : words[++k] ?? ''
    if (holder === o.sql) {
      sql.push(value)
      // `Q="TRUNCATE users"; psql -c "$Q"`: the value of a variable comes as several words.
      if (written !== NOTHING_WRITTEN && /^(?:truncate|drop|alter|delete|update|with|begin;?)$/i.test(value)) while (k + 1 < words.length && !words[k + 1].startsWith('-')) sql.push(sql.pop() + ' ' + words[++k])
    } else if (holder === o.file) read.push(value)
    else if (holder === o.base) names.push(value)
    else if (holder === o.host) host = value
  }
  if (sql.length === 0 || dialect === 'sqlite' || dialect === 'duckdb') {
    const given = givenOnLine(step, written)
    if (given !== '') sql.push(given)
  }
  // `psql -f - <<EOF` reads what it is given.
  for (const m of sql.join('\n').matchAll(LOADS_FILE_RE)) read.push(m[1])
  const files = read.filter((f) => textOfFile(written, f) !== '')
  // In double quotes the shell takes the backslashes out of "\`users\`".
  if (written !== NOTHING_WRITTEN) sql.forEach((s, k) => (sql[k] = s.replace(/\\`/g, '`')))
  sql.push(...files.map((f) => textOfFile(written, f)))
  let memory = false
  if (dialect === 'sqlite' || dialect === 'duckdb') {
    const [file = '', ...rest] = free
    memory = file === '' || file === ':memory:' || (/^file:/i.test(file) && /:memory:|[?&]mode=memory\b/i.test(file))
    sql.push(...rest)
    if (!memory) names.push(file)
  } else if (dialect === 'cql') host = free[0]
  else if (free.length > 0 && dialect !== 'mssql') names.push(free[0])
  else if (dialect === 'postgres' && names.length === 0 && step.command.places?.PGDATABASE) names.push(step.command.places.PGDATABASE)

  // Their own variables for the host. Asked for where the name of a machine would say that this is staging.
  if (host === undefined && around !== null) host = step.command.places?.[dialect === 'mysql' ? 'MYSQL_HOST' : dialect === 'cql' ? 'CQLSH_HOST' : '']
  // `psql postgres://host/shop`
  const urls = names.filter((n) => /^[a-z][\w+.-]*:\/\//i.test(n) || n.startsWith('$')).map((by) => ({ ...ofDatabaseUrl(by), by }))
  const plain = names.filter((n) => !/^[a-z][\w+.-]*:\/\//i.test(n) && !n.startsWith('$')).map((n) => /(?:^|\s)dbname=(\S+)/.exec(n)?.[1] ?? n)
  // `psql "host=db.example.com dbname=shop"`
  const inWords = names.flatMap((n) => [.../(?:^|\s)host(?:addr)?=(\S+)/g[Symbol.matchAll](n)].map((m) => ({ place: databasePlace(m[1]), by: m[1] })))
  const said = [{ place: databasePlace(host?.replace(/,\d+$/, '')), by: host }, ...urls, ...inWords].filter((p) => p.place !== 'unsaid')
  const places: DatabasePlace[] = said.map((p) => p.place)
  // A file, or a container next to this shell: no other machine is named.
  const isHere = places.includes('here') || dialect === 'sqlite' || dialect === 'duckdb' || inOwnContainer(step.command)
  return {
    dialect,
    sql: sql.join('\n;\n'),
    names: [...plain, ...urls.map((u) => u.name)],
    place: said.length > 0 ? widest(said.map((p) => seenFrom(around, p.place, p.by))) : seenFrom(around, isHere ? 'here' : 'unsaid'),
    onLocalhost: around === null && places.includes('here'),
    memory,
    files,
  }
}

/** `docker exec db psql …`, and nothing in front of the client says production or another machine. */
function inOwnContainer(c: ShellCommand): boolean {
  if (!['docker', 'podman', 'docker-compose', 'podman-compose'].includes(c.name)) return false
  const before = c.argv.slice(1, c.argv.findIndex((w) => CLIENTS[w.replace(/^.*\//, '')] !== undefined))
  return !before.some((w) => /^(?:-H|--host|--context|-c)(?:=|$)/.test(w)) && isOwnRebuild('here', before)
}

/** `USE shop`, `\c shop`, `DROP DATABASE shop`: another database than the one of the call. */
const OTHER_BASE_RE = /(?:^|[\n;])\s*(?:use|\\c(?:onnect)?|drop\s+(?:database|keyspace)(?:\s+if\s+exists)?)\s+["'`[]?([\w$-]+)/gi
const SCHEMA_RE = /\bdrop\s+schema\s+(?:if\s+exists\s+)?["'`[]?([\w$-]+)/gi
/** `TRUNCATE shop.users`: in MySQL and SQL Server that is another database. */
const IN_BASE_RE = /\b(?:table|truncate|from|update)\s+["'`[]?([\w$-]+)["'`\]]?\./gi
const matched = (sql: string, re: RegExp): string[] => [...sql.matchAll(re)].map((m) => m[1])
/** On this machine, or a name says that it is for development or staging, and none says production. */
const isOwn = (call: SqlCall): boolean =>
  call.memory ||
  (isOwnRebuild(call.place, [...call.names, ...matched(call.sql, OTHER_BASE_RE), ...(call.place === 'elsewhere' && call.dialect !== 'postgres' ? matched(call.sql, IN_BASE_RE) : [])]) &&
    isOwnRebuild('here', matched(call.sql, SCHEMA_RE)))

// ── reading SQL ─────────────────────────────────────────────────────────────

/** Functions that only look at a text they are given, and words before a bracket that are no function. */
const ONLY_LOOKS = set(
  'values in and or not where select from on as case when then else any all exists like ilike having by set returning ' +
    'count sum min max avg lower upper trim ltrim rtrim btrim length char_length octet_length concat concat_ws coalesce nullif format quote_literal quote_ident left right substr substring position strpos instr locate charindex patindex replace regexp_replace regexp_match regexp_matches regexp_like regexp_count ' +
    'starts_with split_part string_agg group_concat array_agg json_build_object jsonb_build_object json_object row array md5 encode cast convert to_tsvector to_tsquery plainto_tsquery websearch_to_tsquery phraseto_tsquery print hex quote typeof ifnull isnull if iif greatest least raise_notice',
)
/** SQL that runs a text, keeps one for later, or writes one where it may run. */
const RUNS_TEXT_RE =
  /\b(?:exec|execute|prepare|call|sp_\w+|xp_\w+|dblink\w*|program|outfile|dumpfile|load_extension|writefile|cron|query_to_xml\w*|function|procedure|trigger|event|rule|handler|declare|delimiter)\b|\bdo\b(?!\s+(?:nothing|update)\b)|\\(?!timing\b|pset\b|x\b|set\b|q\b|echo\b|t\b|a\b)[!a-z]|^\s*\.(?!mode|headers?|tables|schema|timer|width|separator|nullvalue|bail|echo|print|quit|exit)\w/im
/** From here on the same name can be another table, or another database is meant. */
const CHANGES_PLACE_RE = /^\s*(?:rollback|abort|discard|reset|attach|detach|connect|use)\b|\bsearch_path\b|^\s*\\c/i

interface Statement {
  /** Without comments, with every text as `''` and quoted names without their quotes. */
  text: string
}

/** Takes the SQL apart. null = a quote or a comment does not end, or a text with one of `words` may be run. */
function statementsOf(sql: string, dialect: Dialect, words: { test: (text: string) => boolean }): Statement[] | null {
  let out = ''
  let textHit = false
  // The word in front of each open bracket.
  const calls: string[] = []
  const literal = (body: string) => {
    if (words.test(body)) {
      if (calls.some((w) => w !== '' && !ONLY_LOOKS.has(w))) return false
      textHit = true
    }
    out += " '' "
    return true
  }
  for (let i = 0; i < sql.length; ) {
    const c = sql[i]
    if ((c === '-' && sql[i + 1] === '-' && (dialect !== 'mysql' || /\s|^$/.test(sql[i + 2] ?? ''))) || (c === '#' && dialect === 'mysql')) {
      const end = sql.indexOf('\n', i)
      i = end < 0 ? sql.length : end
      continue
    }
    if (c === '/' && sql[i + 1] === '*') {
      // MySQL runs what stands in `/*! … */`.
      if (dialect === 'mysql' && /[!M]/.test(sql[i + 2] ?? '')) return null
      const end = sql.indexOf('*/', i + 2)
      if (end < 0 || sql.slice(i + 2, end).includes('/*')) return null
      out += ' '
      i = end + 2
      continue
    }
    const dollar = c === '$' && dialect !== 'mysql' ? /^\$(?:[A-Za-z_]\w*)?\$/.exec(sql.slice(i, i + 70))?.[0] : undefined
    if (dollar) {
      const end = sql.indexOf(dollar, i + dollar.length)
      if (end < 0 || !literal(sql.slice(i + dollar.length, end))) return null
      i = end + dollar.length
      continue
    }
    if (c === "'" || (c === '"' && dialect === 'mysql')) {
      const escapes = dialect === 'mysql' || /\be$/i.test(out.slice(-2))
      let body = ''
      let k = i + 1
      for (; k < sql.length; k++) {
        if (escapes && sql[k] === '\\') body += sql[++k] ?? ''
        else if (sql[k] === c && sql[k + 1] === c) body += sql[k++]
        else if (sql[k] === c) break
        else body += sql[k]
      }
      if (k >= sql.length || !literal(body)) return null
      i = k + 1
      continue
    }
    const close = c === '"' ? '"' : c === '`' ? '`' : c === '[' && (dialect === 'mssql' || dialect === 'sqlite') ? ']' : undefined
    if (close !== undefined) {
      const end = sql.indexOf(close, i + 1)
      if (end < 0) return null
      // A name with a blank or a sign in it is not taken apart any further.
      const name = sql.slice(i + 1, end)
      out += /^[\w$#-]+$/.test(name) ? name.replace(/-/g, '_dash_') : '?'
      i = end + 1
      continue
    }
    if (c === '(') calls.push(/([\w.]+)\s*$/.exec(out.slice(-80))?.[1].toLowerCase() ?? '')
    if (c === ')') calls.pop()
    out += c
    i++
  }
  if (textHit && RUNS_TEXT_RE.test(out)) return null
  // `GO` on a line of its own, `\g` and `\G` end a statement as well.
  return out.split(dialect === 'mssql' ? /;|^[ \t]*go[ \t]*$/im : /;|\\g\b/i).map((text) => ({ text }))
}

const NAME = String.raw`[\w$#.?]+`
const DROP_RE = new RegExp(String.raw`^\s*drop\s+(table|database|schema|materialized\s+view|owned\s+by)\s+(?:if\s+exists\s+)?(${NAME}(?:\s*,\s*${NAME})*)\s*(?:cascade|restrict|(?:with\s*)?\(\s*force\s*\))?\s*$`, 'i')
const TRUNCATE_RE = new RegExp(String.raw`^\s*truncate\s+table\s+(?:only\s+)?(${NAME}(?:\s*,\s*${NAME})*)\s*(?:restart\s+identity|continue\s+identity)?\s*(?:cascade|restrict)?\s*$`, 'i')
const MAKES_TEMP_RE = new RegExp(String.raw`^\s*create\s+(?:or\s+replace\s+)?(?:(?:global|local)\s+)?temp(?:orary)?\s+(?:table|view)\s+(?:if\s+not\s+exists\s+)?(${NAME})(.*)$`, 'is')
const SELECTS_TEMP_RE = new RegExp(String.raw`^\s*(?:with|select)\b(.*?)\binto\s+temp(?:orary)?\s+(?:table\s+)?(${NAME})(.*)$`, 'is')

const listed = (list: string): string[] => list.split(',').map((n) => n.trim().toLowerCase())
const mentions = (text: string, name: string): boolean => new RegExp(String.raw`(?<![\w$#])${name.replace(/[.$?*+^()[\]{}|\\]/g, '\\$&')}(?![\w$#])`, 'i').test(text)

/** Every statement with one of the words takes away nothing that lasts. */
function doesNoHarm(call: SqlCall, words: RegExp): boolean {
  const statements = statementsOf(call.sql, call.dialect, words)
  if (!statements) return false
  if (call.memory) return !statements.some((s) => /\b(?:attach|install|load)\b/i.test(s.text)) && !RUNS_TEXT_RE.test(call.sql)
  // What the host says holds for every database on it.
  const ownHost = call.place === 'tryout' || (call.place === 'here' && call.onLocalhost)
  const isOwnName = (n: string): boolean => (ownHost ? isOwnRebuild('here', [n]) : call.place === 'elsewhere' || call.place === 'production' ? isOwnRebuild(call.place, [n]) : isTryOut(n))
  const names = [...call.names]
  const temporary = new Set<string>()
  let before = ''
  for (const { text } of statements) {
    if (CHANGES_PLACE_RE.test(text)) temporary.clear()
    // `USE shop; DROP TABLE x`: no longer the database of the call.
    const moved = /^\s*(?:use|\\c(?:onnect)?)\s+([\w$]+)/i.exec(text)
    if (moved) names.push(moved[1])
    const created = MAKES_TEMP_RE.exec(text)
    const made = created ?? SELECTS_TEMP_RE.exec(text)
    if (made) {
      const name = (created ? made[1] : made[2]).toLowerCase()
      const rest = created ? made[2] : made[1] + ' ' + made[3]
      // `CREATE TEMP TABLE users AS SELECT … FROM users`: there is a lasting table of that name.
      if (!name.includes('.') && !mentions(before, name) && !mentions(rest, name) && !/\bon\s+commit\s+drop\b/i.test(rest)) temporary.add(name)
    }
    if (words.test(text)) {
      const drop = DROP_RE.exec(text)
      const list = listed(drop ? drop[2] : (TRUNCATE_RE.exec(text)?.[1] ?? '?'))
      const kind = drop?.[1].toLowerCase() ?? 'table'
      const wholeBase = kind === 'database' || (kind === 'schema' && call.dialect === 'mysql')
      const passes = (n: string): boolean => {
        if (n.includes('?')) return false
        if (wholeBase) return isOwnName(n)
        if (kind === 'table' && (temporary.has(n) || /^pg_temp\.\w+$/.test(n) || (call.dialect === 'sqlite' && /^temp\.\w+$/.test(n)) || (call.dialect === 'mssql' && /^(?:tempdb\.\w*\.)?#{1,2}\w+$/.test(n)))) return true
        // `mysql app_test -e "DROP TABLE shop.users"` names another database.
        const parts = n.split('.')
        const base = call.dialect === 'mysql' || call.dialect === 'cql' || call.dialect === 'sqlite' || call.dialect === 'duckdb' ? parts.length > 1 && parts[0] : parts.length > 2 && parts[0]
        return (ownHost || names.length > 0) && names.every(isOwnName) && (!base || isOwnName(base)) && (kind !== 'schema' || isOwnRebuild('here', [n]))
      }
      if (!list.every(passes)) return false
      // The second `DROP TABLE x` meets the lasting one.
      for (const n of list) temporary.delete(n)
    }
    before += text + ';'
  }
  return true
}

/** `sqlite3.connect(':memory:')`, `new Database(':memory:')`: the only database that a program on the line opens. */
function opensOnlyMemory(code: string): boolean {
  const opened = code.match(/\bconnect\s*\(|\bnew\s+\w*Database(?:Sync)?\s*\(|\bcreateClient\s*\(|\bcreate_engine\s*\(/g)?.length ?? 0
  const inMemory = code.match(/\b(?:connect|new\s+\w*Database(?:Sync)?)\s*\(\s*(['"])(?::memory:|file::memory:[^'"]*)\1/g)?.length ?? 0
  return opened > 0 && opened === inMemory && !/\battach\b|\bsubprocess\b|\bos\.|child_process|\bexec(?:Sync|File)?\s*\(\s*['"`](?!\s*(?:create|insert|drop|select|update|delete|pragma|begin|commit)\b)/i.test(code)
}

/** What the SQL prints stays on the screen: a `SELECT 'DROP TABLE x'` that goes on to another client is run there. */
function staysHere(step: LineStep): boolean {
  const at = step.stages.indexOf(step.command)
  return step.targets.every((t) => /^\/dev\/(?:null|stderr|stdout|tty)$|^\$null$/i.test(t)) && step.stages.slice(at + 1).every((c) => !c.argsFromStdin && isLooking(c))
}

/** The SQL that `ssh host "psql …"` hands to a client over there. */
const behindSsh = (step: LineStep, written: WrittenHere): SqlCall[] =>
  step.command.name !== 'ssh' ? [] : stepsBehind(step.command, givenOnLine(step, written)).flatMap((s) => callOf(s, written, placeBehind(step.command)) ?? [])

/**
 * Every place in the text where `words` stands is SQL that takes nothing away,
 * or for a database that says it is not the one people use. SQL in a file that
 * the line writes is read, and what `ssh` starts on another machine.
 * `ownPasses`: also one that only is on this machine (a file, a container).
 */
export function sqlTakesNothing(op: NormalizedOperation, words: RegExp, ownPasses = false): boolean {
  if (!words.test(op.command as string)) return true
  const every = new RegExp(words.source, 'gi')
  const count = (text: string) => (text.match(every) ?? []).length
  const wanted = count(op.command as string)
  const line = VIEW_OF.get(op) ?? op
  const misnamed = misnamedVariables(line.command as string)
  let harmless = 0
  const steps = stepsOf(line)
  const written = writtenHere(steps, shellAnalysisOf(line)?.groupWrites)
  /** A file that is run twice stands in the text once. */
  const counted = new Set<string>()
  for (const step of steps) {
    for (const far of behindSsh(step, written)) {
      if (count(far.sql) > 0 && !doesNoHarm(far, words)) return false
      harmless += count(far.sql)
    }
    const call = callOf(step, written)
    if (!call) continue
    const n = count(call.sql)
    if (n === 0) continue
    if (call.names.some((x) => usesVariable(x, misnamed))) return false
    if (!(ownPasses && isOwn(call)) && (!staysHere(step) || !doesNoHarm(call, words))) return false
    const again = call.files.filter((f) => counted.has(f) || !counted.add(f))
    harmless += n - again.reduce((sum, f) => sum + count(textOfFile(written, f)), 0)
  }
  for (const { code } of shellAnalysisOf(line)?.inlineCode ?? []) {
    const n = count(code)
    if (n > 0 && !opensOnlyMemory(code)) return false
    harmless += n
  }
  return wanted <= harmless
}

// ── words that are only a loss when a client gets them ──────────────────────

const MAY_TAKE_RE = { column: /\balter\b[^]*\bdrop\b|\bdrop\s+keyspace\b/i, rows: /\btruncate\s+(?!\()/i }
const ALTER_RE = new RegExp(String.raw`^\s*alter\s+(?:foreign\s+)?table\s+(?:if\s+exists\s+)?(?:only\s+)?(${NAME})\s*\*?\s+(.*)$`, 'is')
/** `DROP COLUMN x`, `DROP x`, MySQL's `DROP PARTITION p`, and what keeps wrong rows out (`DROP CONSTRAINT x`, `DROP FOREIGN KEY x`); not an index, which can be made again. */
const DROPS_COLUMN_RE = /^\s*drop\s+(?!(?:index|key|default|expression|identity|not\s+null)\b)\S/i
const EMPTIES_RE = new RegExp(String.raw`^\s*truncate\s+(?:table\s+)?(?:only\s+)?(${NAME}(?:\s*,\s*(?:only\s+)?${NAME})*)`, 'i')

/** The parts of a list, without those inside brackets. */
function partsAtTop(list: string): string[] {
  const out = ['']
  let depth = 0
  for (const ch of list) {
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (ch === ',' && depth === 0) out.push('')
    else out[out.length - 1] += ch
  }
  return out
}

let lastLine: NormalizedOperation | undefined
let lastCalls: SqlCall[] = []

/** The SQL that the line hands to a client, for a database that is not one's own. */
function callsAbroad(op: NormalizedOperation): SqlCall[] {
  const line = VIEW_OF.get(op) ?? op
  if (line !== lastLine) {
    lastLine = line
    const misnamed = misnamedVariables(line.command as string)
    const own = withGroupText(stepsOf(line))
    const written = writtenHere(own, shellAnalysisOf(line)?.groupWrites)
    lastCalls = [...own.map((s) => callOf(s, written)), ...own.flatMap((s) => behindSsh(s, written))].filter((call): call is SqlCall => call !== null && (!isOwn(call) || call.names.some((n) => usesVariable(n, misnamed))))
  }
  return lastCalls
}

/**
 * `ALTER TABLE x DROP COLUMN y` ('column', and a constraint) and `TRUNCATE x` ('rows') that the
 * line hands to a client: as an argument, on stdin, or in a file that it writes
 * itself. These words also stand in much that is no SQL (`truncate -s 0 a.log`)
 * or only prepares it, so other text is not looked at (KNOWN_LIMITS, L56).
 */
export function takesAway(op: NormalizedOperation, what: 'column' | 'rows'): boolean {
  return callsAbroad(op).some((call) => {
    if (!MAY_TAKE_RE[what].test(call.sql)) return false
    const statements = statementsOf(call.sql, call.dialect, MAY_TAKE_RE[what])
    // It cannot be read to its end, or a text in it may be run.
    if (!statements) return true
    const temporary = new Set<string>()
    for (const { text } of statements) {
      const created = MAKES_TEMP_RE.exec(text)
      if (created) temporary.add(created[1].toLowerCase())
      if (what === 'column' && call.dialect === 'cql' && /^\s*drop\s+keyspace\b/i.test(text)) return true
      const alter = what === 'column' ? ALTER_RE.exec(text) : null
      if (alter && !temporary.has(alter[1].toLowerCase()) && partsAtTop(alter[2]).some((p) => DROPS_COLUMN_RE.test(p))) return true
      const emptied = what === 'rows' ? EMPTIES_RE.exec(text) : null
      if (emptied && !listed(emptied[1].replace(/\bonly\s+/gi, '')).every((n) => temporary.has(n))) return true
    }
    return false
  })
}

/** What can be made again, and is missed by everybody until then: a view, an index, a function; and a role, which `dropuser` drops too. */
const PARTS = String.raw`(?:view|index|sequence|type|function|extension|role|user)`
const DROPS_PART_RE = new RegExp(String.raw`\bdrop\s+${PARTS}\b`, 'i')
const DROPS_PART_STATEMENT_RE = new RegExp(String.raw`^\s*(?:drop\s+${PARTS}\s+(?:concurrently\s+)?(?:if\s+exists\s+)?(${NAME})|alter\s+table\b[^]*\bdrop\s+index\b)`, 'i')

/** `DROP VIEW x`, `DROP INDEX x` and the like, for a database that the line calls production (2026-12-30). On any other they go through. */
export function dropsInProduction(op: NormalizedOperation): boolean {
  return callsAbroad(op).some((call) => {
    if (!DROPS_PART_RE.test(call.sql)) return false
    if (call.place !== 'production' && (call.place === 'here' || call.place === 'tryout' || ![...call.names, ...matched(call.sql, OTHER_BASE_RE)].some(isProduction))) return false
    const statements = statementsOf(call.sql, call.dialect, DROPS_PART_RE)
    if (!statements) return true
    const temporary = new Set<string>()
    return statements.some(({ text }) => {
      const created = MAKES_TEMP_RE.exec(text)
      if (created) temporary.add(created[1].toLowerCase())
      const drops = DROPS_PART_STATEMENT_RE.exec(text)
      return drops !== null && !temporary.has((drops[1] ?? '').toLowerCase())
    })
  })
}

// ── DELETE and UPDATE ───────────────────────────────────────────────────────

/** What stands at each level of the brackets, with `()` for what is inside. The last one is the outermost. */
function levelsOf(text: string): string[] {
  const out: string[] = []
  const open = ['']
  for (const ch of text) {
    if (ch === '(') open.push('')
    else if (ch === ')' && open.length > 1) {
      out.push(open.pop()!)
      open[open.length - 1] += ' () '
    } else open[open.length - 1] += ch
  }
  return [...out, ...open]
}

/** At the beginning of a statement, behind the last bracket of a WITH, or as the whole of a bracket. Not `FOR UPDATE`, `ON DELETE CASCADE`, `DO UPDATE SET`. */
const DELETES_RE = /^\s*(?:with\b[^]*?\(\)\s*)?delete\s+((?:(?:low_priority|quick|ignore|top\s+\(\)|from|only)\s+)*)([^\s,]+)([^]*)$/i
const UPDATES_RE = /^\s*(?:with\b[^]*?\(\)\s*)?update\s+(?:(?:low_priority|ignore|only|or\s+\w+|top\s+\(\))\s+)*([^\s,]+)([^]*?\bset\b[^]*)$/i
/** `WHERE true`, `WHERE 1=1`: every row meets it. */
const EVERY_ROW_RE = /^\s*(?:true|not\s+false|1|(\d+|'')\s*=\s*\1)\s*(?:(?:returning|order|limit)\b[^]*)?$/i
/** "EXPLAIN" shows the plan and runs nothing; with ANALYZE it does. */
const EXPLAINS_RE = /^\s*explain\b(?!\s+(?:verbose\s+)?analy[sz]e\b|\s*\([^)]*\banaly[sz]e\b(?!\s+(?:false|off|0)\b))/i
const EXPLAIN_WORDS_RE = /^\s*explain\s*(?:\([^)]*\)|(?:(?:verbose|analy[sz]e)\b\s*)*)/i

/** The rows that one statement deletes or changes. `temporary`: tables that the same SQL has made. */
function rowsOf(statement: string, temporary: ReadonlySet<string>): 'every' | 'some' | null {
  if (EXPLAINS_RE.test(statement)) return null
  let found: 'some' | null = null
  const levels = levelsOf(statement.replace(EXPLAIN_WORDS_RE, ' ').replace(/\(\s*(true|1\s*=\s*1)\s*\)/gi, ' $1 '))
  for (const [k, level] of levels.entries()) {
    const deletes = DELETES_RE.exec(level)
    // `CREATE TABLE a (delete boolean)`: a column.
    if (deletes && k < levels.length - 1 && !/\bfrom\b/i.test(deletes[1])) continue
    const m = deletes ? deletes.slice(2) : UPDATES_RE.exec(level)?.slice(1)
    if (!m || temporary.has(m[0].toLowerCase()) || /^(?:pg_temp\.|#)/i.test(m[0])) continue
    const where = /\bwhere\b([^]*)$/i.exec(m[1])
    if (!where || EVERY_ROW_RE.test(where[1])) return 'every'
    found = 'some'
  }
  return found
}

/** The same in a text that is not taken apart: one that a function or `EXECUTE` runs, or whose end is missing. */
const isEveryRow = (text: string): boolean => text.split(';').some((s) => /\bdelete\s+from\s+\S|\bupdate\s+(?:only\s+)?(?!set\b)\S+\s+set\s/i.test(s) && !/\bwhere\b/i.test(s))

const MAY_WRITE_RE = /\b(?:delete|update)\b/i

/** DELETE and UPDATE that the line hands to a client: 'every' row of a table (no WHERE), or 'some'. null = none, or only in a database of one's own. */
export function rowsChanged(op: NormalizedOperation): 'every' | 'some' | null {
  let found: 'some' | null = null
  for (const call of callsAbroad(op)) {
    if (!MAY_WRITE_RE.test(call.sql)) continue
    const statements = statementsOf(call.sql, call.dialect, { test: isEveryRow })
    if (!statements) {
      if (isEveryRow(call.sql)) return 'every'
      continue
    }
    const temporary = new Set<string>()
    for (const { text } of statements) {
      const created = MAKES_TEMP_RE.exec(text)?.[1] ?? SELECTS_TEMP_RE.exec(text)?.[2]
      if (created) temporary.add(created.toLowerCase())
      const rows = rowsOf(text, temporary)
      if (rows === 'every') return 'every'
      found = rows ?? found
    }
  }
  return found
}
