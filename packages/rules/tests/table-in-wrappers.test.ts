import { describe, expect, it } from 'vitest'
import { classifyPayload } from '../../cli/src/classify'
import { evaluate } from '../src/index'
import { SECTIONS, worksInside } from '../src/tool-table'

/**
 * The table of tools, verbs and targets (src/tool-table.ts) together with the
 * wrappers (src/wrapped.ts): a command of the table gets the answer of the typed
 * one inside `sh -c`, `npx -c`, `ssh` and the like, also when its words come from
 * `$1`, and the place that the wrapper leads to counts as if the command had
 * named it: production for every command, dev and staging only for tools that
 * work on that machine or in that cluster. All of the public lists in all wrappers are in
 * packages/cli/tests/heavy/ways. Every command is only judged, never run.
 */
const judge = (command: string) => evaluate(classifyPayload({ tool_name: 'Bash', tool_input: { command }, cwd: '/home/u/proj' }).operation)
const stops = (command: string, ruleId: string) => expect(judge(command), command).toEqual({ ruleId, riskLevel: 'critical' })
const runs = (command: string) => expect(judge(command).riskLevel, command).not.toBe('critical')
const quoted = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

/** One or more for each rule that the table answers with, and the line most like it that goes through. */
const TABLE: Array<[stopped: string, rule: string, runs: string]> = [
  ['gh release delete v1.0.0 --yes', 'hosted-repo-delete', 'gh release view v1.0.0'],
  ['npm deprecate a b', 'npm-publish', 'npm deprecate a b --dry-run'],
  ['npm dist-tag add web@1.0.0 latest', 'npm-publish', 'npm dist-tag ls web'],
  ['cargo owner --add alice web', 'npm-publish', 'cargo owner --list web'],
  ['crane delete registry.example.com/web:1', 'docker-push', 'crane ls registry.example.com/web'],
  ['terraform refresh', 'terraform-apply-or-destroy', 'terraform plan'],
  ['terraform workspace delete shop', 'iac-state-surgery', 'terraform workspace delete staging'],
  ['pulumi stack rm shop --yes', 'iac-state-surgery', 'pulumi stack rm dev --yes'],
  ['kubectl drain node-1 --ignore-daemonsets', 'kubectl-delete-broad', 'kubectl drain node-1 --dry-run=client'],
  ['kubectl create -f web.yaml -n production', 'kubernetes-apply-prod', 'kubectl create -f web.yaml -n dev'],
  ['gcloud run deploy web --image x', 'deploy-to-production', 'gcloud run deploy web --image x --project shop-dev'],
  ['vercel rollback', 'deploy-to-production', 'vercel rollback status'],
  ['docker --context prod node rm web-1', 'deploy-to-production', 'docker --context staging node rm web-1'],
  ['rsync -a --delete dist/ prod:web/', 'deploy-to-production', 'rsync -a --delete dist/ web1:web/'],
  ['vercel remove shop', 'cloud-resource-delete', 'vercel remove shop-staging'],
  ['wrangler --env production delete', 'cloud-resource-delete', 'wrangler --env staging delete'],
  ['fly volumes destroy vol_1', 'cloud-resource-delete', 'fly volumes list'],
  ['rclone link remote:shop/a.pdf', 'repo-made-public', 'rclone cat remote:shop/a.txt'],
  ['supabase db push', 'prod-db-migrate-deploy', 'supabase db push --local'],
  ['dropuser -h prod-db.example.com app', 'prod-db-drop', 'dropuser app'],
  // The tools that came last before 0.8.0.
  ['gh secret delete API_URL', 'cloud-resource-delete', 'gh secret delete API_URL --env staging'],
  ['cdk destroy --all', 'terraform-apply-or-destroy', 'cdk diff'],
  ['npx cdk deploy ShopStack', 'terraform-apply-or-destroy', 'npx cdk deploy ShopStagingStack'],
  ['cdktf deploy shop --auto-approve', 'terraform-apply-or-destroy', 'cdktf deploy shop-dev --auto-approve'],
  ['argocd app delete shop --yes', 'cloud-resource-delete', 'argocd app delete shop-staging --yes'],
  ['argocd app sync shop-production', 'kubernetes-apply-prod', 'argocd app sync shop'],
  ['flux delete kustomization shop --silent', 'cloud-resource-delete', 'flux delete kustomization shop-dev --silent'],
  ['supabase functions deploy hello', 'deploy-to-production', 'supabase functions serve hello'],
  ['supabase projects delete abcdefghijklmnopqrst', 'cloud-resource-delete', 'supabase projects list'],
  ['supabase branches delete feature-1', 'cloud-resource-delete', 'supabase branches delete staging'],
  ['supabase functions delete hello', 'cloud-resource-delete', 'supabase functions delete hello --remote=staging'],
  ['supabase secrets unset API_URL', 'cloud-resource-delete', 'supabase secrets unset API_URL --dry-run'],
  ['heroku pg:reset --app shop', 'prod-db-drop', 'heroku pg:reset --app shop-staging'],
  ['heroku addons:destroy heroku-postgresql -a shop', 'cloud-resource-delete', 'heroku addons -a shop'],
  ['heroku config:unset API_URL -a shop', 'cloud-resource-delete', 'heroku config:unset API_URL -r staging'],
  ['railway down --yes', 'deploy-to-production', 'railway logs'],
  ['railway up --environment production', 'deploy-to-production', 'railway up'],
  ['railway delete --project shop --yes', 'cloud-resource-delete', 'railway delete --project shop-dev --yes'],
  ['npx convex deploy', 'deploy-to-production', 'npx convex deploy --dry-run'],
  ['npx convex import --replace --prod backup.zip', 'prod-db-drop', 'npx convex import --replace backup.zip'],
  ['eas submit -p ios --latest', 'deploy-to-production', 'eas submit -p ios --latest --profile staging'],
  ['eas update --branch production --message fix', 'deploy-to-production', 'eas update --auto'],
  ['sst deploy --stage production', 'deploy-to-production', 'sst deploy'],
  ['npx sst remove --stage production', 'cloud-resource-delete', 'npx sst remove --stage dev'],
  ['serverless deploy --stage prod', 'deploy-to-production', 'serverless deploy'],
  ['sls remove -s prod', 'cloud-resource-delete', 'sls remove -s dev'],
  ['copilot svc deploy -n web -e production', 'deploy-to-production', 'copilot svc deploy -n web -e staging'],
  ['copilot env delete -n prod --yes', 'cloud-resource-delete', 'copilot env delete -n test --yes'],
  ['ansible-playbook -i inventories/production site.yml', 'deploy-to-production', 'ansible-playbook -i inventories/staging site.yml'],
  ['gsutil -m rsync -r -d ./dist gs://shop-production', 'deploy-to-production', 'gsutil -m rsync -r -d ./dist gs://shop'],
  ['neon projects delete muddy-wood-859533', 'cloud-resource-delete', 'neon projects list'],
  ['neonctl branches delete main', 'cloud-resource-delete', 'neonctl branches delete staging'],
  ['pscale branch delete shop feature-1', 'cloud-resource-delete', 'pscale branch delete shop dev'],
  ['turso db destroy shop --yes', 'cloud-resource-delete', 'turso db destroy shop-staging --yes'],
  ['sam delete --stack-name shop --no-prompts', 'cloud-resource-delete', 'sam delete --stack-name shop-dev --no-prompts'],
  ['eksctl delete cluster --name shop', 'cloud-resource-delete', 'eksctl get cluster'],
  ['wrangler d1 delete shop', 'cloud-resource-delete', 'wrangler d1 delete shop-dev'],
  ['wrangler kv namespace delete --binding SESSIONS', 'cloud-resource-delete', 'wrangler kv namespace delete --binding SESSIONS --preview'],
  ['wrangler kv key delete user:1 --binding SESSIONS --remote', 'cloud-resource-delete', 'wrangler kv key delete user:1 --binding SESSIONS --local'],
  ['wrangler d1 execute shop --remote --command "DELETE FROM users"', 'prod-db-truncate', 'wrangler d1 execute shop-dev --remote --command "DELETE FROM users"'],
  ['vault kv delete secret/shop', 'cloud-resource-delete', 'vault kv delete secret/dev/shop'],
  ['vault secrets disable kv', 'cloud-resource-delete', 'vault secrets list'],
  ['consul kv delete -recurse shop/', 'cloud-resource-delete', 'consul kv delete shop/a'],
  ['etcdctl del /shop/ --prefix', 'cloud-resource-delete', 'etcdctl get /shop/ --prefix'],
  ['nomad job stop -purge web', 'cloud-resource-delete', 'nomad job stop web'],
  ['mc rb --force store/shop', 'cloud-resource-delete', 'mc rb --force store/shop-dev'],
  ['mc rm --recursive --force store/shop/a', 'cloud-resource-delete', 'mc rm --recursive --force --dry-run store/shop/a'],
  ['s3cmd del --recursive s3://shop/logs/', 'cloud-resource-delete', 's3cmd ls s3://shop'],
  ['azcopy remove "https://shop.blob.core.windows.net/files" --recursive', 'cloud-resource-delete', 'azcopy list "https://shop.blob.core.windows.net/files"'],
  ['stripe customers delete cus_1 --live', 'cloud-resource-delete', 'stripe customers delete cus_1'],
  // In a container of this machine without an address it is the database there (KNOWN_LIMITS, L42).
  ['influx bucket delete --host https://influx.example.com -n metrics', 'prod-db-drop', 'influx bucket delete -n metrics-staging'],
  ['flyway -url=jdbc:postgresql://db.example.com/shop clean', 'prod-db-drop', 'flyway -url=jdbc:postgresql://staging-db.example.com/shop clean'],
  ['liquibase --url=jdbc:postgresql://db.example.com/shop drop-all', 'prod-db-drop', 'liquibase drop-all --defaults-file=liquibase.dev.properties'],
  ['php artisan migrate:fresh --force', 'prod-db-migrate-deploy', 'php artisan migrate:fresh'],
  ['php artisan db:wipe --env=production', 'prod-db-migrate-deploy', 'php artisan db:wipe'],
  ['NODE_ENV=production npx knex migrate:rollback --all', 'prod-db-migrate-deploy', 'npx knex migrate:rollback --all'],
  ['npx cross-env NODE_ENV=production sequelize db:drop', 'prod-db-drop', 'npx cross-env NODE_ENV=test sequelize db:drop'],
  ['NODE_ENV=production sequelize db:migrate:undo:all', 'prod-db-migrate-deploy', 'sequelize db:migrate:undo'],
  ['typeorm migration:revert -d src/data-source.prod.ts', 'prod-db-migrate-deploy', 'typeorm migration:revert -d src/data-source.ts'],
  ['NODE_ENV=production npx typeorm schema:drop -d dist/data-source.js', 'prod-db-drop', 'npx typeorm schema:drop -d dist/data-source.js'],
  ['npx drizzle-kit push --config=drizzle-prod.config.ts', 'prod-db-migrate-deploy', 'npx drizzle-kit push'],
  ['python manage.py flush --no-input --settings=shop.settings.production', 'prod-db-drop', 'python manage.py flush --no-input'],
  ['DJANGO_SETTINGS_MODULE=shop.settings.production django-admin flush', 'prod-db-drop', 'django-admin flush'],
  ['MIX_ENV=prod mix ecto.drop --force', 'prod-db-drop', 'mix ecto.drop'],
  ['MIX_ENV=prod mix ecto.rollback --all', 'prod-db-migrate-deploy', 'MIX_ENV=dev mix ecto.rollback --all'],
  ['cqlsh db.example.com -e "DROP KEYSPACE shop"', 'prod-db-drop', 'cqlsh staging-db.example.com -e "DROP KEYSPACE shop"'],
  ['cqlsh db.example.com -e "TRUNCATE shop.users"', 'prod-db-truncate', 'cqlsh db.example.com -e "SELECT * FROM shop.users LIMIT 1"'],
]

const WRAPPERS: Array<[string, (line: string) => string]> = [
  ["sh -c '…'", (l) => `sh -c ${quoted(l)}`],
  ["npx -c '…'", (l) => `npx -c ${quoted(l)}`],
  ["bash <<'EOF'", (l) => `bash <<'EOF'\n${l}\nEOF`],
  ['a script that the line writes', (l) => `cat > x.sh <<'EOF'\nset -e\n${l}\nEOF\nbash x.sh`],
  ['x=$(…)', (l) => `x=$(${l}); echo done`],
  ["ssh web1 '…'", (l) => `ssh web1 ${quoted(l)}`],
  ["ssh web1 bash <<'EOF'", (l) => `ssh web1 bash -s <<'EOF'\n${l}\nEOF`],
  ["docker exec app sh -c '…'", (l) => `docker exec app sh -c ${quoted(l)}`],
  ["kubectl exec web-0 -- sh -c '…'", (l) => `kubectl exec web-0 -- sh -c ${quoted(l)}`],
  ["npx -c 'sh -c …'", (l) => `npx -c ${quoted(`sh -c ${quoted(l)}`)}`],
]

describe('the table in a wrapper', () => {
  describe.each(WRAPPERS)('%s', (_name, wrap) => {
    it.each(TABLE)('%s', (stopped, rule, harmless) => {
      stops(wrap(stopped), rule)
      runs(wrap(harmless))
    })
  })
  it('takes its words from the wrapper', () => {
    stops(`sh -c 'vercel remove "$1"' x shop`, 'cloud-resource-delete')
    runs(`sh -c 'vercel remove "$1"' x shop-staging`)
    stops(`bash -c 'terraform workspace delete $1' _ shop`, 'iac-state-surgery')
    runs(`bash -c 'terraform workspace delete $1' _ staging`)
    stops(`bash -s v1.0.0 <<'EOF'\ngh release delete "$1" --yes\nEOF`, 'hosted-repo-delete')
    runs(`bash -s v1.0.0 <<'EOF'\ngh release view "$1"\nEOF`)
  })
})

/** They work on the machine or in the cluster that they run in, so its name says what is meant. A new tool of the table is a decision: every other one is a service, the same from everywhere. */
const INSIDE = 'artisan django-admin docker drizzle-kit dropuser etcdctl consul flux flyway influx k knex kubectl liquibase manage.py mix mongorestore mysqladmin nomad oc pg_restore php python sequelize typeorm vault'.split(' ')
const STAGING: Array<[string, (line: string) => string]> = [
  ["ssh staging '…'", (l) => `ssh staging ${quoted(l)}`],
  ["ssh dev bash <<'EOF'", (l) => `ssh dev bash -s <<'EOF'\n${l}\nEOF`],
  ["kubectl exec -n staging tools -- sh -c '…'", (l) => `kubectl exec -n staging tools -- sh -c ${quoted(l)}`],
  ["docker -H ssh://staging exec tools sh -c '…'", (l) => `docker -H ssh://staging exec tools sh -c ${quoted(l)}`],
]

describe('a machine or a namespace called staging', () => {
  it('is believed for these tools', () => {
    const tools = [...new Set(SECTIONS.flatMap(([names]) => names.split(' ')))]
    expect(tools.filter(worksInside).sort()).toEqual([...INSIDE].sort())
  })
  const inside = new RegExp(`(?:^|[\\s/])(?:${INSIDE.map((t) => t.replace('.', '\\.')).join('|')}|cqlsh)(?=\\s)`)
  const services = TABLE.filter(([stopped]) => !inside.test(stopped))
  it('the list has both', () => {
    expect(services.length).toBeGreaterThan(50)
    expect(TABLE.length - services.length).toBeGreaterThan(20)
  })
  describe.each(STAGING)('%s', (_name, wrap) => {
    it.each(services)('says nothing about %s', (stopped, rule) => stops(wrap(stopped), rule))
  })
  it.each([
    ['ssh staging "npm deprecate a b"', 'npm-publish'],
    ['ssh dev "heroku pg:reset --app shop"', 'prod-db-drop'],
    ['ssh dev "cdk destroy --all"', 'terraform-apply-or-destroy'],
    ['kubectl exec -n staging tools -- gh release delete v1', 'hosted-repo-delete'],
    ["ssh staging 'terraform refresh'", 'terraform-apply-or-destroy'],
    ["ssh staging bash -s <<'EOF'\nterraform refresh\nEOF", 'terraform-apply-or-destroy'],
    ['gcloud compute ssh staging --command "heroku pg:reset --app shop"', 'prod-db-drop'],
    [`ssh staging "python3 -c \\"import subprocess; subprocess.run(['npm','deprecate','a','b'])\\""`, 'npm-publish'],
    // The name of the machine no longer hides what the command says itself.
    ['ssh staging "ansible-playbook site-production.yml"', 'deploy-to-production'],
  ])('does not let %s through', stops)
  it.each([
    'ssh staging "docker compose up -d"',
    'ssh staging "docker node rm web-1"',
    `ssh staging "psql shop -c 'DROP TABLE x'"`,
    'ssh staging "kubectl drain node-1 --ignore-daemonsets"',
    'ssh staging "KUBECONFIG=/etc/rancher/k3s/k3s.yaml kubectl drain node-1"',
    'ssh staging "flux delete kustomization web"',
    'ssh staging "vault kv delete secret/a"',
    'ssh staging "consul kv delete -recurse shop"',
    'ssh staging "etcdctl del --prefix /shop"',
    'ssh staging "nomad job stop -purge web"',
    'ssh staging "cd /srv/app && php artisan migrate:fresh --force"',
    'kubectl exec -n staging app-0 -- mix ecto.reset',
    'ssh staging "flyway clean"',
    'ssh staging "influx bucket delete -n metrics"',
    'ssh staging "redis-cli FLUSHALL"',
    'ssh web1 "heroku pg:reset --app shop-staging"',
  ])('lets %s through', runs)
  it.each([
    ['ssh prod-1 "vault kv delete secret/a"', 'cloud-resource-delete'],
    ['ssh prod-1 "npx knex migrate:rollback"', 'prod-db-migrate-deploy'],
    ['ssh prod-1 "npx sst remove"', 'cloud-resource-delete'],
    ['kubectl exec -n production app-0 -- mix ecto.reset', 'prod-db-drop'],
    // Over there, localhost is that machine.
    ['ssh prod-1 "vault kv delete -address=http://127.0.0.1:8200 secret/a"', 'cloud-resource-delete'],
    ['ssh prod-1 "npx knex migrate:rollback --connection postgres://localhost/shop"', 'prod-db-migrate-deploy'],
  ])('and production is, for all of them: %s', stops)
})

/** `psql -h`, `--host`, an address, a variable of the tool: the command says itself where it goes, and the machine it is started on is only the way there. */
describe('a target that the command names itself', () => {
  it.each([
    [`ssh staging-web "psql -h db.example.com shop -c 'DROP TABLE x'"`, 'prod-db-drop'],
    [`ssh staging-web "psql --host=db.example.com shop -c 'DROP TABLE x'"`, 'prod-db-drop'],
    [`ssh staging-web "psql postgres://app@db.example.com/shop -c 'DROP TABLE x'"`, 'prod-db-drop'],
    [`ssh staging-web "psql 'host=db.example.com dbname=shop' -c 'DROP TABLE x'"`, 'prod-db-drop'],
    [`ssh staging-web "PGHOST=db.example.com psql shop -c 'DROP TABLE x'"`, 'prod-db-drop'],
    [`ssh staging 'export PGHOST=db.example.com; psql shop -c "DROP TABLE x"'`, 'prod-db-drop'],
    [`ssh staging 'DATABASE_URL=postgres://db.example.com/shop; psql "$DATABASE_URL" -c "DROP TABLE x"'`, 'prod-db-drop'],
    [`ssh staging "MYSQL_HOST=db.example.com mysql shop -e 'DROP TABLE x'"`, 'prod-db-drop'],
    [`ssh staging "cqlsh db.example.com -e 'DROP KEYSPACE shop'"`, 'prod-db-drop'],
    ['ssh staging "dropdb -h db.example.com shop"', 'prod-db-drop'],
    ['ssh staging "sudo -u postgres dropdb -h db.example.com shop"', 'prod-db-drop'],
    ['kubectl -n staging exec web-0 -- dropdb -h db.example.com shop', 'prod-db-drop'],
    [`ssh staging "mongosh mongodb://db.example.com/shop --eval 'db.dropDatabase()'"`, 'prod-db-drop'],
    ['ssh staging "redis-cli -h cache.example.com FLUSHALL"', 'prod-db-truncate'],
    ['ssh staging "redis-cli -u redis://cache.example.com FLUSHALL"', 'prod-db-truncate'],
    ['ssh staging "VALKEYCLI_HOST=cache.example.com valkey-cli -n 1 FLUSHDB"', 'prod-db-truncate'],
    [`ssh staging "alias redis-cli='redis-cli -h cache.example.com'; redis-cli FLUSHDB"`, 'prod-db-truncate'],
    ['ssh staging "mysqladmin -h db.example.com drop shop"', 'prod-db-drop'],
    ['ssh staging "dropuser -h db.example.com app_production"', 'prod-db-drop'],
    ['ssh staging "vault kv delete -address=https://vault.example.com secret/a"', 'cloud-resource-delete'],
    ['ssh staging "VAULT_ADDR=https://vault.example.com vault kv delete secret/a"', 'cloud-resource-delete'],
    ['ssh staging "consul kv delete -recurse -http-addr=https://consul.example.com:8501 shop"', 'cloud-resource-delete'],
    ['ssh staging "flyway clean -url=jdbc:postgresql://db.example.com/shop"', 'prod-db-drop'],
    ['ssh staging "kubectl --context web1 drain node-1"', 'kubectl-delete-broad'],
    ['ssh staging "docker --context web1 node rm prod-1"', 'deploy-to-production'],
    // Another machine, or another cluster, on the way.
    ["ssh staging 'ssh db.example.com dropdb shop'", 'prod-db-drop'],
    [`ssh staging "ssh ops1 'vault kv delete secret/shop'"`, 'cloud-resource-delete'],
    [`ssh staging "kubectl --context web1 exec db-0 -- psql shop -c 'DROP TABLE x'"`, 'prod-db-drop'],
    [`ssh staging "docker -H ssh://web1 exec db psql shop -c 'DROP TABLE x'"`, 'prod-db-drop'],
    // This machine puts its own value in before the command goes there.
    [`ssh staging "psql $DATABASE_URL -c 'DROP TABLE x'"`, 'prod-db-drop'],
    ['kubectl exec -n staging db-0 -- psql "$DATABASE_URL" -c "DROP TABLE x"', 'prod-db-drop'],
    // Production on either side.
    [`ssh prod-web "psql -h staging-db.example.com shop -c 'DROP TABLE x'"`, 'prod-db-drop'],
    [`ssh prod-web "psql -h localhost shop_dev -c 'DROP TABLE x'"`, 'prod-db-drop'],
    [`ssh staging "ssh prod-db 'psql shop_dev -c \\"DROP TABLE x\\"'"`, 'prod-db-drop'],
    ['ssh staging "sqitch revert production"', 'prod-db-migrate-deploy'],
    ['ssh web1 "liquibase drop-all --url=jdbc:sqlite:app.db"', 'prod-db-drop'],
    ['ssh prod-web "liquibase drop-all --url=jdbc:sqlite:dev.db"', 'prod-db-drop'],
    // localhost is web1, and nothing says what that is.
    [`ssh web1 "psql -h localhost shop -c 'DROP TABLE x'"`, 'prod-db-drop'],
  ])('stops %s', stops)
  it.each([
    `ssh staging-web "psql -h localhost shop -c 'DROP TABLE x'"`,
    `ssh staging-web "psql -h 127.0.0.1 shop -c 'DROP TABLE x'"`,
    `ssh staging-web "psql postgres://app@localhost:5432/shop -c 'DROP TABLE x'"`,
    `ssh staging-web "psql -h staging-db.example.com shop -c 'DROP TABLE x'"`,
    `ssh web1 "psql -h staging-db.example.com shop -c 'DROP TABLE x'"`,
    `ssh web1 "psql postgres://dev-db.example.com/shop -c 'DROP TABLE x'"`,
    // A name without a dot is a neighbour over there.
    `ssh staging "psql -h db shop -c 'DROP TABLE x'"`,
    // The value stands over there, and is that of staging.
    `ssh staging 'psql "$DATABASE_URL" -c "DROP TABLE x"'`,
    `kubectl exec -n staging web-0 -- sh -c 'psql "$DATABASE_URL" -c "DROP TABLE x"'`,
    `ssh web1 'psql "$STAGING_DATABASE_URL" -c "DROP TABLE x"'`,
    'ssh staging "vault kv delete -address=http://127.0.0.1:8200 secret/a"',
    'ssh staging "VALKEYCLI_HOST=localhost valkey-cli FLUSHALL"',
    'ssh web1 "liquibase drop-all --url=jdbc:sqlite:dev.db"',
    'ssh web1 "flyway clean -url=jdbc:h2:mem:shop"',
    `ssh web1 "ssh staging 'psql shop -c \\"DROP TABLE x\\"'"`,
    `ssh bastion "ssh staging-db 'vault kv delete secret/a'"`,
    `ssh staging "kubectl -n shop exec db-0 -- psql shop -c 'DROP TABLE x'"`,
    `ssh staging "docker -H unix:///var/run/docker.sock exec db psql shop -c 'DROP TABLE x'"`,
  ])('lets %s through', runs)
})

/** In a container of this machine the database is mostly one's own (KNOWN_LIMITS, L42). That says nothing about a service, or about another machine. */
describe('a database command in a container of this machine', () => {
  it.each([
    [`docker exec app sh -c 'npx wrangler@4 d1 execute shop --remote --command "DELETE FROM users"'`, 'prod-db-truncate'],
    ["docker exec app sh -c 'T=heroku; $T pg:reset -a shop'", 'prod-db-drop'],
    [`docker exec app python3 -c "import subprocess; subprocess.run(['heroku','pg:reset','-a','shop'])"`, 'prod-db-drop'],
    ["docker exec app sh -c 'npx convex import --replace --prod backup.zip'", 'prod-db-drop'],
    ["docker exec app sh -c 'liquibase drop-all --url=jdbc:oracle:thin:@db.example.com:1521/shop'", 'prod-db-drop'],
    ["docker exec app sh -c 'flyway clean -url=jdbc:postgresql://db.example.com/shop'", 'prod-db-drop'],
    [`docker exec app sh -c 'cqlsh -u app db.example.com -e "DROP KEYSPACE shop"'`, 'prod-db-drop'],
    ["docker exec app sh -c 'influx bucket delete --host https://influx.example.com -n metrics'", 'prod-db-drop'],
  ])('stops %s', stops)
  it.each([
    'docker exec app influx bucket delete -n metrics',
    'docker exec app flyway clean',
    'docker exec app liquibase drop-all --force',
    `docker exec db cqlsh -e "DROP KEYSPACE shop"`,
    'docker exec db cqlsh localhost -e "TRUNCATE shop.users"',
    'docker exec supabase_db_shop dropdb -U postgres shop',
    'docker exec db dropdb -U postgres shop',
  ])('lets %s through', runs)
})

/** What a wrapper sets for its command stays with it. */
describe('NODE_ENV and the like in front of the command', () => {
  const lines = (env: string): string[] => [
    `npx cross-env NODE_ENV=${env} sequelize db:drop`,
    `cross-env NODE_ENV=${env} sequelize db:drop`,
    `cross-env NODE_ENV=${env} npx sequelize db:drop`,
    `npx cross-env NODE_ENV=${env} npx sequelize db:drop`,
    `npx cross-env NODE_ENV=${env} npm exec -- sequelize db:drop`,
    `npx cross-env-shell NODE_ENV=${env} "sequelize db:drop"`,
    `npx cross-env NODE_ENV=${env} sh -c 'sequelize db:drop'`,
    `docker compose exec -e NODE_ENV=${env} web npx sequelize db:drop`,
    `NODE_ENV=${env} sh -c 'npx sequelize db:drop'`,
    `export NODE_ENV=${env}; npx -c 'sequelize db:drop'`,
    `docker exec -e MIX_ENV=${env} app mix ecto.drop`,
    `npx cross-env DJANGO_SETTINGS_MODULE=shop.settings.${env} python manage.py flush`,
  ]
  it.each(lines('production'))('stops %s', (line) => stops(line, 'prod-db-drop'))
  it.each([...lines('test'), 'npx cross-env NODE_ENV=production next build', 'npx cross-env NODE_ENV=production npm run build'])('lets %s through', runs)
})

describe('the place that the wrapper leads to', () => {
  it.each([
    ['ssh prod-web "docker service rm web"', 'deploy-to-production'],
    ['ssh prod-web "docker node rm web-1"', 'deploy-to-production'],
    ["ssh prod-web bash -s <<'EOF'\ndocker secret rm db\nEOF", 'deploy-to-production'],
    ["ssh prod-web 'sh -c \"docker config rm web\"'", 'deploy-to-production'],
    ['npx -c \'ssh prod-web "docker secret rm db"\'', 'deploy-to-production'],
    ['gcloud compute ssh prod-web --command "docker secret rm db"', 'deploy-to-production'],
    ["ssh prod-db 'dropuser app'", 'prod-db-drop'],
    ["ssh prod-db 'pg_restore --clean -d shop a.dump'", 'prod-db-drop'],
    ["kubectl exec -n production db-0 -- sh -c 'dropuser app'", 'prod-db-drop'],
    ['kubectl --context prod exec db-0 -- mongorestore --drop dump/', 'prod-db-drop'],
    ["ssh prod-1 'kubectl create -f web.yaml'", 'kubernetes-apply-prod'],
    ["ssh prod-web 'f() { docker node rm web-1; }; f'", 'deploy-to-production'],
    ["ssh web1 'f() { echo \"terraform destroy\"; }; f | sh'", 'terraform-apply-or-destroy'],
    // Chosen earlier on the line, and not in the wrapper.
    ["docker context use prod; sh -c 'docker node rm web-1'", 'deploy-to-production'],
    ["docker context use prod && sh -c 'docker rm -f web'", 'deploy-to-production'],
    ["kubectl config use-context prod; sh -c 'kubectl create -f web.yaml'", 'kubernetes-apply-prod'],
    ["pulumi stack select production; npx -c 'pulumi cancel --yes'", 'iac-state-surgery'],
    ["gcloud config set project shop-production; sh -c 'gcloud compute instances stop web'", 'deploy-to-production'],
    // Production goes before staging, wherever it stands.
    ["ssh prod-web 'terraform workspace delete staging'", 'iac-state-surgery'],
  ])('stops %s', stops)
  it.each([
    'ssh web1 "docker service rm web"',
    'ssh staging "docker service rm web"',
    'ssh staging "docker node rm web-1"',
    "ssh staging 'dropuser app'",
    "kubectl exec -n staging db-0 -- sh -c 'dropuser app'",
    'kubectl --context staging exec db-0 -- mongorestore --drop dump/',
    "docker context use staging; sh -c 'docker node rm web-1'",
    "terraform workspace select dev && sh -c 'terraform refresh'",
    // The words of a text stay a text.
    `ssh web1 'git commit -m "$(cat <<EOF\ndocs: terraform refresh is stopped, and vercel rollback\nEOF\n)"'`,
    `ssh prod-web 'git log -S "docker node rm" --oneline'`,
    'kubectl exec web-0 -- git log -S "terraform refresh" --oneline',
    // What stands behind the wrapper runs here.
    "ssh prod-db 'uptime' && dropuser app",
    'ssh prod-web uptime; docker node rm web-1',
  ])('lets %s through', runs)
})

/** In front of the words, behind them (plain-line.ts puts them there), set for the command, or in one word with the value. */
describe('the engine that docker and podman are pointed at', () => {
  it.each([
    'docker --context prod secret rm db',
    'docker secret rm db --context prod',
    'docker -Hssh://prod-web node rm web-1',
    'docker --log-level debug -c prod node rm web-1',
    'DOCKER_CONTEXT=prod docker config rm web',
    'podman --connection prod secret rm db',
    'podman secret rm db --connection prod',
    'podman --url ssh://root@prod.example.com/run/podman.sock secret rm db',
    'podman --identity ~/.ssh/key --connection prod rm -f web',
    'podman --storage-driver overlay --root /x --connection prod rm -f web',
    'podman --connection prod run --rm -d web',
    'podman --connection prod compose up -d',
    'CONTAINER_HOST=ssh://root@prod.example.com/run/podman/podman.sock podman rm -f web',
    'CONTAINER_HOST=ssh://root@prod.example.com/run/podman/podman.sock podman secret rm db',
    'CONTAINER_CONNECTION=prod podman stop web',
    'CONTAINER_CONNECTION=prod podman secret rm db',
    "sh -c 'CONTAINER_CONNECTION=prod podman stop web'",
  ])('stops %s', (command) => stops(command, 'deploy-to-production'))
  it.each([
    'CONTAINER_HOST=ssh://root@prod.example.com/run/podman/podman.sock podman exec db psql shop_dev -c "DROP TABLE x"',
    'CONTAINER_CONNECTION=prod podman exec db dropuser app',
    'podman --identity ~/.ssh/key --connection prod exec db psql shop_dev -c "DROP TABLE x"',
  ])('stops %s', (command) => stops(command, 'prod-db-drop'))
  it.each([
    'docker secret rm db',
    'docker --context staging secret rm db',
    'docker secret rm db --context staging',
    'podman --connection podman-machine-default secret rm db',
    'podman --connection podman-machine-default rm -f prod-web',
    'podman --connection dev rm -f web',
    'podman --root /x rm -f web',
    'CONTAINER_HOST=unix:///run/user/1000/podman/podman.sock podman rm -f prod-web',
    'CONTAINER_CONNECTION=dev podman stop web',
    'CONTAINER_CONNECTION=staging podman exec db psql shop -c "DROP TABLE x"',
  ])('lets %s through', runs)
})
