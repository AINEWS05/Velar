import { hideBlocks } from './secret-blocks'

/**
 * Finds keys and passwords in what a command has printed and puts a note in
 * their place (0.7.0). A pure function: it writes and sends nothing, and gives
 * back only the new text and how many of which kind there were.
 *
 * To hide an ordinary word breaks the work of the agent, so a value counts
 * only for one of these reasons:
 *   - it has the form that a service gives its keys (`ghp_…`, a PEM block),
 *   - it is the password in an address (`postgres://user:…@host`),
 *   - a name says what it is (`DB_PASSWORD=…`, `"apiKey": "…"`) and it does
 *     not look like a word, a path, a variable or an example,
 *   - the lines around it say so: a Kubernetes Secret, a Terraform output
 *     marked as sensitive, the column "password" of a table (secret-blocks.ts).
 * A long random text alone is no reason: hashes and ids look the same.
 */

export const SECRET_KINDS = [
  'private-key',
  'aws-key',
  'github-token',
  'gitlab-token',
  'google-key',
  'slack-token',
  'stripe-key',
  'ai-service-key',
  'package-registry-token',
  'other-service-token',
  'jwt',
  'login-header',
  'password-in-address',
  'named-secret',
] as const
export type SecretKind = (typeof SECRET_KINDS)[number]
export type SecretCounts = Partial<Record<SecretKind, number>>

export const hiddenNote = (kind: SecretKind): string => `[hidden by Velar: ${kind}]`

/** Longer texts are looked at in pieces of this size, cut at the end of a line. */
const PIECE = 256 * 1024
/** No value that is looked for is longer. */
const MAX_VALUE = 20_000
/** A line longer than this is a file without line breaks (a bundle, a data dump): only the forms of services are looked for in it. */
const MAX_NAMED_LINE = 4000

const B = '(?<![A-Za-z0-9_-])'
const E = '(?![A-Za-z0-9_-])'

/** The forms that services give their keys. */
const FORMS: Array<[SecretKind, RegExp]> = [
  ['aws-key', new RegExp(`${B}(?:AKIA|ASIA)[A-Z2-7]{16}${E}`, 'g')],
  ['github-token', new RegExp(`${B}(?:gh[pousr]_[A-Za-z0-9_]{30,255}|github_pat_[A-Za-z0-9_]{40,255})${E}`, 'g')],
  ['gitlab-token', new RegExp(`${B}gl(?:pat|ptt|dt|rt|cbt|agent|soat|ft|imt)-[\\w.-]{20,300}`, 'g')],
  ['google-key', new RegExp(`${B}(?:AIza[\\w-]{35}|GOCSPX-[\\w-]{24,40}|ya29\\.[\\w-]{30,1000})${E}`, 'g')],
  ['slack-token', new RegExp(`${B}(?:xox[abeoprs]-(?:\\d-)?[A-Za-z0-9-]{20,300}|xapp-\\d-[A-Za-z0-9-]{30,300})${E}|(?<=https://hooks\\.slack\\.com/(?:services|workflows|triggers)/)[A-Za-z0-9/]{30,200}`, 'g')],
  ['stripe-key', new RegExp(`${B}(?:(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{20,300}|whsec_[A-Za-z0-9+/=]{24,300})`, 'g')],
  ['ai-service-key', new RegExp(`${B}(?:sk-(?:ant-|proj-|svcacct-|admin-|or-v1-)?[\\w-]{32,400}|hf_[A-Za-z0-9]{30,60}|gsk_[A-Za-z0-9]{40,80}|xai-[A-Za-z0-9]{60,120}|r8_[A-Za-z0-9]{37,45})${E}`, 'g')],
  ['package-registry-token', new RegExp(`${B}(?:npm_[A-Za-z0-9]{36,60}|pypi-[\\w-]{50,400}|dckr_(?:pat|oat)_[\\w-]{20,80}|rubygems_[a-f0-9]{48})${E}`, 'g')],
  [
    'other-service-token',
    new RegExp(
      `${B}(?:SG\\.[\\w-]{16,40}\\.[\\w-]{32,80}|do[opr]_v1_[a-f0-9]{64}|sbp_[a-f0-9]{40}|sb_secret_[\\w-]{20,80}|shp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}|dapi[a-f0-9]{32}|lin_api_[A-Za-z0-9]{40}|ntn_[A-Za-z0-9]{40,60}|figd_[\\w-]{36,60}|dop_v1_[a-f0-9]{64}|AGE-SECRET-KEY-1[A-Z0-9]{58}|vlr_[A-Za-z0-9_-]{16,200}|\\d{8,10}:AA[\\w-]{33})${E}|(?<=https://(?:ptb\\.|canary\\.)?discord(?:app)?\\.com/api/webhooks/\\d{10,25}/)[\\w-]{50,100}`,
      'g',
    ),
  ],
  ['jwt', new RegExp(`${B}eyJ[\\w-]{10,4000}\\.eyJ[\\w-]{10,8000}\\.[\\w-]{16,2000}${E}`, 'g')],
]
/** One of these stands in every text that has one of the forms above; most texts have none, and are done with one look. */
const FORM_HINT_RE = /AKIA|ASIA|gh[pousr]_|github_pat_|gl[a-z]{2,5}-|AIza|GOCSPX-|ya29\.|xox[a-z]-|xapp-|hooks\.slack|[sr]k_|whsec_|sk-|hf_|gsk_|xai-|r8_|npm_|pypi-|dckr_|rubygems_|SG\.|_v1_|sbp_|sb_secret|shp|dapi|lin_api|ntn_|figd_|AGE-|vlr_|:AA|webhooks|eyJ/

// ── what is no secret ───────────────────────────────────────────────────────

const EXAMPLE_RE = /example|sample|placeholder|change[-_ ]?me|your[-_ ]|dummy|fake|redacted|hidden|masked|replace[-_ ]?(?:me|this|with)|insert[-_ ]|foobar|not[-_ ]?(?:a[-_ ]?)?(?:real|secret|set)|x{4,}|\*{3,}|\.{3}|…|•{2,}|abcdefg|0123456|1234567890|deadbeef/i
/** Something that is filled in later, or taken from elsewhere: `${X}`, `$X`, `{{ x }}`, `<token>`, `%s`, `process.env.X`, `f(x)`; or nothing, before a written-out line break. */
const REFERENCE_RE = /^[$<{%@&(]|[${<]\{|\$\(|\{\{|^%(?:\(\w+\))?[sdv]$|^(?:process|import|os|env|config|settings|secrets|options|self|this|ctx|req|args|props|params|vars?|data|module|local)\b[.[]|^\\[nrt]|=>|\bfunction\b/
/** `getToken(x)`, `z.string().min(8)`, `base64Encode(`: what stands before the bracket reads as names, not as a random value. */
function isCall(v: string): boolean {
  const name = /^([A-Za-z_][\w.]*)\((?:$|.*\)[;,)]*$)/.exec(v)?.[1]
  if (name === undefined) return false
  const parts = name.split(/[._]+|(?<=[a-z\d])(?=[A-Z])/).filter((p) => p !== '')
  return parts.every((p) => /^(?:[A-Za-z]?[a-z]*|[A-Z]+)\d{0,3}$/.test(p)) && name.length >= parts.length * 3
}
/** `Uint8ArrayBuffer`, `this$1`: parts that read as words, not the short ones of a random value. */
function readsAsNames(names: string, shortest: number): boolean {
  const parts = names.replace(/\$\d+/g, '').split(/[?!.$_#]+|(?<=[a-z\d])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/).filter((p) => p !== '')
  return parts.length > 0 && parts.every((p) => /^(?:[A-Z]{1,12}|[A-Za-z]?[a-z]+)\d{0,3}$/.test(p)) && parts.join('').length >= parts.length * shortest
}
const CODE_RE = /^(!{0,2})([A-Za-z_$][\w$]{0,80}(?:(?:\?\.|!?\.)(?:#?[A-Za-z_$][\w$]{0,80}|(?=[([])))*)!?([([].*)?$/
/** A piece of a program where a value would stand: `query?.token`, `!!process.env.X`, `this$1.getToken()`. */
function isCode(v: string): boolean {
  const m = CODE_RE.exec(v.replace(/[;,]+$/, ''))
  if (!m || !m[2].includes('.')) return false
  const [, not, names, rest] = m
  if (/^\(.*\)$|^[([]{1,2}\{?$/.test(rest ?? '')) return readsAsNames(names, 2)
  return (not !== '' || names.includes('?.') || names.includes('!.')) && readsAsNames(names, 3)
}
const isReference = (v: string): boolean => REFERENCE_RE.test(v) || isCall(v) || isCode(v)
const PLACE_RE = /^(?:[~.]{0,2}\/|[A-Za-z]:[\\/]|[a-z][a-z0-9+.-]*:\/\/|file:|arn:)/i
const WORDS_OF_CODE_RE = /^(?:true|false|null|none|nil|undefined|string|number|boolean|bool|int|bytes|any|unknown|object|required|optional|enabled|disabled|yes|no|on|off|empty|unset|missing|present|set|ok|default|auto|public|private|password|passwd|pass|secret|token|key|admin|root|user|username|postgres|mysql|redis|guest|test|testing|dev|local|localhost)$/i

/** How many different characters. A made-up `aaaa…` has few. */
const distinct = (v: string): number => new Set(v).size

const isExample = (v: string): boolean => EXAMPLE_RE.test(v) || distinct(v) < Math.min(8, Math.ceil(v.length / 2))

/** `000000`, `123456`: a number that nobody would call random. */
const isDull = (digits: string): boolean => /^(\d)\1*$/.test(digits) || '012345678901234567890'.includes(digits)

/** Words put together: `next-page-token`, `user.password`, `TokenBudget`, `v2-token`, `e2e-cron`. A number counts as a word when it is short or dull (`token_123456`). */
function looksLikeWords(v: string): boolean {
  if (!/^[A-Za-z0-9_.:/#-]+$/.test(v)) return false
  const parts = v.split(/[_.:/#-]+|(?<=[a-z])(?=[A-Z])/).filter((p) => p !== '')
  const isWord = (p: string): boolean => {
    const digits = /^(?:[A-Za-z]?[a-z]*|[A-Z]+)(\d*)$/.exec(p)?.[1]
    if (digits === undefined) return /^[a-z]\d{1,2}[a-z]$/.test(p)
    return digits.length <= (digits === p ? 4 : 3) || isDull(digits)
  }
  return parts.every((p) => p.length <= 14 && isWord(p)) && parts.some((p) => /[A-Za-z]{2}/.test(p))
}
/** The same for a list or a piece of code: `include,omit,same-origin`. */
const areWords = (v: string): boolean => {
  const parts = v.split(/[;,|&<>()[\]{}]+/).filter((p) => p !== '')
  return parts.length === 1 && parts[0] === v ? looksLikeWords(v) : parts.every((p) => p.length <= 3 || looksLikeWords(p) || /^[\d.]+$/.test(p))
}

/** A value that a name calls a secret. `sure`: the name stands in the form of a settings file (`DB_PASSWORD=`), so a short or plain value counts too. */
function isSecretValue(v: string, sure: boolean, isPassword: boolean): boolean {
  if (v.length < (sure ? 6 : 8) || v.length > 4096 || /[^\x21-\x7e]/.test(v)) return false
  if (WORDS_OF_CODE_RE.test(v) || EXAMPLE_RE.test(v) || isReference(v) || PLACE_RE.test(v)) return false
  if (distinct(v) < 4) return false
  // A number is a limit or a count, unless the name says password.
  if (/^[\d.,_:-]+$/.test(v)) return sure && isPassword && /^\d{6,}$/.test(v)
  if (sure) return isPassword ? !/^(?:test|dev|demo)[-_]?(?:password|pass|pw)?\d{0,3}$/i.test(v) : !areWords(v)
  // `lastToken = "?NonExpressionEnd"`: a mark before a word.
  if (!isPassword && /^\?[A-Z]/.test(v) && looksLikeWords(v.slice(1))) return false
  const letters = /[A-Za-z]/.test(v)
  const others = /\d/.test(v) || /[!@#$%^&*+=?~]/.test(v)
  return letters && others && !areWords(v)
}

// ── a name and its value ────────────────────────────────────────────────────

const ENV_WORD = '(?:PASSWORD|PASSWD|PASSPHRASE|PASS|PWD|SECRET|TOKEN|API_?KEY|APIKEY|ACCESS_?KEY|PRIVATE_?KEY|SECRET_?KEY|ENCRYPTION_?KEY|SIGNING_?KEY|MASTER_?KEY|SERVICE_?ROLE_?KEY|AUTH_?KEY|CREDENTIALS?)'
/** `PGPASSWORD`, `DBPASSWORD`, `SSHPASS`: no `_` before the word. The short words only after a known beginning (`COMPASS`, `BYPASS`). */
const ENV_JOINED = '(?:[A-Z][A-Z0-9]{0,40}(?:PASSWORD|PASSWD|PASSPHRASE|SECRET|TOKEN|APIKEY|ACCESSKEY|SECRETKEY|PRIVATEKEY|AUTHKEY)|(?:SSH|PG|DB|MYSQL|FTP|SMTP|MAIL|ROOT|USER|ADMIN|LDAP|REDIS)(?:PASS|PWD))'
const ENV_NAME = String.raw`(?!(?:NEXT_PUBLIC|VITE|REACT_APP|EXPO_PUBLIC|PUBLIC|NUXT_PUBLIC|GATSBY)_)(?!(?:OLD)?PWD=)(?:[A-Z][A-Z0-9]*_)*(?:${ENV_WORD}|${ENV_JOINED})(?:_(?:\d{1,2}|PROD|PRODUCTION|LIVE|STAGING|DEV|OLD|NEW|BASE64|B64|PRIMARY|SECONDARY))?=`
/**
 * `DB_PASSWORD=…` alone on its line, as `printenv` and a settings file show it:
 * nothing is quoted there, so the value goes to the end, whatever is in it.
 * Before it a file name, a line number, `export`, a `-` of a list.
 */
const ENV_LINE_RE = new RegExp(String.raw`^((?:\S{0,200}[:\t])?[ \t]*(?:\d{1,6}[:\t-][ \t]*)?(?:[-+>|#] ?)?(?:(?:export|set|setx|declare -x|ENV|ARG)[ \t]+)?${ENV_NAME})([^\s"'` + '`' + String.raw`]\S{0,4095})(?=\s*$)`)
/** `"DB_PASSWORD=…"`, as `docker inspect` shows it: to the closing quote. */
const ENV_IN_QUOTES_RE = new RegExp(String.raw`((["'])${ENV_NAME})([^\s"'\\]{1,4096})(?=\\?\2)`, 'g')
/** The same with spaces in the value, as an entry of a list or after `-e`. `"test": "DB_PASSWORD=x npm test"` is a command. */
const ENV_IN_LIST_RE = new RegExp(String.raw`((?:^|\[|(?<!"-c"),|-e |--env[ =])[ \t]*"${ENV_NAME})((?:[^"\\\n]|\\.){1,4096})(?="(?:[,\]\s]|$))`, 'g')
/** The same anywhere, for example before a command. `PWD=` and `OLDPWD=` are folders. */
const ENV_RE = new RegExp(String.raw`(?<![A-Za-z0-9_$.\-{])(${ENV_NAME})("(?:[^"\\\n]|\\.){1,4096}"|\\"[^"\\\n]{1,4096}\\"|'[^'\n]{1,4096}'|[^\s"'` + '`' + String.raw`;,|&<>()\[\]{}]{1,4096})`, 'g')

const NAME = String.raw`[\w.-]{0,60}(?:password|passwd|passphrase|secret|token|api[-_]?key|access[-_]?key|private[-_]?key|secret[-_]?key|encryption[-_]?key|signing[-_]?key|service[-_]?role[-_]?key|_auth)`
/** `"apiKey": "…"`, `password = '…'`, in JSON (also escaped), YAML, TOML and code. */
const QUOTED_RE = new RegExp(String.raw`((?<![\w-])\\?["']?(${NAME})\\?["']?\s{0,8}(?::=|=>|[:=])\s{0,8})(\\?["'])([^\s"'\\]{8,4096})\3`, 'gi')
/** `password: …` and `password = …` without quotes, to the end of the line. */
const PLAIN_RE = new RegExp(String.raw`(^[ \t]*(?:\d{1,6}[:\t-][ \t]*)?(?:[-+>#*] ?)?(?:your |the |new |generated |temporary |initial )?(${NAME.replace('[\\w.-]', '[\\w. -]').replaceAll('[-_]?', '[-_ ]?')})(?: is)?[ \t]{0,20}[:=：＝][ \t]{0,20})([^\s"'` + '`' + String.raw`,;(){}\[][^\s"'` + '`' + String.raw`]{6,4094}[^\s"'` + '`' + String.raw`,;])[,;]?[ \t\r]*$`, 'gim')
/** `--password x`, `--token=x`: what `ps` and `set -x` show. */
const OPTION_RE = /((?<![\w-])--?(?:password|passwd|token|secret|api-?key|access-?key|auth-?token|client-?secret|secret-?key)[ =])(?!-)("[^"\n]{8,4096}"|'[^'\n]{8,4096}'|[^\s"'`]{8,4096})/gi
/** `machine host login name password …`, and `//registry/:_authToken=…` */
const NETRC_RE = /(\bmachine\s+\S{1,200}\s+login\s+\S{1,200}\s+password\s+|:_(?:authToken|password|auth)=["']?)([^\s"'`]{4,400})/g
/** `NEXT_PUBLIC_API_KEY`, `publicKey`: meant to be seen. */
const PUBLIC_NAME_RE = /public|publishable/i
const HEADER_RE = /(\bauthorization["']?\s{0,3}[:=]\s{0,3}["']?(?:bearer|basic|token)\s+)([\w.~+/=-]{16,8000})|(\bx-(?:api-key|auth-token|access-token)["']?\s{0,3}:\s{0,3}["']?)([\w.~+/=-]{16,8000})/gi
/** `scheme://user:password@host` */
const ADDRESS_RE = /(\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s/:@'"`<>]{0,200}:)([^\s/@'"`<>]{3,400})(@(\[[^\]\s]{2,60}\]|[^\s/:'"`<>,)]{1,253}))/gi
/** A database on this machine, and the names that documents use. */
const NO_REAL_HOST_RE = /^(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[?::1\]?|host\.docker\.internal|host|hostname|(?:.+\.)?(?:example(?:\.(?:com|org|net))?|test|invalid|localhost))\.?$/i

/** `Server=db;User Id=sa;Password=…;`: the value goes on to the next `;`. */
const CONNECTION_RE =
  /((?:^|[;"'=\s])\s{0,4})((?:password|pwd|accountkey|sharedaccesskey)\s{0,4}=\s{0,4})("[^"\n]{1,512}"|'[^'\n]{1,512}'|\{[^}\n]{1,512}\}|(?:[^;"'\\\n]|\\(?!["'])){1,512}(?=\s{0,8}(?:[;"']|\\["']))|[^\s;"'\\]{1,512})/gi
/** What else such a text has. */
const CONNECTION_PART_RE =
  /(?:^|[;\s"'=:(>])(?:server|data ?source|host|hostname|address|addr|port|database|initial catalog|user ?id|uid|user ?name|user|driver|provider|endpoint|accountname|defaultendpointsprotocol|endpointsuffix|sharedaccesskeyname|entitypath)\s{0,4}=/i
const PROGRAM_LINE_RE = /\b(?:var|let|const|function|return|this|self)\b|=>|==|\(\)/
/** `host=db user=shop password=… dbname=shop`. With `,` between them they are the arguments of a call. */
const DSN_RE = /((?:^|[\s"'])password=)('[^'\n]{1,512}'|[^\s"';]{1,512})/g
const DSN_PART_RE = /(?:^|[\s"'])(?:host|hostaddr|dbname|user|port|sslmode)=[^\s;,]+(?:[\s"']|$)/
const ARGUMENT_RE = /[(,]\s*(?:host|hostaddr|dbname|user|port|sslmode|password)=/
/** `https://…?password=…`, `/login?token=…`, `user=x&password=…` */
const PARAMETER_RE =
  /((?:[?&]|&amp;)((?:[\w.-]{0,40}[_.-])?(?:password|passwd|passphrase|pwd|pass|token|secret|api[-_]?key|access[-_]?key)|[a-z]{1,20}(?:Password|Token|Secret|ApiKey|AccessKey))=)([^\s&#"'`<>;\\]{1,4096})/gi
/** `pageToken=…`: where a long list goes on. */
const PAGE_NAME_RE = /(?:page|next|continuation|cursor|sync)[-_]?token/i
/** The picture of a test service in a README: its token is there for everybody. */
const BADGE_RE = /badge|\.svg\?|shields\.io/i
/** `"auth": "…"` in the settings of Docker: `user:password` in base64. */
const DOCKER_AUTH_RE = /((?<![\w-])auth(?:\\?["'])?\s{0,8}[:=]\s{0,8}(?:\\?["'])?)([A-Za-z0-9+/_-]{8,8000}={0,2})(?![\w+/=-])/g
const isDockerLogin = (v: string): boolean => /^[\x21-\x7e]+:[\x20-\x7e]+$/.test(Buffer.from(v, 'base64').toString('latin1'))
/** 「パスワード: …」, 「API キー：…」, 「秘密鍵(本番)= …」 */
const JAPANESE_RE =
  /((パスワード|パスフレーズ|暗証番号|合言葉|(?:API|ＡＰＩ|アクセス|シークレット|認証|暗号化?|署名|秘密|サービス|ライセンス)[ ・]?(?:キー|鍵)|シークレット|トークン)["'`*_」』】]{0,4}(?:[（(][^（）()\n]{1,30}[）)])?["'`*_]{0,3}\s{0,8}[:：=＝]\s{0,8}["'`*_「『【]{0,4})([\x21-\x7e]{4,4096})(?![\x21-\x7e])(?=([ \u3000]?[^\n]?))/gi
/** `id_ed25519`, `server.pem`, `OPENAI_API_KEY`: where the key is, not the key. */
const KEY_PLACE_RE = /^id_[a-z\d]+(?:\.pub)?$|\.(?:pem|key|crt|cer|p12|pfx|jks|json|ya?ml|env|txt|md|pub)$|^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/

const NAMED_HINT_RE = /pass|secret|token|key|credential|auth|pwd|パス|キー|鍵|トークン|シークレット|暗証|合言葉/i
const IS_PASSWORD_RE = /pass|pwd|パス|暗証|合言葉/i

/** The password in an address or a connection text. That it is one is certain, so a short or plain one counts too. */
const isLoginPassword = (v: string): boolean => !EXAMPLE_RE.test(v) && !isReference(v) && !WORDS_OF_CODE_RE.test(v) && distinct(v) >= 3 && !v.includes('[hidden by Velar')

/** `WRONG_PASSWORD="That is not it"`: the name of a message. */
const MESSAGE_NAME_RE = /(?:^|_)(?:WRONG|INVALID|MISSING|INCORRECT|WEAK|BAD|EXPIRED|ERROR|ERR|MSG|MESSAGE|LABEL|TITLE|TEXT|HINT|PLACEHOLDER|HELP|DESC|DESCRIPTION|ENTER|FORGOT|RESET|CHANGE|CONFIRM|SHOW|HIDE|NO)_/
const MESSAGE_RE = /\b(?:please|enter|invalid|missing|must|required?|requires|your|cannot|can't|should|incorrect|wrong|expired|failed|forgot|provide|copy|paste|here|at least|characters?|not (?:found|valid|set|match))\b/i
/** `DB_PASSWORD="correct horse battery"`: a value with spaces, in quotes. A sentence about passwords is none. */
function isPassphrase(v: string, name: string): boolean {
  if (v.length < 6 || v.length > 4096 || !v.trim().includes(' ') || /[^\x20-\x7e]/.test(v) || distinct(v) < 5) return false
  if (MESSAGE_NAME_RE.test(name) || MESSAGE_RE.test(v) || EXAMPLE_RE.test(v) || /[$<{%]\{|\$\(|^[$<{]/.test(v)) return false
  return /PASS|PWD|SECRET/.test(name) || (/\d/.test(v) && /[A-Za-z]/.test(v))
}

function unquote(v: string): { open: string; value: string; close: string } {
  const quote = /^(\\"|["']).*\1$/s.exec(v)?.[1] ?? ''
  return v.length < 2 * quote.length ? { open: '', value: v, close: '' } : { open: quote, value: v.slice(quote.length, v.length - quote.length), close: quote }
}

// ── private keys ────────────────────────────────────────────────────────────

const PEM_BEGIN_RE = /-----BEGIN (?:[A-Z0-9]+ ){0,4}PRIVATE KEY(?: BLOCK)?-----/g
const PEM_END_RE = /-----END (?:[A-Z0-9]+ ){0,4}PRIVATE KEY(?: BLOCK)?-----/
/** A line of the key itself, perhaps with a line number, a quote or a `+` of a diff around it. */
const KEY_LINE_RE = /^\s*(?:\d+[:\t-]\s*)?[-+>|"' ]*(?:[A-Za-z0-9+/=]{16,}|(?:Proc-Type|DEK-Info|Version|Comment):.*)?["',\\n\s]*$/

function hidePrivateKeys(text: string, found: (kind: SecretKind) => string): string {
  if (!text.includes('PRIVATE KEY')) return text
  let out = ''
  let from = 0
  const begins = [...text.matchAll(PEM_BEGIN_RE)]
  for (const [k, m] of begins.entries()) {
    if (m.index < from) continue
    const start = m.index + m[0].length
    // No key goes on over the beginning of the next one.
    const window = text.slice(start, Math.min(start + 20_000, begins[k + 1]?.index ?? Infinity))
    const end = PEM_END_RE.exec(window)
    let length = end ? end.index : 0
    if (!end) {
      // `head` or a cut output: the lines that still are the key.
      for (const line of window.split(/(?<=\n)/)) {
        if (!KEY_LINE_RE.test(line)) break
        length += line.length
      }
    }
    const body = window.slice(0, length)
    // A sentence about keys, or `-----BEGIN PRIVATE KEY-----\n...\n-----END …`, has no such run.
    if (!/[A-Za-z0-9+/=]{32,}/.test(body) || EXAMPLE_RE.test(body.slice(0, 200)) || body.length > 16_000) continue
    out += text.slice(from, start) + (/^\r?\n/.test(body) ? '\n' : '') + found('private-key') + (/\n\s*$/.test(body) ? '\n' : '')
    from = start + length
  }
  return out + text.slice(from)
}

// ── all together ────────────────────────────────────────────────────────────

interface Findings {
  counts: SecretCounts
  /** The values themselves: only in memory, to find the same value again further on. */
  values: Map<string, SecretKind>
}

const noteIn = (f: Findings) => (kind: SecretKind): string => {
  f.counts[kind] = (f.counts[kind] ?? 0) + 1
  return hiddenNote(kind)
}

type Take = (kind: SecretKind, value: string) => string
const takeIn = (f: Findings): Take => {
  const note = noteIn(f)
  return (kind, value) => {
    // A plain word that is somebody's password also stands in names and paths, where it is no secret.
    if (value.length >= 8 && !looksLikeWords(value)) f.values.set(value, kind)
    return note(kind)
  }
}

function hideIn(text: string, take: Take): string {
  let out = text
  if (FORM_HINT_RE.test(out)) {
    for (const [kind, re] of FORMS) out = out.replace(re, (v) => (isExample(v) || (kind === 'ai-service-key' && !(/\d/.test(v) && /[A-Z]/.test(v))) || distinct(v) < 10 || (v.startsWith('vlr_') && looksLikeWords(v)) ? v : take(kind, v)))
  }
  if (out.includes('://')) {
    out = out.replace(ADDRESS_RE, (all, before: string, password: string, after: string, host: string) =>
      NO_REAL_HOST_RE.test(host) || !isLoginPassword(password) ? all : before + take('password-in-address', password) + after,
    )
  }
  if (!NAMED_HINT_RE.test(out)) return out
  return out
    .split(/(?<=\n)/)
    .map((line) => (line.length > MAX_NAMED_LINE || !NAMED_HINT_RE.test(line) ? line : hideNamed(line, take)))
    .join('')
}

/** Whether `name=value;` with a name of a connection stands next to it, before or after. */
function isInConnection(before: string, after: string): boolean {
  const find = (parts: string[]): boolean => {
    for (const p of parts) {
      if (CONNECTION_PART_RE.test(p)) return true
      if (!p.includes('=')) return false
    }
    return false
  }
  const left = before.slice(-600).split(';')
  const right = after.slice(0, 600).split(';')
  return (left.length > 1 && left.pop()!.trim() === '' && find(left.reverse())) || (right.length > 1 && right.shift()!.trim() === '' && find(right))
}

/** `Password=…;` and `?password=…`. */
function hideInConnections(line: string, take: Take): string {
  let out = line
  if (out.includes(';') && CONNECTION_PART_RE.test(out)) {
    const isProgram = PROGRAM_LINE_RE.test(out)
    out = out.replace(CONNECTION_RE, (all, gap: string, name: string, raw: string, at: number, whole: string) => {
      const value = raw.trim().replace(/^(["'{])(.*)["'}]$/, '$2')
      if (!isLoginPassword(value) || PLACE_RE.test(value)) return all
      const before = whole.slice(0, at) + gap
      if (!isInConnection(before, whole.slice(at + all.length))) return all
      // `host = x; password = y;` in a program, outside of a text.
      const inText = (): boolean => (before.match(/(?<!\\)["'`]/g)?.length ?? 0) % 2 === 1
      if (isProgram && /^[A-Za-z_$][\w$.]*$|\(.*\)$/.test(value) && !inText()) return all
      return gap + name + raw.replace(value, () => take('named-secret', value))
    })
  }
  if (DSN_PART_RE.test(out) && !ARGUMENT_RE.test(out)) {
    out = out.replace(DSN_RE, (all, before: string, raw: string) => {
      const { open, value, close } = unquote(raw)
      return isLoginPassword(value) ? before + open + take('named-secret', value) + close : all
    })
  }
  if (!/[?&]/.test(out)) return out
  return out.replace(PARAMETER_RE, (all, before: string, name: string, raw: string, at: number, whole: string) => {
    // `a ? token=x` in a program: no address and no other parameter before it.
    const address = /[^\s"'`<>]*$/.exec(whole.slice(Math.max(0, at - 2000), at))![0]
    if (!(address.includes('/') || /[\w.-]=[^&]*$/.test(address)) || PUBLIC_NAME_RE.test(name) || PAGE_NAME_RE.test(name) || BADGE_RE.test(address)) return all
    // `[here](…?token=x)`, `[![…](…)](…)`: the address ends at the bracket.
    const v = raw.replace(/\)(?:[\][(].*)?$/, '')
    const rest = raw.slice(v.length)
    let value = v
    try {
      value = decodeURIComponent(v)
    } catch {
      // Not encoded.
    }
    if (IS_PASSWORD_RE.test(name)) return isLoginPassword(value) ? before + take('named-secret', v) + rest : all
    const host = /:\/\/(?:[^/@]*@)?(\[[^\]]*\]|[^/:?#]*)/.exec(address)?.[1]
    return (host !== undefined && NO_REAL_HOST_RE.test(host)) || !isSecretValue(value, true, false) ? all : before + take('named-secret', v) + rest
  })
}

/** Without quotes, what follows `const token =` is a piece of the program; and so is a name before a `;`, as in `privateKey: Uint8ArrayBuffer;`. */
const STATEMENT_RE = /^[ \t]*(?:\d{1,6}[:\t-][ \t]*)?(?:[-+] ?)?(?:export |declare |static |readonly |private |protected )*(?:const|let|var|type)[ \t][^=]*=[ \t]*$/
const isStatement = (before: string, v: string, next: string | undefined): boolean =>
  STATEMENT_RE.test(before) || (next === ';' && /^[A-Za-z_$][\w$.]*$/.test(v) && /:[ \t]*$|(?:^|[ \t])(?:exports|this)\./.test(before) && readsAsNames(v, 4))

function hideNamed(line: string, take: Take): string {
  const already = (v: string) => v.includes('[hidden') || v.includes('hidden by Velar')
  let out = hideInConnections(line, take).replace(HEADER_RE,(all, a: string | undefined, bearer: string, b: string | undefined, key: string) => {
    const value = bearer ?? key
    return already(value) || isExample(value) || looksLikeWords(value) ? all : (a ?? b)! + take('login-header', value)
  })
  out = out.replace(NETRC_RE, (all, before: string, v: string) => (already(v) || !isSecretValue(v, true, true) ? all : before + take('named-secret', v)))
  out = out.replace(DOCKER_AUTH_RE, (all, before: string, v: string) => (isDockerLogin(v) ? before + take('named-secret', v) : all))
  const named = (all: string, name: string, v: string): string => (already(v) || !isSecretValue(v, true, IS_PASSWORD_RE.test(name)) ? all : name + take('named-secret', v))
  out = out.replace(ENV_LINE_RE, named).replace(ENV_IN_QUOTES_RE, (all, name: string, _quote: string, v: string) => named(all, name, v))
  out = out.replace(ENV_IN_LIST_RE, (all, name: string, v: string) => (already(v) || !isPassphrase(v, name) ? all : name + take('named-secret', v)))
  out = out.replace(ENV_RE, (all, name: string, raw: string) => {
    const { open, value, close } = unquote(raw)
    if (already(value)) return all
    return isSecretValue(value, true, IS_PASSWORD_RE.test(name)) || (open !== '' && isPassphrase(value, name)) ? name + open + take('named-secret', value) + close : all
  })
  out = out.replace(QUOTED_RE, (all, before: string, name: string, quote: string, v: string) => (already(v) || PUBLIC_NAME_RE.test(name) || !isSecretValue(v, false, IS_PASSWORD_RE.test(name)) ? all : before + quote + take('named-secret', v) + quote))
  out = out.replace(OPTION_RE, (all, before: string, raw: string) => {
    const { open, value, close } = unquote(raw)
    return already(value) || !isSecretValue(value, false, true) ? all : before + open + take('named-secret', value) + close
  })
  out = out.replace(JAPANESE_RE, (all, before: string, name: string, raw: string, next: string) => {
    // What was opened before the value closes behind it.
    const quote = /(["'`])$/.exec(before)?.[1]
    const v = quote ? raw.split(quote)[0] : raw.replace(/[*_]$/.test(before) ? /[*_]{1,3}[,.;)]?$/ : /["',;]+$/, '')
    // `パスワード: Abc…を使う`: the sentence goes on, so a plain word is no value.
    const goesOn = v === raw && /[\p{L}\p{N}]/u.test(next) && !/^[ \u3000][A-Za-z\d]/.test(next)
    const isPin = name === '暗証番号' && /^\d{4,8}$/.test(v) && !isDull(v)
    return already(v) || KEY_PLACE_RE.test(v) || !(isPin || isSecretValue(v, !goesOn, IS_PASSWORD_RE.test(name))) ? all : before + take('named-secret', v) + raw.slice(v.length)
  })
  return out.replace(PLAIN_RE, (all, before: string, name: string, v: string) => (already(v) || PUBLIC_NAME_RE.test(name) || isStatement(before, v, all[before.length + v.length]) || !isSecretValue(v, false, IS_PASSWORD_RE.test(name)) ? all : before + take('named-secret', v) + all.slice(before.length + v.length)))
}

function pieces(text: string): string[] {
  if (text.length <= PIECE) return [text]
  const out: string[] = []
  for (let at = 0; at < text.length; ) {
    let end = Math.min(at + PIECE, text.length)
    if (end < text.length) {
      const line = text.lastIndexOf('\n', end)
      if (line > at) end = line + 1
      else {
        // One long line: between two values, not within one.
        const gap = /[\s"'`,;<>(){}][^\s"'`,;<>(){}]*$/.exec(text.slice(end - MAX_VALUE, end))
        if (gap) end += gap.index + 1 - MAX_VALUE
      }
    }
    out.push(text.slice(at, end))
    at = end
  }
  return out
}

/** Colours and the like. They can stand right before a value and within it (`grep --color`). What a link points to stays, to be looked at. */
const TERMINAL_CODES_RE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b[@-Z\\^_]|[\x07\x1b]/g
const withoutCodes = (text: string): string => (text.includes('\x1b') ? text.replace(TERMINAL_CODES_RE, (c) => (c.startsWith('\x1b[') ? '' : ' ')) : text)

/**
 * Several texts of one result (what a command wrote to stdout and to stderr): a
 * value found in one is hidden in all of them. A text without one comes back as
 * it was; one with a value also loses its colours.
 */
export function hideSecretsIn(texts: string[]): { texts: string[]; counts: SecretCounts } {
  const f: Findings = { counts: {}, values: new Map() }
  const plain = texts.map(withoutCodes)
  const take = takeIn(f)
  const blocks = (t: string): string => hideBlocks(t, (v) => take('named-secret', v), (v, isPassword) => isSecretValue(v, true, isPassword))
  let out = plain.map((t) => pieces(hidePrivateKeys(blocks(t), noteIn(f))).map((p) => hideIn(p, take)).join(''))
  // The same value once more, where nothing names it.
  for (const [value, kind] of [...f.values].sort((a, b) => b[0].length - a[0].length).slice(0, 200)) {
    out = out.map((t) => {
      const parts = t.split(value)
      if (parts.length === 1) return t
      f.counts[kind] = (f.counts[kind] ?? 0) + parts.length - 1
      return parts.join(hiddenNote(kind))
    })
  }
  return { texts: out.map((t, k) => (t === plain[k] ? texts[k] : t)), counts: f.counts }
}

/** One text. */
export function hideSecrets(text: string): { text: string; counts: SecretCounts } {
  const { texts, counts } = hideSecretsIn([text])
  return { text: texts[0], counts }
}

export const totalHidden = (counts: SecretCounts): number => Object.values(counts).reduce((n, c) => n + (c ?? 0), 0)
