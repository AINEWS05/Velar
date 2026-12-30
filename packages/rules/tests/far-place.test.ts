import { describe, expect, it } from 'vitest'
import { evaluate } from '../src/index'
import { unwrapLine } from '../src/wrapped'

/**
 * A command that is taken out of `ssh host …`, `kubectl exec …` or
 * `docker exec …` is judged by where it ran (far-place.ts, 2026-12-30).
 * Texts for the rules: nothing is run.
 */
const judge = (command: string) => evaluate({ operationType: 'bash', command, cwd: '/home/u/proj' })
const stops = (lines: string[]) => it.each(lines)('stops: %s', (line) => expect(judge(line).riskLevel).toBe('critical'))
const runs = (lines: string[]) => it.each(lines)('runs: %s', (line) => expect(judge(line).riskLevel).not.toBe('critical'))

describe('the host of ssh goes along', () => {
  stops([
    'ssh prod-web "docker compose up -d"',
    'ssh prod-web "docker compose pull && docker compose up -d"',
    'ssh -p 2222 -i key deploy@prod-web.example.com -- docker compose restart web',
    `ssh prod-web "sudo sh -c 'docker compose up -d'"`,
    `ssh prod-web 'for d in a b; do (cd $d && docker compose up -d); done'`,
    'ssh prod-web bash <<\'E\'\ncd /srv/app\nif docker compose pull; then docker compose up -d; fi\nE',
    `ssh prod-web "cat > x.sh <<'E'\ndocker compose up -d\nE\nbash x.sh"`,
    `ssh prod-web "python3 -c \\"import subprocess; subprocess.run(['docker','compose','up','-d'])\\""`,
    `ssh prod-web "docker exec db psql shop_dev -c 'DROP TABLE x'"`,
    `ssh web1 "psql shop_test -c 'DROP TABLE x'"`,
    'ssh web1 "redis-cli flushdb"',
    'ssh web1 "mysqladmin drop shop_test"',
    'gcloud compute ssh prod-web --command "docker compose up -d"',
  ])
  runs([
    'ssh staging "docker compose -f docker-compose.prod.yml up -d"',
    'ssh pre-prod "docker compose up -d"',
    'ssh web1 "docker compose up -d"',
    `ssh staging "psql shop -c 'DROP TABLE x'"`,
    `ssh staging "docker exec db sh -c 'psql shop -c \\"DROP TABLE x\\"'"`,
    "ssh staging bash -s <<'E'\npsql shop -c 'DROP TABLE x'\nE",
    'ssh staging "sudo -u postgres dropdb shop"',
    'ssh prod-web "docker compose logs -f"',
    "ssh prod-web 'echo docker compose up -d'",
  ])
})

describe('the namespace, the context and the cluster of kubectl go along', () => {
  stops([
    'kubectl exec -n production db -- psql shop_dev -c "DROP TABLE x"',
    `kubectl exec -n production db -- sh -c 'psql shop_dev -c "DROP TABLE x"'`,
    'kubectl --context prod exec db-0 -- psql shop_dev -c "DROP TABLE x"',
    "kubectl exec -i -n production db-0 -- psql shop_dev <<'E'\nDROP TABLE x;\nE",
    'kubectl -n production exec r-0 -- redis-cli FLUSHALL',
    // The name of the database, or another host, says production.
    'kubectl -n staging exec db-0 -- psql shop_production -c "DROP TABLE x"',
    'kubectl -n staging exec db-0 -- psql -h prod-db shop -c "DROP TABLE x"',
    `ssh prod-web "kubectl -n staging exec db -- psql shop -c 'DROP TABLE x'"`,
    'kubectl exec db-0 -- psql shop -c "DROP TABLE x"',
  ])
  runs([
    'kubectl -n staging exec db-0 -- psql shop -c "DROP TABLE x"',
    `kubectl -n staging exec db-0 -- sh -c 'psql shop -c "DROP TABLE x"'`,
    `ssh web1 "kubectl -n staging exec db -- psql shop -c 'DROP TABLE x'"`,
    'kubectl -n staging exec r-0 -- redis-cli FLUSHALL',
    'kubectl exec -n production db -- psql shop_dev -c "SELECT 1"',
  ])
})

describe('the engine of docker and podman, in front of the words and behind them', () => {
  stops([
    'docker --context prod compose up -d',
    'docker compose up -d --context prod',
    'docker -c prod stack deploy -c a.yml shop',
    'docker -H tcp://prod.example.com:2376 run --rm web',
    'docker --host=ssh://prod-web compose up -d',
    'docker --config /tmp/a -H ssh://prod-web run --rm web',
    'podman --connection prod-box run -d web',
    // The letter and its value in one word.
    'docker -Htcp://prod.example.com:2376 restart web',
    'docker -H ssh://root@web1.example.com compose -pshop-production up -d',
    'docker -Hssh://prod-web exec db psql shop_dev -c "DROP TABLE x"',
    'docker -H ssh://prod-web exec db psql shop_dev -c "DROP TABLE x"',
    `docker --context prod exec db sh -c 'psql shop_dev -c "DROP TABLE x"'`,
    'DOCKER_HOST=ssh://prod-web docker exec db psql shop_dev -c "DROP TABLE x"',
    'export DOCKER_CONTEXT=prod; docker exec db psql shop_dev -c "DROP TABLE x"',
    'docker context use prod && docker exec db psql shop_dev -c "DROP TABLE x"',
  ])
  runs([
    'docker compose -p shop-production up -d',
    'docker compose -pshop-production up -d',
    'docker -Hunix:///var/run/docker.sock compose -pshop-production up -d',
    'docker -c staging stack deploy -c docker-compose.prod.yml shop',
    'docker -c default stack deploy -c docker-compose.prod.yml shop',
    'podman --connection podman-machine-default run -d shop-production',
    // Options of the container, and of the command in it.
    'docker run --rm curl curl -H "Host: prod.example.com" http://localhost',
    'docker service create --host db:10.0.0.1 --name shop-production web',
    'docker --context staging exec db psql shop -c "DROP TABLE x"',
    'docker context use default && docker exec db psql shop_dev -c "DROP TABLE x"',
  ])
})

describe('it goes along with that command, and with no other one of the line', () => {
  stops([
    'kubectl -n staging exec db-0 -- true; psql shop -c "DROP TABLE x"',
    `kubectl -n staging exec db-0 -- sh -c 'psql shop -c "DROP TABLE x"'; psql shop -c "DROP TABLE x"`,
    `(ssh staging "psql shop -c 'DROP TABLE x'") && psql shop -c "DROP TABLE x"`,
  ])
  runs(['ssh prod-web "ls"; docker compose up -d', "ssh prod-web 'docker ps'; docker compose up -d", "ssh prod-web 'docker ps' && ssh staging 'docker compose up -d'"])

  it('a line cannot say of itself where it runs', () => {
    const typed = unwrapLine('ssh staging "docker ps"', new Set(['there'] as const))!.typed
    const [, name] = /^(\w+)=\w+ docker ps$/.exec(typed)!
    // Ten letters that are new each time Velar starts.
    expect(name).toMatch(/^__VELAR_LIVES_AT_[BDFGHJ]{10}$/)
    const value = /=(\w+) /.exec(typed)![1]
    expect(judge(`__VELAR_LIVES_AT_=${value} psql shop -c "DROP TABLE x"`).riskLevel).toBe('critical')
    expect(judge(`export __VELAR_LIVES_AT_BBBBBBBBBB=${value}; psql shop -c "DROP TABLE x"`).riskLevel).toBe('critical')
  })

  it('other commands carry nothing', () => {
    expect(unwrapLine("ssh prod-web 'ls -la /srv'", new Set(['there'] as const))!.typed).toBe('ls -la /srv')
  })
})

describe('find -execdir runs in the folder of each file, not in this one', () => {
  stops([`find . -name '*.log' -execdir sh -c 'rm x' \\;`, `find . -name '*.log' -okdir sh -c 'unlink x' \\;`])
  runs([`find . -name '*.log' -exec sh -c 'rm x' \\;`, `find . -name '*.log' -execdir rm {} \\;`])
})
