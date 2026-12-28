import type { NormalizedOperation } from '@usevelar/shared'
import { commandsStartedBy } from './built-command'
import { NAMES_ONLY } from './data-text'
import { globMatcher } from './glob-match'
import { dataWords } from './listing'
import { analyzeShellCommand, expandBraces, type ShellCommand } from './shell-analysis'
import { shellAnalysisOf } from './shell-rules'

/**
 * A `.env` file reached through a wildcard: `cat .en*`, `cat .[e]nv`,
 * `head ./.en?`, `cat ~/.e*` (2026-12-27).
 *
 * When the wildcard is in the folder of the project, the shell analysis has
 * already put the names of the folder next to it, and the text rule sees
 * `.env` there, or sees that only `.env.example` is meant. What is left are
 * the wildcards for which no name was found: another folder, a folder after
 * `cd`, a file that comes later on the same line. For those the wildcard itself
 * is asked whether it can mean `.env`.
 */

const ENV_FILES = ['.env', '.env.local', '.env.production', '.env.development', '.env.staging', '.env.test']
/** What `.*` and `.[!.]*` match as well: a wildcard for every hidden file, not one for `.env`. */
const OTHER_FILES = ['.qqq', '.qqqq', '.qqqqqqqq']

/** 'env': made for `.env` (`.e*`). 'any': every hidden file (`.*`). null: no `.env`. */
function meansEnv(word: string, { dots = false, ignoreCase = false } = {}): 'env' | 'any' | null {
  const name = word.replace(/\\/g, '/').split('/').pop() ?? ''
  // The shell matches a dot at the start only with a dot.
  if (!/[*?[]/.test(name) || (!name.startsWith('.') && !dots)) return null
  // `.{e,f}*`
  const globs = expandBraces(name).map((n) => globMatcher(n, { slashSensitive: true, caseInsensitive: ignoreCase }))
  const matches = (files: string[]) => globs.some((g) => files.some((f) => g.test(f)))
  return !matches(ENV_FILES) ? null : matches(OTHER_FILES) ? 'any' : 'env'
}

/** Shows what the files hold, whatever they are. */
const SHOWS = new Set([
  'cat', 'tac', 'less', 'more', 'most', 'head', 'tail', 'bat', 'batcat', 'nl', 'strings', 'xxd', 'od', 'hexdump', 'base64', 'base32', 'basenc', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'awk', 'gawk', 'mawk', 'sed', 'cut', 'sort', 'uniq',
  'diff', 'cmp', 'comm', 'paste', 'join', 'column', 'fold', 'fmt', 'pr', 'rev', 'tr', 'tee', 'dd', 'jq', 'yq', 'curl', 'wget', 'nc', 'ncat', 'openssl', 'gpg', 'gzip', 'zcat', 'source', '.', 'view', 'vim', 'vi', 'nano', 'findstr', 'select-string', 'certutil',
])
/** Take names, or do nothing with what is in the files. git add has a rule of its own (bulk-env.ts). */
const NO_READING = new Set([...NAMES_ONLY, 'echo', 'printf', 'cd', 'pushd', 'git', 'touch', 'set', 'compgen', 'true', ':'])
/** What follows is left out. */
const LEAVES_OUT_RE = /^(?:-x|-not|--exclude|--ignore|--ignore-file|--exclude-dir)$/

function namesEnvByWildcard(c: ShellCommand, dots: boolean): boolean {
  if (!c.wild || c.loopHeader || NO_READING.has(c.name)) return false
  return c.wild.some((k) => {
    const means = meansEnv(c.argv[k], { dots, ignoreCase: c.cmdlet })
    // `mv app/.[!.]* .` moves the hidden files of a template. It shows none of them.
    if (means === null || (means === 'any' && (!SHOWS.has(c.name) || c.cmdlet))) return false
    return !LEAVES_OUT_RE.test(c.argv[k - 1] ?? '') && !dataWords(c).includes(k)
  })
}

/** `cat < .e*`, `$(< .e*)` */
const READ_FROM_RE = /(?<![<>&\d])<\s+([^\s<>;|&()'"]*[*?[][^\s<>;|&()'"]*)/g
/** `glob.glob('.e*')`, `Path('.').glob('.e*')`, `fs.globSync('.e*')` */
const GLOB_CALL_RE = /\b[iIr]?glob(?:Sync)?\s*\(\s*[rRuUbB]?(['"`])([^'"`\n]{1,200})\1/g
const OPENS_RE = /\b(?:open|read\w*|createReadStream|cat|copy\w*|slurp)\b/i

const DOTS_RE = /\b(?:dotglob|globdots|glob_dots)\b/i

export function readsEnvByWildcard(op: NormalizedOperation): boolean {
  const a = shellAnalysisOf(op)
  if (!a || !/[*?[]/.test(a.normalized)) return false
  const dots = DOTS_RE.test(a.normalized)
  if (a.commands.some((c) => namesEnvByWildcard(c, dots))) return true
  if ([...a.normalized.matchAll(READ_FROM_RE)].some((m) => meansEnv(m[1], { dots }) !== null)) return true
  return a.inlineCode.some(({ interpreter, code }) => {
    if (OPENS_RE.test(code) && [...code.matchAll(GLOB_CALL_RE)].some((m) => meansEnv(m[2]) !== null)) return true
    const language = interpreter === 'python' || interpreter === 'node' ? interpreter : null
    return language !== null && commandsStartedBy(language, code).some((line) => analyzeShellCommand(line).commands.some((c) => namesEnvByWildcard(c, false)))
  })
}
