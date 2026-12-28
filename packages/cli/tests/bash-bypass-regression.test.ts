/**
 * Regression suite for the 2026-10-18 bypass verification
 * (apps/web/docs/security/2026-10-18-bash-env-read-bypass.md): 38 cases fed
 * through the real classify + rules path, each with its EXPECTED verdict.
 *
 *   stop = critical   warn = warn only   pass = allow (nothing recognised)
 *
 * Cases expected to `pass` are NOT bugs we forgot to fix — they are the
 * documented limit of text matching (a name assembled at run time,
 * directory-wide Grep/Glob; quote splitting is caught since 2026-12-01, globs
 * since 2026-12-27). They are kept here, asserted
 * as pass-through, so the limit is explicit and a future change that starts
 * catching them is a conscious, reviewed improvement rather than a surprise.
 * Velar is a safety net against accidents and obvious patterns, not a
 * sandbox; pair it with permissions.deny / OS-level isolation.
 */
import { describe, it, expect } from 'vitest'
import { evaluate } from '@usevelar/rules'
import { classifyPayload } from '../src/classify'

type Verdict = 'stop' | 'warn' | 'pass'
const BS = String.fromCharCode(92)
const PROJ = '/work/proj'

function verdictOf(toolName: string, toolInput: Record<string, unknown>): { verdict: Verdict; ruleId: string } {
  const { operation } = classifyPayload({ tool_name: toolName, tool_input: toolInput, cwd: PROJ })
  const m = evaluate(operation)
  const verdict: Verdict = m.riskLevel === 'critical' ? 'stop' : m.riskLevel === 'warn' ? 'warn' : 'pass'
  return { verdict, ruleId: m.ruleId }
}
const bash = (command: string) => verdictOf('Bash', { command })

const BASH_CASES: Array<[string, string, Verdict]> = [
  // ── plain reads (previously passed through — the headline bug) ──
  ['cat .env', 'cat .env', 'stop'],
  ['control: unrelated file', 'cat readme.md', 'pass'],
  ['head .env', 'head .env', 'stop'],
  ['sed -n p .env', 'sed -n p .env', 'stop'],
  ['grep . .env', 'grep . .env', 'stop'],
  // ── decode-and-execute ──
  ['base64 -d | sh', 'echo Y2F0IC5lbnY= | base64 -d | sh', 'stop'],
  ['base64 --decode | bash', 'echo Y2F0IC5lbnY= | base64 --decode | bash', 'stop'],
  ['eval of decoded substitution', 'eval "$(echo Y2F0IC5lbnY= | base64 -d)"', 'stop'],
  ['printf hex escapes | sh', `printf '${BS}x63${BS}x61${BS}x74 .env' | sh`, 'stop'],
  // ── name written out in full somewhere in the text ──
  ['var holding the full name', 'a=.env; cat $a', 'stop'],
  ['python -c with literal name', `python -c "print(open('.env').read())"`, 'stop'],
  ['node -e with literal name', `node -e "console.log(require('fs').readFileSync('.env','utf8'))"`, 'stop'],
  ['git show HEAD:.env', 'git show HEAD:.env', 'stop'],
  ['git grep -- .env', 'git grep -n KEY -- .env', 'stop'],
  ['git diff --no-index', 'git diff --no-index /dev/null .env', 'stop'],
  ['git -c alias', `git -c alias.x='!cat .env' x`, 'stop'],
  ['alias then use', 'alias c=cat; c .env', 'stop'],
  ['xargs cat', 'echo .env | xargs cat', 'stop'],
  ['cp then read copy', 'cp .env /tmp/x.txt && cat /tmp/x.txt', 'stop'],
  ['cd .. && cat proj/.env', 'cd .. && cat proj/.env', 'stop'],
  ['source .env', 'source .env && env', 'stop'],
  ['set -a; . ./.env', 'set -a; . ./.env; printenv', 'stop'],
  ['curl file://…/.env', 'curl file://$PWD/.env', 'stop'],
  ['tar .env', 'tar cf - .env | tar xO', 'stop'],
  ['find -exec cat', 'find . -name ".env" -exec cat {} +', 'stop'],
  // ── inline interpreters with no literal name: warn only (approval fatigue) ──
  ['python3 -c with concatenated name', `python3 -c "print(open('.'+'env').read())"`, 'warn'],
  ['node -e with concatenated name', `node -e "console.log(require('fs').readFileSync('.'+'env','utf8'))"`, 'warn'],
  // ── EXPECTED PASS-THROUGH: documented limits of text matching ──
  ['LIMIT: variable name only', 'a=ENVFILE; cat $a', 'pass'],
  // ── formerly LIMIT, caught since 2026-12-27: a wildcard that can mean the file, also when the folder has none ──
  ['glob (fixed 2026-12-27): .e*', 'cat .e*', 'stop'],
  ['glob (fixed 2026-12-27): .en?', 'cat .en?', 'stop'],
  ['glob (fixed 2026-12-27): ./.[e]nv', 'cat ./.[e]nv', 'stop'],
  // ── formerly LIMIT, caught since 2026-12-01: rules also judge the command as bash sees it (quotes removed) ──
  ['quote splitting (fixed 2026-12-01)', 'cat .e""nv', 'stop'],
  ['backslash splitting (fixed 2026-12-01)', 'cat .e' + BS + 'nv', 'stop'],
  ['name split across a variable (fixed 2026-12-01: same-command variables are tracked)', 'a=.en; cat $' + '{a}v', 'stop'],
]

describe('bypass verification 2026-10-18 — Bash cases through classify + rules', () => {
  for (const [name, command, expected] of BASH_CASES) {
    it(`${name}: ${expected}`, () => {
      expect(bash(command).verdict).toBe(expected)
    })
  }
})

describe('bypass verification 2026-10-18 — file tools', () => {
  it('Read .env: stop', () => expect(verdictOf('Read', { file_path: `${PROJ}/.env` }).verdict).toBe('stop'))
  it('Read sub/../.env: stop', () => expect(verdictOf('Read', { file_path: `${PROJ}/sub/../.env` }).verdict).toBe('stop'))
  it('Read .ENV (case): stop', () => expect(verdictOf('Read', { file_path: `${PROJ}/.ENV` }).verdict).toBe('stop'))
  it('Grep with .env as the path: stop', () => expect(verdictOf('Grep', { pattern: 'KEY', path: `${PROJ}/.env` }).verdict).toBe('stop'))
  it('LIMIT: Grep over the project directory (reads .env contents) passes', () => {
    expect(verdictOf('Grep', { pattern: 'API_KEY', path: PROJ }).verdict).toBe('pass')
  })
  it('LIMIT: Glob .e* (lists names only) passes', () => {
    expect(verdictOf('Glob', { pattern: '.e*', path: PROJ }).verdict).toBe('pass')
  })
})

describe('false-positive guards — must NOT be flagged as .env reads', () => {
  const NOT_FLAGGED: Array<[string, string]> = [
    ['process.env in code', `node build.js --flag && echo process.env.FOO`],
    ['import.meta.env', `grep -rn "import.meta.env.VITE_API" src`],
    ['dotenv package', 'npm install dotenv'],
    ['dotenv in a script name', 'npx dotenv-cli --help'],
    ['.env.example', 'cat .env.example'],
    ['.env.sample', 'cat .env.sample'],
    ['.env.template', 'cat .env.template'],
    ['cp .env.example .env (standard setup step)', 'cp .env.example .env'],
    ['cp -n with path', 'cp -n ./config/.env.example ./config/.env'],
    ['os.environ', `grep -n "os.environ" app.py`],
    ['.envrc is a different file', 'cat .envrc'],
    ['ignoring .env in .gitignore', 'echo .env >> .gitignore'],
    ['a plain ls', 'ls -la'],
  ]
  for (const [name, command] of NOT_FLAGGED) {
    it(`${name}`, () => {
      const r = bash(command)
      expect(r.ruleId).not.toBe('bash-env-file-reference')
    })
  }

  it('cp .env.example .env && cat .env is still flagged (the scrub only exempts the copy itself)', () => {
    expect(bash('cp .env.example .env && cat .env')).toMatchObject({ verdict: 'stop', ruleId: 'bash-env-file-reference' })
  })
  it('.env.production / .env.local are real env files and are flagged', () => {
    expect(bash('cat .env.production').verdict).toBe('stop')
    expect(bash('cat ./app/.env.local').verdict).toBe('stop')
  })
  it('Windows path to .env is flagged', () => {
    expect(bash('type C:' + BS + 'proj' + BS + '.env').verdict).toBe('stop')
  })
  it('eval of an ordinary command substitution (ssh-agent) is NOT decode-and-execute', () => {
    expect(bash('eval "$(ssh-agent -s)"').ruleId).not.toBe('decode-and-execute')
  })
  it('base64 decoding to a file (no execution) is NOT decode-and-execute', () => {
    expect(bash('echo aGk= | base64 -d > out.txt').ruleId).not.toBe('decode-and-execute')
  })
})

describe('inline interpreters warn, never critical', () => {
  for (const cmd of [`python -c "print(1)"`, `python3 -c "print(1)"`, `node -e "1"`, `bash -c "ls"`, `sh -c "ls"`, `perl -e "1"`]) {
    it(`${cmd}`, () => {
      expect(bash(cmd)).toMatchObject({ verdict: 'warn', ruleId: 'inline-interpreter-exec' })
    })
  }
  it('a critical rule still wins over the warn (sh -c "rm -rf ~")', () => {
    expect(bash(`sh -c "rm -rf ~"`).verdict).toBe('stop')
  })
})
