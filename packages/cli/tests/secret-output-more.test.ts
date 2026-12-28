import { describe, it, expect } from 'vitest'
import { hideSecrets, hiddenNote } from '../src/secret-output'

/**
 * What the detector of 2026-12-26 still showed, and what it hid by mistake.
 * Every value is made up when the test runs; none is written out.
 */
const NOTE = hiddenNote('named-secret')
const ALNUM = 'q7Xc2VbN9mKs4LpW8rTz3HdF6gYj5QaE1uRiOoPvBnMwSkZxCy'
const made = (n: number, k = 0) => Array.from({ length: n }, (_, i) => ALNUM[(i * 7 + 3 + k * 11) % ALNUM.length]).join('')
const base64 = (s: string) => Buffer.from(s).toString('base64')
const hidden = (text: string) => hideSecrets(text).text
const stays = (text: string) => expect(hideSecrets(text)).toEqual({ text, counts: {} })
/** Each `§0`, `§1` … is a value; it must be gone, and everything around it must stay. */
function gone(text: string, values: string[], count = values.length) {
  const filled = text.replace(/§(\d)/g, (_, k: string) => values[Number(k)])
  const out = hideSecrets(filled)
  expect(out.text).toBe(text.replace(/§\d/g, NOTE))
  expect(out.counts).toEqual({ 'named-secret': count })
}
const PHRASE = ['correct', 'horse', 'battery'].join(' ')

describe('names without a _', () => {
  it.each(['PGPASSWORD', 'DBPASSWORD', 'MYSQLPASSWORD', 'APITOKEN', 'CLIENTSECRET', 'SSHPASS', 'REDISPWD', 'AWSSECRETKEY', 'MY_PGPASSWORD'])('%s', (name) => {
    gone(`${name}=§0`, [made(14)])
    gone(`PATH=/bin\nexport ${name}="§0"\nHOME=/root`, [made(14)])
    gone(`"Env": ["${name}=§0", "A=1"]`, [made(14)])
    gone(`+ ${name}=§0 psql -h db -c 'select 1'`, [made(14)])
  })

  it('a short or plain password too, a word that only ends like one not', () => {
    gone('PGPASSWORD=§0 psql', ['sun' + 'shine'])
    for (const t of ['COMPASS=north-by-north9west', 'BYPASS=always-on-ci-9f3k2m', 'PWD=/home/user/k9f3m2x8', 'OLDPWD=/srv/k9f3m2x8', 'PGPASSWORD=$PASSWORD', 'PGPASSWORD="$(cat file)" psql', 'PGPASSWORD=\npsql']) stays(t)
  })
})

describe('a value with spaces in quotes', () => {
  it('is hidden to its end', () => {
    gone('DB_PASSWORD="§0"', [PHRASE])
    gone("export DB_PASSWORD='§0' # local", [`${made(5)} ${made(6, 1)} ${made(3, 2)}`])
    gone('DB_PASSWORD="§0" npm test', [`${made(9)} \\"${made(6, 1)}\\" ${made(3, 2)}`])
    gone('API_TOKEN="§0"', [`${made(9)} ${made(9, 1)}`])
    gone('PGPASSWORD="§0"', [PHRASE])
    gone('  "Env": [\n    "A=b c",\n    "DB_PASSWORD=§0",\n    "B=1"\n  ]', [PHRASE])
    gone('docker run -e "DB_PASSWORD=§0" shop:1', [PHRASE])
  })

  it('a sentence about passwords stays', () => {
    for (const t of [
      'WRONG_PASSWORD="That is not it"',
      'ERR_NO_TOKEN="There is no token here"',
      'DB_PASSWORD="Please enter the password of the database"',
      'PASSWORD="${DB PASSWORD}"',
      'DB_PASSWORD="$(pass show db/prod now)"',
      'API_TOKEN="the token of the api"',
      'SHOP_CLIENT_SECRET="Copy client secret from the settings here"',
      '"test": "DB_PASSWORD=dev npm run all tests",',
    ])
      stays(t)
  })
})

describe('connection texts', () => {
  it.each([
    'Server=db1,1433;Database=shop;User Id=sa;Password=§0;Encrypt=true',
    'Server=db1;Database=shop;User Id=sa;Password=§0',
    '"Default": "Server=db1;Database=shop;User Id=sa;Password=§0"',
    '"Default": "Password=§0;Server=db1;Database=shop"',
    'ConnectionStrings__Default=Server=db1;Uid=app;Pwd=§0;',
    'Driver={ODBC Driver 18 for SQL Server};Server=db1;UID=sa;PWD={§0};',
    'var conn = "Host=db1;Username=app;Password=§0;Database=shop";',
    '"{\\"db\\":\\"Data Source=db1;User ID=sa;Password=§0\\"}"',
    'DefaultEndpointsProtocol=https;AccountName=shop;AccountKey=§0==;EndpointSuffix=core.windows.net'.replace('==', ''),
    'Endpoint=sb://shop.servicebus.windows.net/;SharedAccessKeyName=app;SharedAccessKey=§0',
    'host=db1 port=5432 dbname=shop user=app password=§0 sslmode=require',
    'dsn: "host=db1 user=app password=§0"',
  ])('%s', (text) => {
    gone(text, [made(16)])
    if (!/Account|SharedAccess|Pwd=/.test(text)) gone(text, ['sun' + 'shine'])
  })

  it('a value with spaces, and one with other signs', () => {
    gone('Server=db1;User Id=sa;Password=§0;Encrypt=true', [PHRASE])
    gone('Server=db1;User Id=sa;Password=§0;Encrypt=true', [`${made(4)}\\${made(4, 1)}&=${made(3, 2)}`])
  })

  it('code and examples stay', () => {
    for (const t of [
      'var host=a.host;password=a.password;user=a.user;',
      'this.user=e;this.password=t;this.host=n;',
      'let user = input; password = checked; return user;',
      'connect(host=host, user=user, password=password, dbname=name)',
      'conn = psycopg2.connect(host=h, user=u, password=pw, dbname=d)',
      'Server=db1;User Id=sa;Password=<password>;',
      'Server=db1;User Id=sa;Password=${DB_PASSWORD};',
      'Server=db1;User Id=sa;Password={0};',
      'Server=db1;Database=shop;Integrated Security=true;',
      '<input type="password" name="password" value="">',
      'user=shop password=****** host=db1',
    ])
      stays(t)
  })
})

describe('in an address', () => {
  it.each([
    'https://shop.example.net/login?user=a&password=§0',
    'GET /login?password=§0&next=/home HTTP/1.1',
    'jdbc:postgresql://db1:5432/shop?user=app&password=§0',
    'jdbc:mysql://localhost:3306/shop?user=app&amp;password=§0&amp;useSSL=true',
    'curl "https://api.shop.dev/v1/items?api_key=§0"',
    'https://api.shop.dev/hook?access_token=§0#top',
    'curl -d "user=app&password=§0" https://api.shop.dev/login',
    'see [this](https://shop.dev/login?password=§0) (or https://shop.dev/?x=1)',
  ])('%s', (text) => gone(text, [made(16)]))

  it('a plain password, one that is encoded', () => {
    gone('https://shop.dev/login?password=§0', ['sun' + 'shine'])
    gone('https://shop.dev/login?password=§0&x=1', [`${made(5)}%26${made(5, 1)}`])
  })

  it('what is no secret stays', () => {
    for (const t of [
      '/login?password=&token=',
      'https://shop.dev/reset?token=<token>&password=$PASSWORD',
      `https://api.shop.dev/items?pageToken=${made(20)}&limit=5`,
      `open http://localhost:3000/verify?token=${made(20)} in the browser`,
      'https://shop.dev/docs?token=required&secret=true',
      `[![tests](https://codecov.io/gh/shop/shop/graph/badge.svg?token=${made(10)})](https://codecov.io/gh/shop/shop)`,
      'x = a ? token=b : c',
      'a&&password=b.c1d2e3',
    ])
      stays(t)
  })
})

it('the login of a registry in the settings of Docker', () => {
  const login = base64(`shop:${made(12)}`)
  gone('{\n  "auths": {\n    "https://index.docker.io/v1/": {\n      "auth": "§0"\n    }\n  }\n}', [login])
  gone('{"auths":{"ghcr.io":{"auth":"§0"}}}', [login])
  gone('"{\\"auths\\":{\\"ghcr.io\\":{\\"auth\\":\\"§0\\"}}}"', [login])
  gone('auth: §0', [login])
  for (const t of ['{"auth": "required"}', '{"auth": "oauth2-token"}', 'auth: password', '{"auth": ""}', 'import auth = require("auth")', `{"auth": "${base64('nothing here')}"}`]) stays(t)
})

describe('terraform output -json', () => {
  it('the value of what is marked as sensitive, whatever its name', () => {
    gone(
      '{\n  "db_url": {\n    "sensitive": true,\n    "type": "string",\n    "value": "§0"\n  },\n  "region": {\n    "sensitive": false,\n    "type": "string",\n    "value": "ap-northeast-1"\n  }\n}\n',
      ['sun' + 'shine'],
    )
    gone('{"a":{"sensitive":true,"type":["object",{"x":"string"}],"value":{"x":"§0","list":["§1","§2"]}},"b":{"sensitive":false,"value":"open"}}', [made(12), 'plain words here', made(9, 2)])
    gone('$ terraform output -json\n{"a": {"value": "§0", "sensitive": true}}\n$ echo done', [`${made(5)}\\"${made(5, 1)}`])
  })

  it('a number, a cut output, one with line numbers', () => {
    expect(hidden('{"pin":{"sensitive":true,"type":"number","value":4821}}')).toBe(`{"pin":{"sensitive":true,"type":"number","value":"${NOTE}"}}`)
    gone('{\n  "a": {\n    "sensitive": true,\n    "type": "string",\n    "value": "§0"\n  },\n  "b": {', ['sun' + 'shine'])
    gone('     1\t{\n     2\t  "a": {\n     3\t    "sensitive": true,\n     4\t    "value": "§0"\n     5\t  }\n     6\t}', ['sun' + 'shine'])
  })

  it('nothing else', () => {
    stays('{"a":{"sensitive":false,"type":"string","value":"open"},"b":{"sensitive":true,"type":"string","value":null},"c":{"sensitive":true,"value":""}}')
    stays('{"sensitive": true, "name": "email", "label": "Mail address"}')
    stays('if (output.sensitive === true) { value: "x" } // "sensitive": true')
  })
})

describe('kubectl get secret', () => {
  const values = [base64(made(30)), base64('app'), base64('10.0.0.5'), base64(`-----BEGIN ${'CERTIFICATE'}-----${made(60)}`)]
  const yaml = 'apiVersion: v1\ndata:\n  password: §0\n  username: §1\n  host: §2\n  tls.key: §3\nkind: Secret\nmetadata:\n  name: db\n  namespace: shop\ntype: Opaque\n'

  it('yaml', () => {
    gone(yaml, values)
    gone(`$ kubectl get secret db -o yaml\n${yaml}---\napiVersion: v1\ndata:\n  color: blue\nkind: ConfigMap\n`, values)
    gone('apiVersion: v1\nkind: Secret\nmetadata:\n  name: db\nstringData:\n  greeting: §0\n  "tls.key": "§1"\n  empty: ""\n', ['hello', 'plain words here'])
    gone('apiVersion: v1\nitems:\n- apiVersion: v1\n  data:\n    any: §0\n  kind: Secret\n  metadata:\n    name: a\n- apiVersion: v1\n  data:\n    color: blue\n  kind: ConfigMap\n- apiVersion: v1\n  data:\n    any: §1\n  kind: Secret\nkind: List\n', values.slice(0, 2))
    gone('     1\tkind: Secret\n     2\tdata:\n     3\t  any: §0\n     4\ttype: Opaque', [values[0]])
  })

  it('a value of several lines', () => {
    const out = hidden(`kind: Secret\nstringData:\n  config.ini: |\n    a = ${made(9)}\n\n    b = 1\n  other: ${made(5)}\ntype: Opaque\n`)
    expect(out).toBe(`kind: Secret\nstringData:\n  config.ini: ${NOTE}\n\n  other: ${NOTE}\ntype: Opaque\n`)
  })

  it('json, also the copy in the annotation', () => {
    gone('{\n    "apiVersion": "v1",\n    "data": {\n        "host": "§0",\n        "tls.key": "§1"\n    },\n    "kind": "Secret",\n    "metadata": {\n        "name": "db"\n    }\n}\n', values.slice(0, 2))
    gone('{"kind":"List","items":[{"kind":"Secret","data":{"any":"§0"}},{"kind":"ConfigMap","data":{"color":"blue"}}]}', [values[0]])
    gone('{"kind":"SecretList","items":[{"metadata":{"name":"a"},"data":{"any":"§0"}}]}', [values[0]])
    const copy = JSON.stringify(JSON.stringify({ kind: 'Secret', stringData: { any: 'hello' } }))
    const out = hideSecrets(`{"kind":"Secret","data":{"any":"${values[0]}"},"metadata":{"annotations":{"last":${copy}}}}`)
    expect(out.counts).toEqual({ 'named-secret': 2 })
    expect(out.text).not.toContain('hello')
    expect(JSON.parse(out.text).metadata.annotations.last).toBe(JSON.stringify({ kind: 'Secret', stringData: { any: NOTE } }))
  })

  it('a chart, a ConfigMap and a reference stay', () => {
    stays('kind: ConfigMap\ndata:\n  color: blue\n  size: 12\n')
    stays('kind: Secret\ndata:\n  password: {{ .Values.password | b64enc }}\n  user: "{{ .Values.user }}"\n')
    stays('kind: Secret\nstringData:\n  password: ${DB_PASSWORD}\n  other: <password>\n')
    stays('kind: Deployment\nspec:\n  volumes:\n  - name: a\n    secret:\n      secretName: db\n')
    stays('{"kind":"ConfigMap","data":{"color":"blue"}}')
    stays('NAME   TYPE     DATA   AGE\ndb     Opaque   4      3d')
  })
})

describe('Japanese names', () => {
  it.each([
    'パスワード: §0',
    'パスワード:§0',
    'パスワード：§0',
    'APIキー:§0',
    'API キー: §0',
    '秘密鍵:§0',
    '- 秘密鍵(本番): `§0`',
    '**パスワード**: §0',
    '管理者のパスワード = "§0"',
    '{"パスワード":"§0","名前":"店"}',
    '初期パスワードは次のとおり。パスワード：「§0」です',
    'シークレットキー: §0',
    'アクセストークン：§0、期限は明日',
  ])('%s', (text) => gone(text, [made(20)]))

  it('a plain password, a number to unlock', () => {
    gone('パスワード: §0', ['sun' + 'shine'])
    gone('暗証番号: §0', ['48' + '21'])
    gone('新しいパスワード: §0 を設定しました', [made(12)])
    gone('ID: shop パスワード: §0 APIキー: §1', [made(12), made(20, 1)])
  })

  it('sentences, places and names of settings stay', () => {
    for (const t of [
      'パスワード: 8文字以上',
      'パスワード: 必須',
      'パスワード: sha256でハッシュ化して保存',
      'パスワード: bcrypt でハッシュ化する',
      'パスワード: argon2 を使う',
      'APIキー: OPENAI_API_KEY',
      'APIキー: .envに書く',
      '秘密鍵: ~/.ssh/id_ed25519',
      '秘密鍵: id_ed25519',
      '秘密鍵: server.pem',
      'トークン: 128000',
      'トークン数: 128000',
      'トークン: <token>',
      'パスワード: ********',
      'パスワード: password',
      'キー: node-modules-linux-4f9a1c7e',
      "label: 'パスワード', type: 'password'",
    ])
      stays(t)
  })
})

describe('the column "password" of a table', () => {
  it('psql, mysql, sqlite, csv, duckdb', () => {
    const [a, b] = [made(12), 'sun' + 'shine']
    gone(' id | name  |   password   \n----+-------+--------------\n  1 | shop  | §0\n  2 | store | §1\n(2 rows)\n', [a, b])
    gone('+----+--------------+\n| id | password     |\n+----+--------------+\n|  1 | §0 |\n|  2 | §1 |\n+----+--------------+\n', [a, b])
    gone('  password  \n------------\n §0\n §1\n(2 rows)\n', [a, b])
    gone('-[ RECORD 1 ]--\nid       | 1\npassword | §0\n-[ RECORD 2 ]--\nid       | 2\npassword | §1\n', [a, b])
    gone('*************************** 1. row ***************************\n      id: 1\npassword: §0\n', [a])
    gone('id|name|password\n1|shop|§0\n2|store|§1\n', [a, b])
    gone('id,name,password\n1,"a, b",§0\n2,store,"§1"\n', [a, b])
    gone('id\tapi_key\n1\t§0\n', [a])
    gone('┌────┬──────────┐\n│ id │ password │\n├────┼──────────┤\n│  1 │ §0 │\n└────┴──────────┘\n', [a])
    gone('╔════╤══════════╗\n║ id │ password ║\n╠════╪══════════╣\n║  1 │ §0 ║\n╚════╧══════════╝\n', [a])
    gone('id, name, password\n1, shop, §0\n', [a])
    gone('id\tpassword\r\n1\t§0\r\n', [a])
  })

  it('columns that only their place shows: sqlite3, sqlcmd, PowerShell', () => {
    const [a, b] = [made(12), 'sun' + 'shine']
    gone('id  name   password\n--  -----  ------------\n1   shop   §0\n2   store  §1\n', [a, b])
    gone('password      name\n------------  ----\n§0  shop\n§1  store\n\nNext to it\n', [a, `${made(30)}`])
    gone('\nName Password\n---- --------\nshop §0\n\n', [a])
    stays('Password\n--------\nThe password of the shop is not kept here.\n')
    stays('Token\n-----\nrequired\n')
  })

  it('a hash of one, and a value with the separator in it', () => {
    const hash = '$2b$12$' + made(53)
    gone(' id | password_hash \n----+------\n  1 | §0\n', [hash])
    gone(' id | password \n----+------\n  1 | §0\n', [`${made(5)}|${made(5, 1)}`])
  })

  it('empty ones, other columns and tables of words stay', () => {
    for (const t of [
      ' id | password \n----+----------\n  1 | \n  2 | NULL\n(2 rows)\n',
      ' id | has_password \n----+----------\n  1 | t\n  2 | f\n',
      ' id | name | created \n----+------+-----\n  1 | shop | 2026-12-27\n',
      ' id | password_attempts \n----+----------\n  1 | 12\n',
      '| option | token |\n|---|---|\n| --color | the token to use |\n| --all | yes |\n',
      '| 名前 | パスワード |\n|---|---|\n| 店 | 必須 |\n| 店 | 8文字以上 |\n',
      "type A =\n  | 'password'\n  | 'token'\n  | 'secret'\n",
      'Column | Type | Nullable \n-------+------+-----\n password | character varying(255) | not null\n',
      'user,password\nare the two fields of the form\n',
    ])
      stays(t)
  })
})

describe('ordinary source stays', () => {
  it.each([
    'const paramToken = query?.token;',
    'const hasKey = !!process.env.ENCRYPTION_KEY;',
    'encryptionKey: !!process.env.ENCRYPTION_KEY,',
    'HAS_TOKEN=!!process.env.TOKEN',
    'var token = this$1.getToken();',
    'var token = this$1$1.getToken();',
    '  token = this$1.getToken()',
    'csrfToken: request.body?.csrfToken,',
    'const createToken = adapter!.createVerificationToken?.({',
    'token: opts!.auth2Token',
    'type ArrowToken = ArrowToken$1;',
    'type Token = XOAuth2Token;',
    'type messages_AuthenticationMD5Password = AuthenticationMD5Password;',
    'exports.AuthenticationMD5Password = AuthenticationMD5Password;',
    'privateKey: Uint8ArrayBuffer;',
    'backend.secret = x.readUInt32BE(9)',
    'lastSignificantToken = "?InterpolationInTemplate";',
    '     7\tconst hasExclamationToken = !!node.exclamationToken;',
  ])('%s', (text) => stays(text))

  it('a value that only looks a little like it does not', () => {
    for (const v of [`${made(6)}?.${made(6, 1)}`, `!!${made(12)}`, `${made(5)}.${made(6, 1)}(${made(3)})`, `${made(6)}!.${made(5, 2)}`]) expect(hidden(`DB_PASSWORD=${v}`)).toBe(`DB_PASSWORD=${NOTE}`)
  })
})

describe('texts made to be slow', () => {
  it.each([
    ['open brackets', '"sensitive": true' + '['.repeat(200_000)],
    ['open braces', '"sensitive": true' + '{"a":'.repeat(80_000)],
    ['many objects', '{"sensitive":true,"value":"abcdef"},'.repeat(15_000)],
    ['many secrets', 'kind: Secret\ndata:\n  a: b\n'.repeat(15_000)],
    ['one secret with many lines', 'data:\n' + '  a: b\n'.repeat(60_000) + 'kind: Secret'],
    ['many kinds in one', 'kind: Secret\n'.repeat(30_000)],
    ['blank lines in a secret', 'kind: Secret\ndata:\n' + '  a: b\n\n'.repeat(40_000)],
    ['a secret with a long blank part', 'kind: Secret\ndata:\n  a: b' + '\n'.repeat(200_000)],
    ['names of columns', 'id,password\n'.repeat(40_000)],
    ['a wide table', `${'a|'.repeat(5_000)}password\n${'-+'.repeat(5_000)}-\n${`${'1|'.repeat(5_000)}x\n`.repeat(40)}`],
    ['many parts of a connection', ('Password=a;'.repeat(300) + '\n').repeat(100)],
    ['many parts next to a server', ('Password=ab1c;'.repeat(280) + 'x=1;Server=a\n').repeat(100)],
    ['many parameters', ('/?password=a'.repeat(300) + '\n').repeat(100)],
    ['spaces before a semicolon', ('Server=a;Password=' + ' '.repeat(3_800) + '\n').repeat(60)],
    ['Japanese names', 'パスワード'.repeat(60_000)],
    ['spaces in a table', ' password \n' + '-'.repeat(200_000) + '\n' + ' '.repeat(200_000)],
    ['backslashes', '"kind' + '\\'.repeat(300_000)],
  ])('%s', (_, text) => {
    const start = performance.now()
    hideSecrets(text)
    expect(performance.now() - start).toBeLessThan(2000)
  }, 30_000)
})
