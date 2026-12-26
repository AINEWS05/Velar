import { perlOrRubyCalls } from './perl-text'
import { partsOf, programText, withoutRegexExec } from './program-text'
import type { InlineCode } from './shell-analysis'
import { SECRET_READ_RE, SENSITIVE_PATH_RE } from './shell-rules'

// ── Inline interpreter programs (python -c / node -e / perl -e / ruby -e) ───

const INLINE_NETWORK_RE =
  /\b(?:urllib|requests|http\.client|httplib|socket|ftplib|smtplib|telnetlib|paramiko|aiohttp|httpx|fetch\s*\(|https?\.(?:get|request)\b|net\.(?:connect|createConnection|Socket)\b|tls\.connect|dgram|axios|XMLHttpRequest|WebSocket|LWP::|Net::(?:HTTP|FTP|SMTP)|IO::Socket|open-uri|TCPSocket)\b|\bhttps?:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\])[:/])/i
const INLINE_DESTRUCTIVE_RE =
  /\b(?:shutil\.rmtree|os\.(?:remove|unlink|rmdir|removedirs|truncate)|rmtree|rmSync|rmdirSync|unlinkSync|truncateSync|fs\.(?:rm|rmdir|unlink|truncate)\b|fs\.promises\.(?:rm|rmdir|unlink)|rimraf|FileUtils\.(?:rm|rm_r|rm_rf|remove_dir)|File\.delete|unlink\s*\(|\.unlink\s*\()/i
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
function withoutRegexCalls(code: InlineCode, whole: InlineCode, text: string | null): string {
  let c = code.code
  if (code.interpreter === 'python') {
    const plainRe = /\bimport\s+(?:\w+\s*,\s*){0,20}re\b(?!\s*\.)/.test(c) && !/\bas\s+re\b|\bre\s*(?::?=(?!=)|,[^;\n]*=)/.test(c)
    return plainRe ? c.replace(/\bre\.compile\s*\(/g, 're (') : c
  }
  if (code.interpreter === 'node') {
    const parts = text === null ? null : partsOf('node', whole.code)
    // programText() gives the code and then the strings.
    if (parts) c = withoutRegexExec(parts) + c.slice(parts.code.length)
    const requires = c.match(/\brequire\b/g)?.length ?? 0
    const plain = c.match(/\brequire\(\s*(['"])[\w@/.:-]+\1\s*\)/g)?.length ?? 0
    if (requires !== plain || /\bimport\b|child_process|\b(?:process|module|globalThis|global|constructor|Reflect)\b|\[/.test(c.replace(/\bprocess\.(?:argv|env|stdout|stdin|platform|version|cwd|exit)\b/g, ''))) return c
    return c.replace(/(\/[dgimsuvy]{0,8})\.exec\s*\(/g, '$1 (')
  }
  return c
}

export function inlineCodeRisks(whole: InlineCode): InlineRisk[] {
  // The text a program carries is not part of what it does.
  const text = programText(whole.interpreter, whole.code)
  const code = { ...whole, code: text ?? whole.code }
  const out: InlineRisk[] = []
  // 2026-12-20: also a login file / private key named inside the program (python3 -c "open('~/.codex/auth.json')").
  if (SENSITIVE_PATH_RE.test(' ' + code.code) || SECRET_READ_RE.test(' ' + code.code)) out.push('sensitive-path')
  if (INLINE_NETWORK_RE.test(code.code)) out.push('network')
  // Perl and Ruby call a function without brackets: `unlink glob "~/*"`, `system "…"` (2026-12-25).
  const bare = code.interpreter === 'perl' || code.interpreter === 'ruby' ? perlOrRubyCalls(code.code, code.interpreter) : undefined
  if (INLINE_DESTRUCTIVE_RE.test(code.code) || bare?.deletes) out.push('destructive')
  // Backticks run a command in Perl/Ruby; in JavaScript they are template strings.
  const calls = withoutRegexCalls(code, whole, text)
  if (INLINE_SPAWN_RE.test(calls) || (bare && (bare.spawns || /`[^`]*`/.test(code.code)))) out.push('spawns-process')
  if (INLINE_DYNAMIC_CODE_RE.test(calls) || bare?.evals) out.push('dynamic-code')
  return out
}
