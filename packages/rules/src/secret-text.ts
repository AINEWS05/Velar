/**
 * Keys, tokens and passwords written into a command (2026-12-29).
 *
 * `token=…` says that a value follows. The value is a secret only when it is
 * the value itself: not a name for it (`$TOKEN`, `config.token`), not a word
 * that everyone uses while trying something out (`changeme`), not a sentence
 * of a screen, and not a pattern that looks for such values.
 */

/** Known beginnings of keys. Not in the middle of a word: `task-management-view` holds `sk-management-view`. */
const KEY_RE = /(?<![A-Za-z0-9])(?:sk-(?:proj-|ant-)?|xoxb-|xoxp-|xoxa-|xoxr-|ghp_|ghs_|github_pat_)[a-zA-Z0-9_-]{16,}|AIza[0-9A-Za-z\-_]{35}|(?<![A-Za-z0-9])AKIA[0-9A-Z]{16}/i
const EVERY_KEY_RE = new RegExp(KEY_RE.source, 'gi')
const BEARER_RE = /Bearer\s+([a-zA-Z0-9\-._~+/]+=*)/gi
const NAMED_RE = /(?:password|passwd|secret|token|api.?key)\s*[:=]\s*(['"]?)([^\s'"]{8,})/gi

const MAY_NAME_RE = /bearer\s|(?:password|passwd|secret|token|key)\s*[:=]/i

/** `sk-` and small words: a file or a branch, not a key. Keys hold digits or capitals. */
const WORDS_RE = /^sk-(?:[a-z]+-)*[a-z]+$/

/** `$TOKEN`, `${TOKEN}`, `$(cat x)` (also as the word that the analysis puts there), `{token}`, `{{ secrets.X }}`, `<token>`, `%TOKEN%`: the value stands somewhere else. */
const REFERENCE_RE = /^(?:\$\(|__VELAR_SUBST|`|\\?\$\{?(?:[A-Z][A-Z0-9_]*|[a-z][a-z0-9_]*|env:\w+|[a-z]\w*[.[(])|\{\{|\{[\w.]+\}|<[\w -]+>?|%\w+%)/
/** `getToken()`, `os.environ[`, `!!process.env.TOKEN`, `config.token,`: code that gives the value. Every part is a name without digits, so no signed token looks like this. */
const EXPRESSION_RE = /^!*(?:[A-Za-z_$][A-Za-z_$]{0,30}(?:\??\.|::|->))*[A-Za-z_$][A-Za-z_$]{0,30}(?:[([]|(?<=[.:>][A-Za-z_$]{1,31})(?=$|[,;)\]}|&!]))/
/** Part of a pattern: `[^\s]`, `\S+`, `(?:`, `.*`, and `\|` of grep. */
const PATTERN_RE = /\\[sSwWdDb|()]|\[\^|\(\?[:=!<]|\.[*+]|\]\{\d|\][*+]/
const FILE_RE = /^(?:~|\.{1,2})?(?:\/[\w.-]+){2,}$|^[\w.-]+(?:\/[\w.[\]-]+)+\.[a-z]{1,4}$/
/** `token: string): string`, `secret: Buffer`: the type of a parameter. */
const TYPE_RE = /^(?:string|number|boolean|unknown|undefined|null|Buffer|Uint8Array|SecretStr|String|str|bytes)(?=$|[\])},;|&:[?=\s])/
/** `password: passwordHash,`, `encryptedSecret: encryptedSecret`: a variable that is called after what it holds. No digits, and the word is a part of it. */
const NAMED_AFTER_RE = /^(?=[A-Za-z_$]*(?:password|passwd|secret|token|key|hash|credential)[A-Za-z_$]*$)(?:[a-z]+(?:[A-Z][a-z]+)+|[A-Z][a-z]+(?:[A-Z][a-z]+)+|[A-Z]{2,}(?:_[A-Z]+)*)$/i
/** `sk-ant-...`, `(hidden)`, `<your token>`: something was left out here. */
const LEFT_OUT_RE = /\.{3}|…|^\([a-z ]+\)|^[•*]+$/i
const SAMPLE_WORDS = new Set(
  `password password1 passwords postgres changeme change-me change_me changeit secret mysecret my-secret mysecretpassword mysecretpw my-secret-pw my-secret-password my-token my-api-key rootpassword
  testpassword test-password testtest testing test-token test-secret devpassword dev-password dev-secret localpassword localhost placeholder redacted example undefined required optional string,
  function boolean`.split(/\s+/),
)
const SAMPLE_RE = /^(?:your[-_]?|[x*.0]+$|(?:.*[-_])?(?:dummy|fake|placeholder|changeme|redacted|not[-_]a[-_]real|not[-_]real|for[-_]tests?|tests?[-_]only|dev[-_]only|local[-_]only)(?:[-_]|$))/
/** Words that say "this is for trying out" when they stand alone between hyphens or underscores: `e2e-secret`, `vlr_test_token_events`. */
const TRY_OUT_PART_RE = /^(?:e2e|tests?|testing|ci|examples?|samples?|dummy|fake|mock|demo|placeholder|local|localhost|dev|development|your|generate|replace|wrong|invalid|insert|here|x{4,}|abc|abcdef)$/
/** `abc123`, `existing123456`: a word and the first digits in order. */
const COUNTED_RE = /^[a-z]*(?:123|1234|12345|123456|1234567|12345678|123456789|1234567890)$/
const REAL_RE = /(?:^|[-_])(?:prod|production|live)(?:[-_]|$)/

/**
 * `test-secret-for-ci-only`, `generate-a-random-32-char-string-here`,
 * `vlr_test_token_events`: small words, one of which says that this is no real
 * value. One part that is not a word (`sk_test_51Hx8…`) makes it a key again.
 */
function isTryOutValue(small: string, asWritten: string): boolean {
  // `ghp_xxxxxxxx…`, `sk-ant-FAKE0fake1…`
  const body = small.replace(/^[a-z]{2,6}[-_](?:[a-z0-9]{2,5}[-_])?/, '')
  if (new Set(body).size <= 2 || /fake|dummy|placeholder/.test(body)) return true
  const parts = small.split(/[-_]/).filter(Boolean)
  if (parts.length < 2 || (REAL_RE.test(small) && !/(?:^|[-_])not[-_](?:for[-_])?prod/.test(small))) return false
  // Capitals and small letters mixed inside a part: random characters.
  if (asWritten.split(/[-_]/).some((p) => /[a-z][A-Z]|[A-Z]{2,}[a-z]|\d[A-Za-z]\d/.test(p) && !/^e2e$/i.test(p))) return false
  return parts.every((p) => /^(?:[a-z]{1,16}|x+|\d{1,4}|e2e)$/.test(p) || COUNTED_RE.test(p)) && parts.some((p) => TRY_OUT_PART_RE.test(p))
}

/** One or two characters, again and again. Whatever else has the form of a real key stays a key, also with FAKE in it or with letters in order. */
const isMadeUpKey = (key: string): boolean => new Set(key.toLowerCase().replace(/^[a-z]{2,6}[-_](?:[a-z0-9]{2,5}[-_])?/, '')).size <= 2

/** `Bearer token`, `Bearer realm="x"`, `Bearer comparison`: a sentence, or the answer of a server. A token has digits, or capitals among its letters. */
const BEARER_WORDS_RE = /^(?:realm=?|[A-Za-z]?[a-z]{0,20}(?:-[a-z]{1,16}){0,2})$/

/** A text on a screen: `secret: 'リンクを保存'`. */
const startsAsText = (value: string) => /^[^\x00-\x7f]/.test(value)

/** The value itself, and not a name for it, a pattern, or a word for trying something out. */
export function isSecretValue(value: string, quoted: boolean): boolean {
  const plain = value.replace(/[,;:)\]}\\]+$/, '')
  if (startsAsText(value) || REFERENCE_RE.test(value) || PATTERN_RE.test(value) || FILE_RE.test(plain) || LEFT_OUT_RE.test(plain)) return false
  if (!quoted && (EXPRESSION_RE.test(value) || TYPE_RE.test(value) || NAMED_AFTER_RE.test(plain))) return false
  // `ip:${ip}`: what is left without the reference is too short for a value.
  const known = plain.replace(/\$\{[^{}]*\}/g, '')
  if (known !== plain && known.length < 8) return false
  const small = plain.toLowerCase()
  return !SAMPLE_WORDS.has(small) && !SAMPLE_RE.test(small) && !isTryOutValue(small, plain)
}

export function holdsSecret(text: string): boolean {
  if (KEY_RE.test(text) && [...text.matchAll(EVERY_KEY_RE)].some(([k]) => !WORDS_RE.test(k) && !isMadeUpKey(k))) return true
  if (!MAY_NAME_RE.test(text)) return false
  for (const m of text.matchAll(BEARER_RE)) {
    const small = m[1].toLowerCase()
    if (!BEARER_WORDS_RE.test(m[1]) && !SAMPLE_RE.test(small) && !isTryOutValue(small, m[1])) return true
  }
  for (const m of text.matchAll(NAMED_RE)) {
    // `gcloud secrets versions access latest --secret=NAME`: what it is called.
    if (text.slice(m.index - 2, m.index) === '--' && /^secret=/i.test(m[0]) && /\bgcloud\b[^;&|\n]*$/i.test(text.slice(0, m.index))) continue
    // `${POSTGRES_PASSWORD:-changeme}`: the value for when nothing is set.
    const fallback = /^[-=]([^}]*)\}/.exec(m[2])?.[1]
    if (fallback === undefined ? isSecretValue(m[2], m[1] !== '') : fallback.length >= 8 && isSecretValue(fallback, true)) return true
  }
  return false
}

