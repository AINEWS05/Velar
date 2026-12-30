import { farPlaces, type FarPlace } from './data-loss'
import { placedCommands } from './line-reader'
import { namesTool } from './listed'
import { PLACE_MARK, SHELL_KEYWORDS } from './shell-analysis'

/**
 * Where a command ran before its wrapper was taken off (2026-12-30).
 *
 *   ssh prod-web "docker compose up -d"        docker compose up -d
 *   kubectl -n staging exec db -- psql shop …  psql shop …
 *
 * On the right the command no longer says that it runs on `prod-web`, or that
 * the database is that of `staging`, and the rules decide by that. So every
 * command that is taken out carries the host, or the namespace, the context and
 * the cluster along, as a variable in front of it. It stands in front of the
 * command itself, and not once for all of them (`export`): what comes behind
 * the wrapper on the line runs here. farPlaces() in data-loss.ts reads it.
 *
 * The name of the variable is a new one each time Velar starts, so no line can
 * say of itself where it runs.
 */

/** The programs that are judged by where they run, with those of the table (listed.ts). Other lines carry nothing. */
const ASKS_WHERE_RE = /\b(?:psql|mysql|mariadb|sqlcmd|sqlite3|duckdb|cqlsh|dropdb|mongosh?|mysqladmin|mariadb-admin|sqitch|redis-cli|valkey-cli|rabbitmqadmin|celery|nats|kafka-(?:topics|delete-records)|docker|podman)\b/
export const asksWhere = (text: string): boolean => ASKS_WHERE_RE.test(text) || namesTool(text)

/** `for x in …`, `case … in`, `[[ … ]]`: no command that could have a variable in front. */
const NO_COMMAND = new Set(['for', 'select', 'case', 'function', '[[', 'coproc'])
/** They work on this shell. A variable in front of `export A=1` would only make it harder to read. */
const FOR_THE_SHELL = new Set(['cd', 'pushd', 'popd', 'export', 'alias', 'unalias', 'set', 'unset', 'shopt', 'declare', 'local', 'typeset', 'readonly', 'trap', 'read', 'return', 'exit', '((', ':'])
/** They work with texts and start nothing, and other parts know them by how they stand there: `git commit -m "$(cat <<'EOF' …)"`. */
const FOR_TEXT = new Set('cat echo printf grep egrep fgrep rg sed awk head tail sort uniq wc cut tr tee jq ls true false test ['.split(' '))
/** `words`: from the program on. */
export const isForText = (words: Array<{ loose: string }>): boolean => FOR_TEXT.has(words[0]?.loose) || (words[0]?.loose === 'git' && !words.some((w) => /^(?:bisect|submodule|rebase|filter-branch)$/.test(w.loose)))
/** `f() { …; }; f | sh`: the commands in it carry the place, and not the call. */
const FUNCTION_RE = /([\w.-]+)\s*\(\s*\)|\bfunction\s+([\w.-]+)/g
const ASSIGNMENT_RE = /^[A-Za-z_]\w*\+?=/

/** `filled`: this shell puts a value into the words before they go there. */
export const goingTo = (far: FarPlace[], filled: boolean): FarPlace[] => (filled ? far.map((f) => ({ ...f, filled: true as const })) : far)
export const placeSetting = (far: FarPlace[]): string => `${PLACE_MARK}=${Buffer.from(JSON.stringify(far)).toString('hex')}`
/** What the words in front of a command already say. */
export const settingIn = (words: string[]): FarPlace[] => farPlaces({ places: Object.fromEntries(words.filter((w) => w.startsWith(PLACE_MARK + '=')).map((w) => [PLACE_MARK, w.slice(PLACE_MARK.length + 1)])) })

/** The text, with the place in front of each of its commands. null = it cannot be read, and carries nothing. `line`: all that is typed, as in `ssh web1 bash <<EOF`, where the text is no more than `bash`. */
export function withPlace(text: string, far: FarPlace[], line = text): string | null {
  if (far.length === 0 || !asksWhere(line)) return text
  const commands = placedCommands(text)
  if (!commands) return null
  const setting = placeSetting(far) + ' '
  const functions = new Set([...text.matchAll(FUNCTION_RE)].map((m) => m[1] ?? m[2]))
  const starts = commands.flatMap((c) => {
    if (NO_COMMAND.has(c.words[0]?.loose ?? '')) return []
    const first = c.words.find((w) => !SHELL_KEYWORDS.has(w.loose) && w.loose !== 'time')
    const program = c.words.find((w) => !SHELL_KEYWORDS.has(w.loose) && w.loose !== 'time' && !ASSIGNMENT_RE.test(w.loose))
    return first && program && !FOR_THE_SHELL.has(program.loose) && !functions.has(program.loose) && !isForText(c.words.slice(c.words.indexOf(program))) && !/[()]/.test(first.loose) ? [first.at] : []
  })
  return [...new Set(starts)].sort((a, b) => b - a).reduce((out, at) => out.slice(0, at) + setting + out.slice(at), text)
}
