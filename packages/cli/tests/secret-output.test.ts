import { describe, it, expect } from 'vitest'
import { hideSecrets, hideSecretsIn, hiddenNote, totalHidden, type SecretKind } from '../src/secret-output'

/**
 * Every value here is made up when the test runs. None is written out, so that
 * no scanner takes this file for a leak.
 */
const ALNUM = 'q7Xc2VbN9mKs4LpW8rTz3HdF6gYj5QaE1uRiOoPvBnMwSkZxCy'
const made = (n: number, from = ALNUM) => Array.from({ length: n }, (_, i) => from[(i * 7 + 3) % from.length]).join('')
const hex = (n: number) => made(n, '4f9a1c7e2b8d6035')
const upper = (n: number) => made(n, 'Q7XC2VBN6MKS4LPW3RTZ5HDFGYJ')

const KEYS: Array<[SecretKind, string]> = [
  ['aws-key', 'AKIA' + upper(16)],
  ['aws-key', 'ASIA' + upper(16)],
  ['github-token', 'ghp_' + made(36)],
  ['github-token', 'ghs_' + made(36)],
  ['github-token', 'github_pat_' + made(22) + '_' + made(59)],
  ['gitlab-token', 'glpat-' + made(20)],
  ['google-key', 'AIza' + made(35)],
  ['slack-token', 'xoxb-' + made(12, '482915') + '-' + made(12, '739164') + '-' + made(24)],
  ['stripe-key', 'sk_live_' + made(24)],
  ['stripe-key', 'rk_test_' + made(24)],
  ['stripe-key', 'whsec_' + made(32)],
  ['ai-service-key', 'sk-ant-api03-' + made(80)],
  ['ai-service-key', 'sk-proj-' + made(48)],
  ['ai-service-key', 'hf_' + made(34)],
  ['package-registry-token', 'npm_' + made(36)],
  ['package-registry-token', 'pypi-' + made(80)],
  ['other-service-token', 'SG.' + made(22) + '.' + made(43)],
  ['other-service-token', 'dop_v1_' + hex(64)],
  ['other-service-token', 'vlr_' + made(32)],
  ['jwt', 'eyJ' + made(20) + '.eyJ' + made(60) + '.' + made(43)],
]

describe('keys that services give out', () => {
  it.each(KEYS)('%s', (kind, key) => {
    for (const text of [key, `the key is ${key}.`, `x\n  "value": "${key}",\ny`, `curl -H "X: ${key}" https://api.example.com`]) {
      const { text: out, counts } = hideSecrets(text)
      expect(out).not.toContain(key.slice(8))
      expect(out).toContain(hiddenNote(kind))
      expect(counts).toEqual({ [kind]: 1 })
    }
  })

  it('leaves examples and made-up ones alone', () => {
    for (const t of ['AKIAIOSFODNN7EXAMPLE', 'ghp_' + 'x'.repeat(36), 'ghp_' + 'a'.repeat(36), 'sk-ant-...', 'sk_test_your_key_here_please_1', 'npm_' + '0'.repeat(36), 'sk-loading-circle-fade-dots-and-more-dots-again', 'xoxb-your-token']) {
      expect(hideSecrets(t)).toEqual({ text: t, counts: {} })
    }
  })
})

describe('private keys', () => {
  const body = Array.from({ length: 6 }, (_, i) => made(64, ALNUM.slice(i) + '+/')).join('\n')
  const begin = (k = '') => `-----BEGIN ${k}PRIVATE KEY-----`
  const end = (k = '') => `-----END ${k}PRIVATE KEY-----`

  it.each(['', 'RSA ', 'EC ', 'OPENSSH ', 'ENCRYPTED '])('%sPRIVATE KEY', (k) => {
    const { text, counts } = hideSecrets(`before\n${begin(k)}\n${body}\n${end(k)}\nafter`)
    expect(text).toBe(`before\n${begin(k)}\n${hiddenNote('private-key')}\n${end(k)}\nafter`)
    expect(counts).toEqual({ 'private-key': 1 })
  })
  it('without its end, and with line numbers', () => {
    const numbered = [begin(), ...body.split('\n')].map((l, i) => `${i + 1}\t${l}`).join('\n')
    const { text } = hideSecrets(`${numbered}\nplain words follow\n`)
    for (const line of body.split('\n')) expect(text).not.toContain(line)
    expect(text).toContain('plain words follow')
  })
  it('inside JSON', () => {
    const { text } = hideSecrets(JSON.stringify({ type: 'service_account', private_key: `${begin()}\n${body}\n${end()}\n`, client_email: 'a@b.test' }))
    expect(text).not.toContain(body.slice(0, 40))
    expect(text).toContain('client_email')
  })
  it('words about a key are no key', () => {
    for (const t of [`Put the ${begin()} block into the file.`, `${begin()}\n...\n${end()}`, `grep -c "${begin()}" *`, `-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----`]) expect(hideSecrets(t)).toEqual({ text: t, counts: {} })
  })
})

describe('a name that says what it is', () => {
  const pw = 'Tr7!kQ' + made(6)
  it.each([
    ['env', `PATH=/usr/bin\nDB_PASSWORD=${pw}\nHOME=/home/u`, 'PATH=/usr/bin', 'HOME=/home/u'],
    ['env with a plain word', 'DB_PASSWORD=sunflower\nX=1', 'DB_PASSWORD=', 'X=1'],
    ['export', `export SESSION_SECRET="${made(32)}"`, 'export SESSION_SECRET="', '"'],
    ['grep -n', `12:STRIPE_API_KEY=${made(32)}`, '12:STRIPE_API_KEY=', ''],
    ['a line of docker inspect', `            "POSTGRES_PASSWORD=${pw}",`, '"POSTGRES_PASSWORD=', '",'],
    ['JSON', `{"user":"shop","password":"${pw}","port":5432}`, '"user":"shop"', '"port":5432'],
    ['YAML', `user: shop\npassword: ${pw}\nport: 5432`, 'user: shop\npassword: ', '\nport: 5432'],
    ['code', `const apiKey = '${made(32)}'`, "const apiKey = '", "'"],
    ['a sentence of a tool', `Your API key: ${made(32)}`, 'Your API key: ', ''],
    ['an option in ps', `node server.js --token ${made(24)} --port 3000`, 'node server.js --token ', ' --port 3000'],
    ['npmrc', `//registry.example.com/:_authToken=${made(30)}`, ':_authToken=', ''],
    ['npmrc with quotes', `_authToken="${made(30)}"`, '_authToken="', '"'],
    ['netrc',`machine git.corp.net login bot password ${pw}`, 'machine git.corp.net login bot password ', ''],
  ])('%s', (_, text, before, after) => {
    const { text: out, counts } = hideSecrets(text)
    expect(out).toContain(before)
    expect(out).toContain(after)
    expect(out).toContain(hiddenNote('named-secret'))
    expect(counts).toEqual({ 'named-secret': 1 })
  })

  it('the header of a request', () => {
    const { text, counts } = hideSecrets(`> GET /v1/me HTTP/2\n> Authorization: Bearer ${made(40)}\n> Accept: */*`)
    expect(text).toBe(`> GET /v1/me HTTP/2\n> Authorization: Bearer ${hiddenNote('login-header')}\n> Accept: */*`)
    expect(counts).toEqual({ 'login-header': 1 })
  })

  it('the password in an address, and only that', () => {
    expect(hideSecrets(`DATABASE_URL=postgresql://shop:${pw.replace('!', '')}@db.corp.net:5432/shop?sslmode=require`).text).toBe(`DATABASE_URL=postgresql://shop:${hiddenNote('password-in-address')}@db.corp.net:5432/shop?sslmode=require`)
    for (const t of ['postgresql://postgres:postgres@localhost:5432/shop', 'postgres://user:pass@host/db', 'https://user:${TOKEN}@github.com/a/b', 'https://github.com/a/b.git', 'redis://127.0.0.1:6379', 'http://a.test:3000/x@y']) expect(hideSecrets(t)).toEqual({ text: t, counts: {} })
  })

  it('the same value further on, where nothing names it, also in the other stream', () => {
    const secret = made(28)
    const { texts, counts } = hideSecretsIn([`API_TOKEN=${secret}\nusing ${secret} now`, `warning: ${secret} is old`])
    expect(texts.join('\n')).not.toContain(secret)
    expect(counts).toEqual({ 'named-secret': 3 })
  })
})

describe('ordinary output stays as it is', () => {
  it.each([
    'PWD=/home/u/proj\nOLDPWD=/home/u',
    'MAX_TOKENS=4096\nTOKEN_LIMIT=1000\nPASSWORD_MIN_LENGTH=12\nTOKEN_URL=https://a.example.com/token\nSECRET_NAME=db-main',
    'NEXT_PUBLIC_API_KEY=pk_' + 'abc123def456ghi789',
    'API_KEY=\nDB_PASSWORD=""\nTOKEN=<your token>\nSECRET=${SECRET}\nSECRET=$(openssl rand -hex 32)\nPASSWORD=changeme\nDB_PASSWORD=password',
    'AWS_SECRET_ACCESS_KEY_FILE=/run/secrets/aws\nJWT_PRIVATE_KEY=/etc/keys/jwt.pem',
    "const password = process.env.DB_PASSWORD\nconst token = getToken('session')\nconst secret = config.secret",
    'function login(password: string, token?: string) {}',
    '{ "type": "password", "name": "password", "autocomplete": "current-password" }',
    'password: "secret-in-command"\ntoken: "color.background.default"\ntoken: \'next-page-token\'\nsecret: "my-app-secrets"',
    'error: password authentication failed for user "shop"',
    'Token: string\nToken budget: 200000\nsecret: true\npassword: required',
    'commit 4f9a1c7e2b8d60354f9a1c7e2b8d60354f9a1c7e\nsha512-' + 'q7Xc2VbN9mKs4LpW8rTz3HdF6gYj5QaE1uRiOoPvBnMwSkZxCy' + '==',
    'integrity sha512-q7Xc2VbN9mKs4LpW8rTz3HdF6gYj5QaE1uRiOoPvBnMwSkZxCy==',
    'id: 0c7e2b8d-6035-4f9a-91c7-e2b8d60354f9\nrequest_id=req_011CTq7Xc2VbN9mKs4LpW8r',
    '✓ hides a token (3 ms)\n✓ password: must be long (1 ms)\nTests 12 passed',
    'cache key: node-modules-linux-4f9a1c7e2b8d',
    'npm warn deprecated token-types@1.0.0\n+ token-types 4.2.1',
    'curl -H "Authorization: Bearer $TOKEN" https://api.example.com\nAuthorization: Bearer <token>',
    'kubectl create secret generic db --from-literal=password=<password>',
    'usage: tool [--token TOKEN] [--password PASSWORD]\n  --token string   the token to use\n  --password-stdin  read it from stdin',
    'パスワード: 8文字以上\ntoken: トークン',
    // The kind of made-up values our own tests print: words and a counted number (2026-12-27).
    `token: "${['tok', 'example' + '123456'].join('_')}"\ntoken=${['vlr', 'test', 'example', '0'.repeat(6)].join('_')}`,
    '',
  ])('%#', (text) => {
    expect(hideSecrets(text)).toEqual({ text, counts: {} })
  })
})

it('a text without one is given back as it is, and quickly', () => {
  const line = 'line of a build: compiled packages/cli/src/index.ts in 12 ms, 4f9a1c7e2b8d, key frames ok\n'
  const text = line.repeat(12_000)
  const start = performance.now()
  expect(hideSecrets(text).text).toBe(text)
  expect(performance.now() - start).toBeLessThan(1500)
})

describe('texts made to be slow', () => {
  it.each([
    ['one long line', 'password=' + 'a1'.repeat(400_000)],
    ['many names', 'password: '.repeat(60_000)],
    ['many starts of a key', '-----BEGIN PRIVATE KEY-----\n'.repeat(3_000)],
    ['many starts of a token', 'eyJ' + 'eyJabcdefghij.'.repeat(30_000)],
    ['an address without an end', 'a://' + 'b:'.repeat(100_000)],
    ['spaces', 'token' + ' '.repeat(300_000) + '='],
    ['letters', 'x'.repeat(600_000)],
    ['words with dots', 'a.b-c_'.repeat(100_000) + 'password'],
  ])('%s', (_, text) => {
    const start = performance.now()
    hideSecrets(text)
    expect(performance.now() - start).toBeLessThan(2000)
  }, 20_000)
})

describe('found in the review of 0.7.0', () => {
  const NOTE = hiddenNote('named-secret')
  const hidden = (text: string) => hideSecrets(text).text

  it('a value that ends in s', () => {
    for (const end of ['s', 'd', '9s']) expect(hidden(`API_TOKEN=${made(20)}${end}`)).toBe(`API_TOKEN=${NOTE}`)
    for (const v of ['%s', '%(password)s', '%(db_password)s']) expect(hidden(`DB_PASSWORD=${v}`)).toBe(`DB_PASSWORD=${v}`)
  })

  it.each(['&', ',', ';', '(', ')', '|', '<', '{', ']', "'", '"'])('a value with %s in it, as printenv shows it', (c) => {
    for (const v of [made(8) + c + made(8), made(3) + c + made(14), made(8) + c]) {
      for (const before of ['', 'export ', '12:', '.settings:3:', '  - ', '+']) expect(hidden(`A=1\n${before}DB_PASSWORD=${v}\nB=2`)).toBe(`A=1\n${before}DB_PASSWORD=${NOTE}\nB=2`)
    }
  })

  it('… as docker inspect shows it, in YAML, and as an option', () => {
    const v = `${made(8)}&${made(4)},${made(6)}`
    expect(hidden(`  "Env": ["DB_PASSWORD=${v}", "A=1"]`)).toBe(`  "Env": ["DB_PASSWORD=${NOTE}", "A=1"]`)
    expect(hidden(`password: ${v}`)).toBe(`password: ${NOTE}`)
    expect(hidden(`token: ${v},`)).toBe(`token: ${NOTE},`)
    expect(hidden(`tool --password ${v} --port 1`)).toBe(`tool --password ${NOTE} --port 1`)
  })

  it('before a command the value ends where the shell ends it', () => {
    expect(hidden(`DB_PASSWORD=${made(12)} npm test; echo done`)).toBe(`DB_PASSWORD=${NOTE} npm test; echo done`)
    expect(hidden(`API_TOKEN=${made(20)}; echo done`)).toBe(`API_TOKEN=${NOTE}; echo done`)
  })

  it('lists of words stay', () => {
    for (const t of ['FETCH_CREDENTIALS=include,omit,same-origin', 'secret: v1,v2,v3,v4', 'token: next-page,prev-page2;', '(--token next-page1)', 'password: z.string().min(8),', 'type Token = { token: string; id: number }']) expect(hideSecrets(t)).toEqual({ text: t, counts: {} })
  })

  it('a long number is no word, a counted one is', () => {
    const long = ['svc', `1234${made(10, '9876501234')}`].join('_')
    expect(hidden(`API_TOKEN=${long}`)).toBe(`API_TOKEN=${NOTE}`)
    for (const n of ['123456', '0'.repeat(6), '1234567890']) {
      const t = `API_TOKEN=${['svc', n].join('_')}`
      expect(hidden(t)).toBe(t)
    }
  })

  it('a word that is a password is hidden where it is named, and stays in names and paths', () => {
    const rest = 'MYSQL_DATABASE=wordpress\nimage: wordpress:6\n/var/www/wordpress'
    expect(hideSecrets(`MYSQL_PASSWORD=${'word' + 'press'}\n${rest}`)).toEqual({ text: `MYSQL_PASSWORD=${NOTE}\n${rest}`, counts: { 'named-secret': 1 } })
  })

  describe('in a long output', () => {
    const line = 'compiled packages/cli/src/index.ts in 12 ms\n'
    const size = 256 * 1024
    const body = Array.from({ length: 25 }, (_, k) => made(64, ALNUM.slice(k) + ALNUM.slice(0, k))).join('\n')
    const [begin, end] = ['BEGIN', 'END'].map((w) => `-----${w} PRIVATE KEY-----`)

    it.each([10, 300, 900, 1500])('a private key that begins %i characters before the cut', (n) => {
      const { text: out, counts } = hideSecrets(`${line.repeat(Math.ceil(size / line.length)).slice(0, size - n - 1)}\n${begin}\n${body}\n${end}\n${line}`)
      expect(counts).toEqual({ 'private-key': 1 })
      for (const l of body.split('\n')) expect(out).not.toContain(l)
    })

    it.each([5, 20, 35])('a key in one long line, %i characters before the cut', (n) => {
      const key = 'ghp_' + made(36)
      const { text: out, counts } = hideSecrets(`${'ab,'.repeat(size).slice(0, size - n - 1)} ${key} ${'cd,'.repeat(100)}`)
      expect(counts).toEqual({ 'github-token': 1 })
      expect(out).not.toContain(key.slice(10))
    })
  })

  it('coloured output', () => {
    const key = 'ghp_' + made(36)
    const [red, off] = ['\x1b[01;31m\x1b[K', '\x1b[m\x1b[K']
    for (const t of [`token ${red}${key}${off} ok`, `${red}ghp_${off}${key.slice(4)}`, `\x1b]8;;https://a.test/?k=${key}\x07link\x1b]8;;\x07`]) {
      const { text, counts } = hideSecrets(t)
      expect(counts).toEqual({ 'github-token': 1 })
      expect(text).not.toContain(key.slice(4))
    }
    expect(hidden(`\x1b[36mDB_PASSWORD\x1b[0m=\x1b[32m${made(14)}\x1b[0m`)).toBe(`DB_PASSWORD=${NOTE}`)
    const plain = '\x1b[32m✓\x1b[39m hides a token \x1b[2m(3 ms)\x1b[22m'
    expect(hideSecrets(plain)).toEqual({ text: plain, counts: {} })
  })
})

it('counts', () => {
  expect(totalHidden({})).toBe(0)
  expect(totalHidden({ jwt: 2, 'aws-key': 1 })).toBe(3)
})
