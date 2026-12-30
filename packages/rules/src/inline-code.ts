import { pointsOutsideProject } from './dynamic-target'
import { fixedStarts, harmlessCalls, perlText } from './parts'
import { opensOnlyNamed, OTHER_BUILT_IN_RE, partsOf, programText, withoutRegexExec } from './program-text'
import { orUnread } from './unread'
import type { InlineCode } from './shell-analysis'
import { SECRET_READ_RE, SENSITIVE_PATH_RE } from './shell-rules'

// ── Inline interpreter programs (python -c / node -e / perl -e / ruby -e) ───

const INLINE_NETWORK_RE =
  /\b(?:urllib|requests|http\.client|httplib|socket|ftplib|smtplib|telnetlib|paramiko|aiohttp|httpx|fetch\s*\(|https?\.(?:get|request)\b|net\.(?:connect|createConnection|Socket)\b|tls\.connect|dgram|axios|XMLHttpRequest|WebSocket|LWP::|Net::(?:HTTP|FTP|SMTP)|IO::Socket|open-uri|TCPSocket)\b|\bhttps?:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\])(?::[^\s'\"`/@]*)?(?:[/?#'\"`\s)]|$))/i
const INLINE_DESTRUCTIVE_RE =
  /\b(?:shutil\.rmtree|os\.(?:remove|unlink|rmdir|removedirs|truncate)|rmtree|rmSync|rmdirSync|unlinkSync|truncateSync|fs\.(?:rm|rmdir|unlink|truncate)\b|promises\.(?:rm|rmdir|unlink)\b|rimraf|FileUtils\.(?:rm|rm_r|rm_rf|remove_dir)|File\.delete|unlink\s*\(|\.unlink\s*\()/i
const INLINE_SPAWN_RE =
  /\b(?:subprocess|os\.(?:system|popen|exec[lv]p?e?|spawn[lv]p?e?)|pty\.spawn|child_process|execSync|spawnSync|execFileSync|Open3|IO\.popen|Kernel\.(?:system|exec)|system\s*\(|exec\s*\(|qx[{(/]|%x[{(])/
const INLINE_DYNAMIC_CODE_RE =
  /\b(?:eval|exec|compile|__import__|Function|vm\.runIn\w*)\s*\(|\b(?:b64decode|b32decode|a85decode|unhexlify|fromCharCode|atob)\s*\(|Buffer\.from\s*\([^)]*['"](?:base64|hex)['"]|codecs\.decode|\.decode\s*\(\s*['"](?:base64|hex|rot13)/i

export type InlineRisk = 'sensitive-path' | 'network' | 'destructive' | 'spawns-process' | 'dynamic-code'

/**
 * The program without the regular-expression calls that share a name with
 * running code: Python `re.compile(…)` and JavaScript `/…/.exec(…)` (2026-12-25).
 * Python: only when `re` is imported as itself and never reassigned.
 * JavaScript: only when every require() names its module plainly and nothing
 * else could load one, so the object before `.exec` cannot be child_process.
 * If programText() could read the program (`text`), a call is also left out
 * where the object is seen to be a regular expression.
 */
function withoutRegexCalls(code: InlineCode, whole: InlineCode, text: string | null, templates: boolean): string {
  let c = code.code
  if (code.interpreter === 'python') {
    const plainRe = /\bimport\s+(?:\w+\s*,\s*){0,20}re\b(?!\s*\.)/.test(c) && !/\bas\s+re\b|\bre\s*(?::?=(?!=)|,[^;\n]*=)/.test(c)
    return plainRe ? c.replace(/\bre\.compile\s*\(/g, 're (') : c
  }
  if (code.interpreter === 'node') {
    const parts = text === null ? null : partsOf('node', whole.code, templates)
    // programText() gives the code and then the strings.
    if (parts) c = withoutRegexExec(parts) + c.slice(parts.code.length)
    const requires = c.match(/\brequire\b/g)?.length ?? 0
    const plain = c.match(/\brequire\(\s*(['"])[\w@/.:-]+\1\s*\)/g)?.length ?? 0
    if (requires !== plain || /\bimport\b|child_process|\b(?:process|module|globalThis|global|constructor|Reflect)\b|\[/.test(c.replace(/\bprocess\.(?:argv|env|stdout|stdin|platform|version|cwd|exit)\b/g, ''))) return c
    return c.replace(/(\/[dgimsuvy]{0,8})\.exec\s*\(/g, '$1 (')
  }
  return c
}

/** Every deletion in it is of a file whose name stands in the program, in the project or in a temporary folder (2026-12-29). */
function deletesOnlyOwnFiles(language: 'python' | 'node', whole: InlineCode, onlyWords: boolean, cwd: string): boolean {
  // Started by ssh or in a container, it works on other files.
  if (!whole.by || !/^(?:python[\d.]*|py|node|nodejs)$/.test(whole.by.name) || whole.by.maybeIn) return false
  const { dir } = whole.by
  if (dir === null) return false
  const found = orUnread('harmless-calls', () => harmlessCalls().withoutSingleFiles(language, whole.code), null)
  if (found === null || found.files.length === 0) return false
  // The strings may be run by another program (`subprocess.run(['python3', '-c', 'os.remove(…)'])`).
  if (INLINE_DESTRUCTIVE_RE.test(found.code) || (!onlyWords && found.strings.some((s) => INLINE_DESTRUCTIVE_RE.test(s)))) return false
  return found.files.every((f) => !/(?:^|[\\/])\.git(?:[\\/]|$)/.test(f) && !pointsOutsideProject(f, dir, cwd))
}

/** It connects to nothing but this computer. */
function staysHere(language: 'python' | 'node', program: string): boolean {
  const rest = orUnread('harmless-calls', () => harmlessCalls().withoutLoopback(language, program), null)
  return rest !== null && !INLINE_NETWORK_RE.test(rest)
}

/** `cwd`: where the line runs. With it, deleting single files of the project is no risk, as with `rm`. */
export function inlineCodeRisks(whole: InlineCode, cwd?: string): InlineRisk[] {
  // The text a program carries is not part of what it does.
  // With `${ … }` in it, a program is only read when it is also known which files it opens.
  const templates = whole.interpreter === 'node' && opensOnlyNamed(whole.code)
  const text = programText(whole.interpreter, whole.code, templates)
  const code = { ...whole, code: text ?? whole.code }
  const out: InlineRisk[] = []
  const language = whole.interpreter === 'python' || whole.interpreter === 'node' ? whole.interpreter : null
  // It loads nothing that connects or starts something, so `'requests'` and `'os.remove'` in its strings are words.
  const own = text !== null && language !== null ? (partsOf(language, whole.code, templates)?.code ?? null) : null
  const onlyWords = own !== null && !(language === 'python' ? /\bsubprocess\b/ : OTHER_BUILT_IN_RE).test(own)
  const does = onlyWords ? own : code.code
  // 2026-12-20: also a login file / private key named inside the program (python3 -c "open('~/.codex/auth.json')").
  if (SENSITIVE_PATH_RE.test(' ' + code.code) || SECRET_READ_RE.test(' ' + code.code)) out.push('sensitive-path')
  if (INLINE_NETWORK_RE.test(does) && !(language !== null && staysHere(language, whole.code))) out.push('network')
  // Perl and Ruby call a function without brackets: `unlink glob "~/*"`, `system "…"` (2026-12-25).
  const bare = code.interpreter === 'perl' || code.interpreter === 'ruby' ? orUnread('perl-text', () => perlText().perlOrRubyCalls(code.code, code.interpreter as 'perl' | 'ruby'), { deletes: true, spawns: true, evals: true }) : undefined
  if ((INLINE_DESTRUCTIVE_RE.test(does) && (language === null || INLINE_DESTRUCTIVE_RE.test(orUnread('harmless-calls', () => harmlessCalls().withoutOwnFolders(language, does), does)) && !(cwd !== undefined && deletesOnlyOwnFiles(language, whole, onlyWords, cwd)))) || bare?.deletes) out.push('destructive')
  // Backticks run a command in Perl/Ruby; in JavaScript they are template strings.
  const calls = withoutRegexCalls(code, whole, text, templates)
  if ((INLINE_SPAWN_RE.test(calls) && !(language !== null && orUnread('harmless-calls', () => harmlessCalls().startsOnlyLooking(language, whole.code), false))) || (bare && (bare.spawns || /`[^`]*`/.test(code.code)))) out.push('spawns-process')
  if (INLINE_DYNAMIC_CODE_RE.test(calls) || bare?.evals) out.push('dynamic-code')
  return out
}

/** The programs whose starts are being judged as commands of their own (index.ts). */
let judgedApart: ReadonlySet<string> = new Set()
const keyOf = (p: InlineCode) => `${p.interpreter}\n${p.code}`

/** `judge` runs with these programs counted without what they start. */
export function withStartsApart<T>(programs: InlineCode[], judge: () => T): T {
  const before = judgedApart
  judgedApart = new Set([...before, ...programs.map(keyOf)])
  try {
    return judge()
  } finally {
    judgedApart = before
  }
}

/** What is left of the risks when the commands that the program starts are judged by themselves. */
export function risksBesideStarts(p: InlineCode, cwd?: string): InlineRisk[] {
  const risks = inlineCodeRisks(p, cwd).filter((r) => r !== 'spawns-process')
  // `exec('ls')` of Node.js has the name of the Python function that runs code.
  return p.interpreter === 'node' && risks.includes('dynamic-code') && !INLINE_DYNAMIC_CODE_RE.test(orUnread('fixed-starts', () => fixedStarts().withoutStarts(p.code), p.code)) ? risks.filter((r) => r !== 'dynamic-code') : risks
}

/** For the rule about small programs. */
export const isRiskyProgram = (p: InlineCode, cwd?: string): boolean => (judgedApart.has(keyOf(p)) ? risksBesideStarts(p, cwd) : inlineCodeRisks(p, cwd)).length > 0
