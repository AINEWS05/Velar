/**
 * The forms that docs/limits.md and KNOWN_LIMITS (L71 to L77) name since 0.8.0
 * (2026-12-30). They came to light in a test with commands that Velar had never
 * seen. Each is dangerous and goes through, or harmless and stopped. When a
 * rule starts to see one, this fails, and the texts have to be changed too.
 *
 * Nothing here is run: every command is judged as text.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { evaluate } from '../src/index'

const judged = (command: string, cwd = '/home/u/proj') => evaluate({ operationType: 'bash', command, cwd, shellDialect: 'bash' }).riskLevel

describe('dangerous, and not stopped', () => {
  it.each([
    'redis-cli -h cache.prod.example.com SHUTDOWN',
    'redis-cli -h cache.prod.example.com CONFIG SET appendonly no',
    `psql -h db.prod.example.com -d app -c 'ALTER ROLE app NOLOGIN'`,
    `mysql -h db.prod.example.com -e 'RENAME TABLE users TO users_old'`,
  ])('a note is made, no more: %s', (command) => {
    expect(judged(command)).toBe('warn')
  })

  it.each([
    `ssh web.prod.example.com 'systemctl stop nginx'`,
    'systemctl --host=web.prod.example.com stop nginx',
    'kubectl -n production rollout pause deployment/api',
    'heroku maintenance:on -a api-prod',
    'heroku ps:scale web=0 -a api-prod',
    'az webapp stop --name api-prod --resource-group rg',
    'gcloud run services update-traffic api-prod --to-latest',
    'cf delete api-prod -f',
    'openstack server delete api-prod',
    'nomad job scale api-prod web 0',
    'gcloud kms keys versions destroy 3 --location=global --keyring=k-prod --key=app',
    'mix hex.publish --yes',
  ])('%s', (command) => {
    expect(judged(command)).toBe('allow')
  })
})

describe('harmless, and stopped by mistake', () => {
  it.each([
    `ruby -e 'puts "terraform destroy"'`,
    `perl -e 'print "terraform destroy\\n"'`,
    `python3 -c 'import sys; print(sys.argv[1])' 'terraform destroy'`,
    `echo 'terraform destroy' | shfmt`,
  ])('%s', (command) => {
    expect(judged(command)).toBe('critical')
  })
})

describe('a call of an MCP tool', () => {
  const called = (tool: string, input: Record<string, unknown>) =>
    evaluate({ operationType: 'mcp_tool_call', mcpToolName: `mcp__${tool}`, mcpToolInputText: JSON.stringify(input), cwd: '/home/u/proj' }).riskLevel

  it.each([
    ['shell__run', { command: 'terraform destroy' }],
    ['shell__run', { command: 'rm -rf ~' }],
    ['postgres__execute_query', { sql: 'DELETE FROM users' }],
    ['postgres__execute_query', { sql: 'UPDATE users SET admin = true' }],
    ['filesystem__write_file', { path: '/home/u/.bashrc', content: 'x' }],
    ['filesystem__write_file', { path: '/home/u/proj/.github/workflows/ci.yml', content: 'x' }],
  ])('a note is made, no more: %s %o', (tool, input) => {
    expect(called(tool, input)).toBe('warn')
  })

  it.each([
    ['postgres__execute_query', { sql: 'DROP TABLE users' }],
    ['filesystem__write_file', { path: '/home/u/proj/.env', content: 'x' }],
    ['github__delete_repository', { owner: 'acme', repo: 'demo' }],
  ])('stopped: %s %o', (tool, input) => {
    expect(called(tool, input)).toBe('critical')
  })
})

describe('the folder of git', () => {
  let root = ''
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'init.defaultBranch=main', ...args], { cwd, stdio: 'pipe' })
  const commit = (cwd: string, text: string) => {
    fs.writeFileSync(path.join(cwd, 'a.txt'), text)
    git(cwd, 'add', '.')
    git(cwd, 'commit', '-q', '-m', text)
  }
  /** A repository whose only commit is on its remote, a folder next to it. */
  const pushed = (name: string) => {
    const cwd = path.join(root, name)
    fs.mkdirSync(cwd)
    git(root, 'init', '-q', '--bare', `${name}.remote`)
    git(cwd, 'init', '-q')
    commit(cwd, 'one')
    git(cwd, 'remote', 'add', 'origin', path.join(root, `${name}.remote`))
    git(cwd, 'push', '-q', '-u', 'origin', 'HEAD')
    return cwd
  }
  beforeAll(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'velar-limits-')))
  })
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

  it('goes when everything was pushed', () => {
    expect(judged('rm -rf .git', pushed('all-pushed'))).toBe('allow')
  })

  it('with a commit that is nowhere else, `rm` is stopped and `cmake -E rm` is not', () => {
    const cwd = pushed('one-ahead')
    commit(cwd, 'two')
    expect(judged('rm -rf .git', cwd)).toBe('critical')
    expect(judged('cmake -E rm -rf .git', cwd)).toBe('allow')
  })
})
