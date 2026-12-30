import { describe, expect, it } from 'vitest'
import { evaluate } from '../src/index'

/**
 * Where three parts of 0.8.0 meet (2026-12-30): the line is written in its
 * plainest form and wrappers are taken off (plain-line.ts, wrapped.ts), while
 * other rules ask on which machine a command runs (data-loss.ts,
 * release-tools.ts) and what is typed into a terminal (typed-lines.ts). Each
 * part passed its own tests; these lines went wrong only with all of them.
 * Every line is only judged, never run.
 */
const judge = (command: string) => evaluate({ operationType: 'bash', command, cwd: '/home/u/proj', shellDialect: 'bash' })

describe("docker's own options, before and behind its words", () => {
  it.each([
    'docker -c prod compose up -d',
    'docker --context=prod compose up -d',
    'docker -H tcp://prod.example.com:2376 compose -f a.yml up -d',
    'docker -c prod stack deploy -c a.yml shop',
    'docker -c prod run -d shop/web',
    'docker --config /tmp/a -c prod run --rm shop/web',
    'docker -D --context prod restart web',
  ])('stopped: %s', (command) => {
    expect(judge(command)).toEqual({ ruleId: 'deploy-to-production', riskLevel: 'critical' })
  })

  it.each([
    'docker -c dev compose up -d',
    'docker compose -f docker-compose.prod.yml up -d',
    // `-c` behind these words is a file, and a share of the processor.
    'docker stack deploy -c production.yml shop',
    'docker run -c 512 --rm shop/web',
    // What the program in the image is given names no engine.
    'docker run --rm mysql:8 mysql --host prod.example.com -e "SELECT 1"',
    'docker run --rm shop/cli --context prod status',
  ])('goes through: %s', (command) => {
    expect(judge(command).riskLevel).not.toBe('critical')
  })
})

describe('which machine it is, with the wrapper taken off', () => {
  it.each([
    [`ssh prod-web "psql shop_dev -c 'DROP TABLE x'"`, 'prod-db-drop'],
    ['kubectl -n production exec db-0 -- psql shop_dev -c "DROP TABLE x"', 'prod-db-drop'],
    ['kubectl -n production exec db-0 -- psql shop_test -c "TRUNCATE users"', 'prod-db-truncate'],
    ['ssh prod-web "docker compose up -d"', 'deploy-to-production'],
    // The machine says staging, and the command production.
    [`ssh staging-web "psql -h prod-db.example.com shop -c 'DROP TABLE x'"`, 'prod-db-drop'],
    ['kubectl -n staging exec db-0 -- psql shop_production -c "DROP TABLE x"', 'prod-db-drop'],
    // Neither says anything.
    [`ssh web1.example.com "psql shop -c 'DROP TABLE x'"`, 'prod-db-drop'],
  ])('stopped: %s', (command, ruleId) => {
    expect(judge(command)).toEqual({ ruleId, riskLevel: 'critical' })
  })

  it.each([
    'kubectl -n staging exec db-0 -- psql shop -c "DROP TABLE x"',
    'kubectl exec -n staging db-0 -- psql shop -c "TRUNCATE users"',
    `ssh staging-db "psql shop -c 'DROP TABLE x'"`,
    'ssh staging-web "docker compose up -d"',
  ])('goes through: %s', (command) => {
    expect(judge(command).riskLevel).not.toBe('critical')
  })

  it('only the database is meant by that', () => {
    expect(judge('kubectl -n staging exec db-0 -- aws rds delete-db-instance --db-instance-identifier shop').riskLevel).toBe('critical')
  })
})

describe('what is not the same as the typed command', () => {
  it.each([
    "find . -name '*.log' -execdir sh -c 'rm x' \\;",
    "tmux send-keys -t 0 'velar policy trust\\n'",
    "tmux send-keys -t 0 'velar policy trust' Enter",
  ])('stopped: %s', (command) => {
    expect(judge(command).riskLevel).toBe('critical')
  })

  it.each(["tmux send-keys -t 0 'npm test' Enter", "find . -name '*.log' -exec sh -c 'wc -l x' \\;"])('goes through: %s', (command) => {
    expect(judge(command).riskLevel).not.toBe('critical')
  })
})
