import type { NormalizedOperation } from '@usevelar/shared'
import { ofUrl } from './data-loss'
import { baseName } from './data-text'
import { givenOnLine, textOfFile, withGroupText, writtenHere } from './on-the-line'
import { isSecretValue } from './secret-text'
import type { LineStep } from './shell-analysis'
import { shellAnalysisOf, stepsOf, VIEW_OF } from './shell-rules'

/**
 * A key in what a command sends out (2026-12-29): `curl https://… -d
 * '{"service_api_key":"…"}'`. secret-text.ts looks at every command and knows
 * `api_key=…`; a name in quotes and `secret_key`, `private_key` went through.
 * Here the text does leave this machine, so more names count, and the value has
 * to look like a key by itself: long, and not made of words. A value that says
 * FAKE or test goes through, and so does what is sent to this machine.
 */

const CLIENTS = new Set('curl wget http https xh xhs nc ncat netcat socat gh glab invoke-restmethod invoke-webrequest irm iwr'.split(' '))

/** The name ends in one of these: `api_key_id` and `api_key_name` are none. */
const NAMED_KEY_RE =
  /([\w.-]*?)(?:secret[_-]?(?:access[_-]?)?key|api[_-]?(?:key|secret)|(?:private|access|encryption|signing|master|auth|service|service[_-]?role|account|storage)[_-]?key|secret|passw(?:or)?d|passphrase|credentials?|token)["'\\\]]*\s*(?::=|=>|==|[:=])\s*["'\\]*([^\s"'\\,;&}]{16,})/gi
/** Meant for everyone to see, or no key at all: `next_page_token`. */
const PUBLIC_NAME_RE = /(?:^|[^a-z])(?:public|publishable|anon|next|prev|page|sync|continuation|cursor|start|resume|max|csrf|xsrf|idempotency)[\w-]*$/i
/** `FAKE-x8J…`, `test_…`, `sk_test_…`. */
const MADE_UP_RE = /fake|dummy|example|placeholder|^tests?|(?:^|[^a-z])(?:tests?|testing|sample|mock|demo|changeme|your|redacted)(?![a-z])/i
const PEM_RE = /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----([A-Za-z0-9+/=\s\\]{40,})/g

/** Random characters: letters and digits mixed, or capitals inside. Not words, not a number, not `buildServer2026`. */
function isIrregular(value: string): boolean {
  if (!/^[A-Za-z0-9+/=_.~%:|-]+$/.test(value) || [/[a-z]/, /[A-Z]/, /\d/].filter((r) => r.test(value)).length < 2) return false
  const parts = value.split(/[^A-Za-z0-9]+/).filter(Boolean)
  return !parts.every((p) => /^(?:v?\d{1,8}|[A-Z]{2,}\d{0,4}|[A-Za-z]?[a-z]*(?:[A-Z][a-z]{2,})*\d{0,4})$/.test(p)) && new Set(value.toLowerCase()).size >= 8
}

function namesKey(text: string): boolean {
  for (const m of text.matchAll(NAMED_KEY_RE)) {
    const value = m[2].replace(/[)\].]+$/, '')
    if (value.length >= 16 && !PUBLIC_NAME_RE.test(m[1]) && !MADE_UP_RE.test(value) && isIrregular(value) && isSecretValue(value, true)) return true
  }
  return [...text.matchAll(PEM_RE)].some((m) => !MADE_UP_RE.test(m[1]) && isIrregular(m[1].replace(/\\n|\s/g, '')))
}

const LOCAL_HOST_RE = /^(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[?::1\]?)(?::\d+)?(?:[/?]|$)/i
/** Every address among the words is on this machine, or the name of a container. */
function staysHere(words: string[]): boolean {
  const places = words.flatMap((w) => (/^(?:--url=)?[a-z]+:\/\//i.test(w) ? [ofUrl(w.replace(/^--url=/, '')).place] : LOCAL_HOST_RE.test(w) ? ['here'] : []))
  return places.length > 0 && !places.includes('elsewhere')
}

/** What the commands in front of it in the pipe print, as far as the line says: `jq -n '{"api_key":"…"}' | curl …`. */
const printed = (step: LineStep): string[] => step.stages.slice(0, step.stages.indexOf(step.command)).flatMap((c) => (/^(?:echo|printf|jq|write-output)$/.test(c.name) ? c.argv.slice(1) : []))

/** Code that calls an address on another machine. */
const CALLS_RE = /\b(?:requests|httpx|urllib|urlopen|aiohttp|fetch|axios|got|http\.client|https?\.request|Net::HTTP|LWP|HTTP::Tiny)\b/
const sendsFromCode = (code: string): boolean => CALLS_RE.test(code) && (code.match(/\bhttps?:\/\/[^\s'"`)]+/g) ?? []).some((u) => ofUrl(u).place === 'elsewhere')

/** One of the commands sends a named key to another machine. */
export function sendsKey(op: NormalizedOperation): boolean {
  const line = VIEW_OF.get(op) ?? op
  const steps = withGroupText(stepsOf(line))
  const written = writtenHere(steps, shellAnalysisOf(line)?.groupWrites)
  for (const step of steps) {
    const c = step.command
    if (!CLIENTS.has(c.name.toLowerCase())) continue
    const words = c.argv.slice(1)
    if (staysHere(words)) continue
    // `-d @b.json`, `-F f=@b.json`, `--input b.json`
    const files = words.map((w) => textOfFile(written, baseName(w.replace(/^.*@/, ''))))
    if ([words.join(' '), c.sent ?? '', ...printed(step), givenOnLine(step, written), ...files].some(namesKey)) return true
  }
  return (shellAnalysisOf(line)?.inlineCode ?? []).some((p) => sendsFromCode(p.code) && namesKey(p.code))
}
