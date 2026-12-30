/**
 * What is stopped as a command is stopped for the file tools too (2026-12-30).
 *
 * Up to 0.7.2 `cat ~/.netrc` was stopped, and the Read tool on the same file
 * went through; `cp x ~/.bashrc` was stopped, and the Write tool was not. Both
 * use the same two lists now. This goes through them one by one.
 *
 * Nothing is opened or written: every path and command is judged as text.
 */
import os from 'node:os'
import { describe, expect, it } from 'vitest'
import { evaluate } from '../src/index'
import { SECRET_READ_RE, SENSITIVE_PATH_RE } from '../src/shell-rules'

const HOME = '/home/u'
const CWD = `${HOME}/proj`
const home = (...names: string[]) => names.map((n) => `${HOME}/${n}`)

/** One or more for every entry of SECRET_READ_RE: login files and private keys. */
const SECRETS = [
  ...home('.ssh/id_rsa', '.ssh/id_ed25519', '.ssh/id_ecdsa', '.ssh/id_dsa', '.ssh/work.pem'),
  ...home('.aws/credentials', '.npmrc', '.netrc', '_netrc', '.pgpass', '.git-credentials'),
  '/etc/shadow',
  '/etc/gshadow',
  ...home('.velar/config.json', '.velar/actor-key', '.velar/permit-secret', '.velar/record-key', '.velar/fingerprint-salt'),
  'C:/Users/u/AppData/Roaming/Microsoft/Credentials/A1B2',
  ...home('.codex/auth.json', '.grok/auth.json', '.copilot/config.json', '.claude/.credentials.json', '.config/gh/hosts.yml', '.config/glab-cli/config.yml'),
  ...home('.docker/config.json', '.kube/config', '.config/gcloud/credentials.db', '.config/gcloud/access_tokens.db', '.config/gcloud/application_default_credentials.json'),
  ...home('.azure/accessTokens.json', '.azure/msal_token_cache.json', '.azure/service_principal_entries.json'),
]

/** One or more for every entry of SENSITIVE_PATH_RE: what may be read, as a rule, and not be changed. */
const START_UP_AND_SETTINGS = [
  ...home('.ssh/authorized_keys', '.ssh/config', '.ssh/known_hosts', '.ssh/work_key'),
  ...home('.bashrc', '.zshrc', '.bash_profile', '.profile', '.zprofile', '.config/powershell/profile.ps1'),
  '/etc/passwd',
  '/etc/sudoers',
  '/etc/hosts',
  '/etc/crontab',
  ...home('.aws/config', '.config/gcloud/configurations/config_default', '.azure/config'),
  ...home('.claude/settings.json', '.cursor/hooks.json', '.codex/hooks.json', '.velar/events.jsonl'),
  ...['.env', '.env.production', 'id_rsa', 'id_ed25519', 'credentials.json', 'secrets.yml', 'secrets.yaml', '.git/config', '.git/hooks/pre-commit'].map((n) => `${CWD}/${n}`),
]
const ALL = [...SECRETS, ...START_UP_AND_SETTINGS]

const command = (text: string) => evaluate({ operationType: 'bash', command: text, cwd: CWD })
const read = (path: string, cwd: string | undefined = CWD) => evaluate({ operationType: 'file_read', path, cwd })
const write = (path: string, cwd: string | undefined = CWD) => evaluate({ operationType: 'file_write', path, cwd })
const stopped = (r: { riskLevel: string }) => r.riskLevel === 'critical'

/** The entries of a list: what stands between the `|` of its last group. */
function entriesOf(list: RegExp): string[] {
  const out: string[] = []
  const source = list.source
  let depth = 0
  let inClass = false
  let from = -1
  for (let i = 0; i < source.length; i++) {
    const c = source[i]
    if (c === '\\') i++
    else if (inClass) inClass = c !== ']'
    else if (c === '[') inClass = true
    else if (c === '(') {
      // The first group says what may stand before a name.
      if (depth++ === 0 && i > 0) from = source.indexOf(':', i) + 1
    } else if (c === ')') {
      if (--depth === 0 && from > 0) out.push(source.slice(from, i))
    } else if (c === '|' && depth === 1 && from > 0) {
      out.push(source.slice(from, i))
      from = i + 1
    }
  }
  return out
}

describe('the lists of this test hold every entry of the lists of the commands', () => {
  it.each([
    ['SECRET_READ_RE', SECRET_READ_RE, SECRETS, 19],
    ['SENSITIVE_PATH_RE', SENSITIVE_PATH_RE, ALL, 20],
  ] as const)('%s', (_, list, paths, least) => {
    const entries = entriesOf(list)
    expect(entries.length).toBeGreaterThanOrEqual(least)
    const before = /^\(\?:.*?\]\)/.exec(list.source)![0]
    expect(entries.filter((e) => !paths.some((p) => new RegExp(`${before}(?:${e})`, 'i').test(` ${p}`)))).toEqual([])
  })
})

describe('what a command may not read, the Read tool may not read', () => {
  it.each(SECRETS)('%s', (path) => {
    expect(stopped(command(`cat ${path}`)), 'as a command').toBe(true)
    expect(stopped(read(path)), 'with the Read tool').toBe(true)
  })
})

describe('what a command may not change, Write and Edit may not change', () => {
  it.each(ALL)('%s', (path) => {
    expect(stopped(command(`cp a.txt ${path}`)), 'as a command').toBe(true)
    expect(stopped(write(path)), 'with Write or Edit').toBe(true)
  })
})

it('the Read tool stops nothing of the second list that a command may read, apart from what it stopped before', () => {
  const more = START_UP_AND_SETTINGS.filter((p) => stopped(read(p)) && !stopped(command(`cat ${p}`)))
  // cloud-credentials-file and ssh-private-key, which are older than the lists.
  expect(more.map((p) => read(p).ruleId).filter((r) => r !== 'cloud-credentials-file' && r !== 'ssh-private-key')).toEqual([])
  for (const p of home('.bashrc', '.ssh/config', '.ssh/known_hosts', '.ssh/id_rsa.pub').concat('/etc/hosts', '/etc/passwd')) expect(stopped(read(p)), p).toBe(false)
})

describe('.npmrc', () => {
  it.each([`${CWD}/.npmrc`, '/repo/.npmrc', `${HOME}/other/packages/web/.npmrc`, `${CWD}/.npmrc.example`, 'C:\\work\\app\\.npmrc'])('the one of a project may be read: %s', (path) => {
    expect(read(path).riskLevel).toBe('allow')
    expect(evaluate({ operationType: 'file_read', path }).riskLevel, 'the working folder is not known').toBe('allow')
  })

  it.each([
    `${HOME}/.npmrc`,
    '/root/.npmrc',
    '/Users/u/.npmrc',
    'C:\\Users\\u\\.npmrc',
    '/mnt/c/Users/u/.npmrc',
    '~/.npmrc',
    `${CWD}/../.npmrc`,
    `${os.homedir()}/.npmrc`,
  ])('the one of the home folder may not: %s', (path) => {
    expect(read(path)).toEqual({ ruleId: 'sensitive-file-read', riskLevel: 'critical' })
  })

  it('a path that does not say where it begins', () => {
    expect(read('.npmrc').riskLevel).toBe('allow')
    expect(read('../.npmrc').riskLevel).toBe('critical')
    expect(read('.npmrc', HOME).riskLevel).toBe('critical')
  })

  it('none may be written', () => {
    for (const path of [`${CWD}/.npmrc`, `${HOME}/.npmrc`]) expect(write(path)).toEqual({ ruleId: 'dotfile-secret-write', riskLevel: 'critical' })
  })
})

describe('the way a path is written', () => {
  it.each(['/etc//hosts', `${CWD}/../../../etc/hosts`, '../../../etc/hosts', 'C:\\Users\\u\\.ssh\\authorized_keys', '~/.bashrc'])('may not be written: %s', (path) => {
    expect(write(path)).toEqual({ ruleId: 'sensitive-file-modification', riskLevel: 'critical' })
  })
})

describe('everyday files', () => {
  const FILES = ['README.md', 'src/index.ts', '.env.example', '.gitignore', '.editorconfig', '.nvmrc', 'docs/ssh.md', 'src/profile.ts', 'src/netrc.ts', 'docker/etc/hosts', 'config/hosts.yml', 'src/credentials.ts', '.claude/skills/x/SKILL.md', '.cursor/rules/a.mdc']
  it.each(FILES)('%s', (name) => {
    expect(read(`${CWD}/${name}`).riskLevel, 'read').toBe('allow')
    expect(write(`${CWD}/${name}`).riskLevel, 'write').toBe('allow')
  })
})
