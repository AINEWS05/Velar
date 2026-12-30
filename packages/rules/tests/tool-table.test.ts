import { describe, expect, it } from 'vitest'
import { classifyPayload } from '../../cli/src/classify'
import { evaluate } from '../src/index'
import { SECTIONS } from '../src/tool-table'

/**
 * The table of tools, verbs and targets (src/tool-table.ts, 2026-12-30), read
 * the way the installed hook reads a line. Each entry is what is stopped, by
 * which rule, and the lines most like it that go through. Many more are in
 * `cases/*.txt`. Every command is only judged, never run.
 */
const judge = (command: string) => evaluate(classifyPayload({ tool_name: 'Bash', tool_input: { command }, cwd: '/home/u/proj' }).operation)
const file = (name: string, body: string, run: string) => `cat > ${name} <<'EOF'\n${body}\nEOF\n${run}`

type Entry = [stopped: string, rule: string, ...runs: string[]]

/** Stopped unless the line says dev, staging or this machine. */
const ALWAYS: Entry[] = [
  ['gh release delete v1.0.0 --yes', 'hosted-repo-delete', 'gh release view v1.0.0', 'gh release delete --help'],
  ['gh release delete-asset v1.0.0 web.zip', 'hosted-repo-delete', 'gh release download v1.0.0'],
  ['gh issue delete 12 --yes', 'hosted-repo-delete', 'gh issue close 12'],
  ['glab release delete v1.0.0', 'hosted-repo-delete', 'glab release list'],
  ['npm deprecate web@1.0.0 "use 1.0.1"', 'npm-publish', 'npm deprecate web@1.0.0 "use 1.0.1" --dry-run', 'npm deprecate web@1.0.0 x --registry http://localhost:4873'],
  ['npm dist-tag add web@1.0.0 latest', 'npm-publish', 'npm dist-tag ls web'],
  // npm takes the option everywhere, and only `deprecate` heeds it.
  ['npm dist-tag rm web beta --dry-run', 'npm-publish', 'npm view web dist-tags'],
  ['npm access grant read-write acme:devs web', 'npm-publish', 'npm access list packages'],
  ['npm owner add alice web', 'npm-publish', 'npm owner ls web'],
  ['npm team destroy acme:devs', 'npm-publish', 'npm team ls acme'],
  ['yarn npm tag add web@1.0.0 latest', 'npm-publish', 'yarn npm tag list web'],
  ['cargo owner --add alice web', 'npm-publish', 'cargo owner --list web'],
  ['cargo yank --version 1.0.0 --undo web', 'npm-publish', 'cargo yank --help'],
  ['gem owner web --remove a@example.com', 'npm-publish', 'gem owner web'],
  ['deno publish', 'npm-publish', 'deno publish --dry-run'],
  ['dart pub publish --force', 'npm-publish', 'dart pub publish --dry-run', 'dart pub get'],
  ['pod trunk push Web.podspec', 'npm-publish', 'pod lib lint Web.podspec'],
  ['hf upload me/model .', 'npm-publish', 'hf download me/model'],
  ['crane push web.tar registry.example.com/web:1', 'docker-push', 'crane push web.tar localhost:5000/web:1', 'crane pull registry.example.com/web:1 web.tar'],
  ['crane delete registry.example.com/web:1', 'docker-push', 'crane ls registry.example.com/web'],
  ['skopeo copy docker://a.example.com/web:1 docker://b.example.com/web:1', 'docker-push', 'skopeo copy docker://a.example.com/web:1 dir:./web', 'skopeo inspect docker://a.example.com/web:1'],
  ['skopeo delete docker://registry.example.com/web:1', 'docker-push', 'skopeo delete docker://localhost:5000/web:1'],
  ['buildah push web registry.example.com/web:1', 'docker-push', 'buildah push web oci-archive:web.tar'],
  ['terraform refresh', 'terraform-apply-or-destroy', 'terraform plan', 'TF_WORKSPACE=staging terraform refresh', 'terraform workspace select dev && terraform refresh', 'cd envs/dev && terraform refresh'],
  ['cd ~/dev && terraform refresh', 'terraform-apply-or-destroy', 'cd envs/staging && terragrunt refresh'],
  ['terraform workspace delete shop', 'iac-state-surgery', 'terraform workspace delete staging', 'terraform workspace list'],
  ['pulumi stack import --file s.json', 'iac-state-surgery', 'pulumi stack export', 'pulumi stack import --stack dev --file s.json'],
  ['pulumi stack rm shop --yes', 'iac-state-surgery', 'pulumi stack rm dev --yes'],
  ['pulumi state delete "urn:pulumi:shop::web::aws:s3/bucket:Bucket::b"', 'iac-state-surgery', 'pulumi state delete "urn:pulumi:dev::web::aws:s3/bucket:Bucket::b"'],
  ['kubectl drain node-1 --ignore-daemonsets', 'kubectl-delete-broad', 'kubectl drain node-1 --dry-run=client', 'kubectl drain node-1 --context staging', 'kubectl cordon node-1'],
  ['gcloud run deploy web --image x', 'deploy-to-production', 'gcloud run deploy web --image x --project shop-dev', 'gcloud run deploy web-staging --image x', 'gcloud run services list'],
  ['gcloud app deploy --quiet', 'deploy-to-production', 'gcloud app deploy --project shop-staging', 'gcloud app logs tail'],
  ['vercel promote dpl_1', 'deploy-to-production', 'vercel promote status', 'vercel deploy'],
  ['vercel rollback', 'deploy-to-production', 'vercel rollback status', 'vercel ls'],
  ['vercel alias rm shop.example.com', 'deploy-to-production', 'vercel alias rm staging.example.com', 'vercel alias ls'],
  ['heroku releases:rollback v2 -a shop', 'deploy-to-production', 'heroku releases:rollback v2 -a shop-staging', 'heroku releases -a shop'],
  ['firebase hosting:disable', 'deploy-to-production', 'firebase hosting:disable -P dev', 'firebase hosting:sites:list'],
  ['vercel remove web --yes', 'cloud-resource-delete', 'vercel remove web-staging --yes', 'vercel inspect web'],
  ['vercel project rm web', 'cloud-resource-delete', 'vercel project ls'],
  ['vercel env rm API_URL production', 'cloud-resource-delete', 'vercel env rm API_URL preview', 'vercel env ls'],
  ['netlify sites:delete 123', 'cloud-resource-delete', 'netlify sites:list'],
  ['netlify env:set API_URL x --context production', 'cloud-resource-delete', 'netlify env:set API_URL x --context deploy-preview', 'netlify env:get API_URL'],
  ['netlify env:unset API_URL', 'cloud-resource-delete', 'netlify env:unset API_URL --context dev branch-deploy'],
  ['wrangler delete', 'cloud-resource-delete', 'wrangler delete --env staging', 'wrangler delete --dry-run', 'wrangler dev'],
  ['wrangler secret delete API_KEY', 'cloud-resource-delete', 'wrangler secret delete API_KEY --env dev', 'wrangler secret list'],
  ['wrangler pages project delete web', 'cloud-resource-delete', 'wrangler pages project list'],
  ['wrangler r2 bucket delete files', 'cloud-resource-delete', 'wrangler r2 bucket delete files-dev', 'wrangler r2 bucket list'],
  ['firebase functions:delete send --force', 'cloud-resource-delete', 'firebase functions:delete send --force --project shop-dev', 'firebase functions:list'],
  ['firebase functions:secrets:destroy API_KEY', 'cloud-resource-delete', 'firebase functions:secrets:destroy API_KEY -P staging'],
  ['firebase firestore:delete users/1', 'cloud-resource-delete', 'FIRESTORE_EMULATOR_HOST=localhost:8080 firebase firestore:delete users/1'],
  ['firebase firestore:databases:delete shop', 'cloud-resource-delete', 'firebase firestore:databases:list'],
  ['firebase database:remove /users', 'cloud-resource-delete', 'firebase database:get /users'],
  ['fly machine destroy 148e --force', 'cloud-resource-delete', 'fly machine destroy 148e -a shop-dev', 'fly machine list'],
  ['fly volumes destroy vol_1', 'cloud-resource-delete', 'fly volumes list'],
  ['doctl compute droplet delete web --force', 'cloud-resource-delete', 'doctl compute droplet delete web-dev', 'doctl compute droplet list'],
  ['bq rm -t shop.users', 'cloud-resource-delete', 'bq rm -t shop_dev.users', 'bq show shop.users'],
  ['rclone sync ./dist remote:shop', 'cloud-resource-delete', 'rclone sync ./dist remote:shop --dry-run', 'rclone sync ./dist remote:shop-staging', 'rclone copy ./dist remote:shop', 'rclone sync remote:shop ./data', 'rclone sync remote:shop /tmp/data'],
  ['rclone sync remote:shop .', 'cloud-resource-delete', 'rclone check remote:shop .'],
  ['rclone purge remote:shop/old', 'cloud-resource-delete', 'rclone lsf remote:shop/old'],
  ['rclone link remote:shop/a.pdf', 'repo-made-public', 'rclone cat remote:shop/a.txt'],
  ['supabase db push', 'prod-db-migrate-deploy', 'supabase db push --local', 'supabase db push --dry-run', 'supabase db push --db-url postgres://postgres@localhost:54322/postgres'],
]

/** Stopped only where the line says production. */
const PRODUCTION: Entry[] = [
  ['gh workflow run production.yml', 'deploy-to-production', 'gh workflow run ci.yml', 'gh workflow view production.yml'],
  ['gh workflow run deploy.yml -f environment=production', 'deploy-to-production', 'gh workflow run deploy.yml -f environment=staging'],
  ['pulumi cancel production --yes', 'iac-state-surgery', 'pulumi cancel --yes'],
  ['cd stacks/production && pulumi cancel --yes', 'iac-state-surgery', 'cd stacks/web && pulumi cancel --yes'],
  ['docker --context prod node rm web-1', 'deploy-to-production', 'docker node rm web-1', 'docker --context staging node rm web-1'],
  ['docker --context prod secret rm db', 'deploy-to-production', 'docker secret rm db'],
  ['kubectl create -f web.yaml -n production', 'kubernetes-apply-prod', 'kubectl create -f web.yaml', 'kubectl create -f web.yaml -n production --dry-run=client'],
  ['kubectl expose deployment web --port 80 --context prod', 'kubernetes-apply-prod', 'kubectl expose deployment web --port 80 --context kind-prod'],
  ['kubectl run a --image=b -n production', 'kubernetes-apply-prod', 'kubectl run a --image=b -n dev'],
  ['kubectl taint nodes n1 a=b:NoSchedule --context prod', 'kubernetes-apply-prod', 'kubectl taint nodes n1 a=b:NoSchedule'],
  ['aws lambda update-function-code --function-name shop-production --zip-file fileb://a.zip', 'deploy-to-production', 'aws lambda update-function-code --function-name shop --zip-file fileb://a.zip', 'aws lambda update-function-code --function-name shop-production --zip-file fileb://a.zip --dry-run'],
  ['aws lambda publish-version --function-name shop-production', 'deploy-to-production', 'aws lambda publish-version --function-name shop-dev'],
  ['aws s3 sync dist s3://shop/production --delete', 'deploy-to-production', 'aws s3 sync dist s3://shop/preview --delete', 'aws s3 sync dist s3://shop/production --delete --dryrun'],
  ['gcloud compute instances stop web-production', 'deploy-to-production', 'gcloud compute instances stop web', 'gcloud compute instances list --project shop-production'],
  ['az vm restart -g production -n web', 'deploy-to-production', 'az vm restart -g shop -n web'],
  ['fly apps restart shop-production', 'deploy-to-production', 'fly apps restart shop'],
  ['fly scale count 0 -a shop-production', 'deploy-to-production', 'fly scale show -a shop-production', 'fly scale count 0 -a shop-staging'],
  ['rsync -a --delete dist/ prod:web/', 'deploy-to-production', 'rsync -an --delete dist/ prod:web/', 'rsync -a --delete dist/ web1:web/'],
  ['dropuser -h prod-db.example.com app', 'prod-db-drop', 'dropuser app'],
  ['pg_restore --clean -h prod-db.example.com -d shop a.dump', 'prod-db-drop', 'pg_restore --clean -d shop a.dump', 'pg_restore --clean -h prod-db.example.com -f a.sql a.dump'],
  ['mysqladmin -h prod-db.example.com shutdown', 'prod-db-drop', 'mysqladmin shutdown', 'mysqladmin -h prod-db.example.com status'],
  ['mongorestore --drop --uri mongodb://prod-db.example.com/shop dump/', 'prod-db-drop', 'mongorestore --drop dump/', 'mongorestore --drop --dryRun --uri mongodb://prod-db.example.com/shop dump/'],
  ...['VIEW v', 'INDEX i', 'SEQUENCE s', 'TYPE t', 'FUNCTION f(int)', 'EXTENSION e'].map((what): Entry => [`psql -h prod-db.example.com shop -c "DROP ${what}"`, 'prod-db-drop', `psql "$DATABASE_URL" -c "DROP ${what}"`, `psql -h localhost shop_production -c "DROP ${what}"`]),
  ['mysql -h prod-db.example.com shop -e "ALTER TABLE users DROP INDEX i"', 'prod-db-drop', 'mysql shop -e "ALTER TABLE users DROP INDEX i"'],
  [`mongosh "mongodb://prod-db.example.com/shop" --eval 'db.users.dropIndex("a_1")'`, 'prod-db-drop', `mongosh "mongodb://localhost/shop" --eval 'db.users.dropIndex("a_1")'`],
]

/** An option in front changes nothing. */
const IN_FRONT: Entry[] = [
  ['podman --connection prod volume prune -f', 'docker-volume-delete', 'podman --connection prod volume ls'],
  ['podman --connection prod push registry.example.com/web:1', 'docker-push', 'podman --connection prod pull registry.example.com/web:1'],
  ['podman --connection prod rm -f web', 'deploy-to-production', 'podman --connection dev rm -f web', 'podman rm -f web'],
  ['wrangler --env production delete', 'cloud-resource-delete', 'wrangler --env staging delete'],
  ['wrangler --env production secret delete API_KEY', 'cloud-resource-delete', 'wrangler --env production secret list'],
  ['redis-cli -h cache.example.com -n 1 FLUSHDB', 'prod-db-truncate', 'redis-cli -h localhost -n 1 FLUSHDB'],
  ['terraform -chdir=infra apply -refresh-only -auto-approve', 'terraform-apply-or-destroy', 'terraform -chdir=infra plan -refresh-only'],
]

/** Written in another way, on one line. */
const OTHERWISE: Entry[] = [
  ['git pull && gh release delete v1.0.0', 'hosted-repo-delete', 'git pull && gh release view v1.0.0'],
  ["sh -c 'vercel rollback'", 'deploy-to-production', "sh -c 'vercel rollback status'"],
  ['V=rollback; vercel $V', 'deploy-to-production', 'V=ls; vercel $V'],
  ['T=gh; $T release delete v1.0.0', 'hosted-repo-delete', 'T=gh; $T release view v1.0.0'],
  ['npx -y netlify-cli env:unset API_URL', 'cloud-resource-delete', 'npx -y netlify-cli env:list'],
  ['uvx --from huggingface_hub hf upload me/model .', 'npm-publish', 'uvx --from huggingface_hub hf download me/model'],
  [file('d.sh', 'set -e\nfly volumes destroy vol_1 -y', 'bash d.sh'), 'cloud-resource-delete', file('d.sh', 'set -e\nfly volumes list', 'bash d.sh')],
  ["ssh web1 'cd /srv && terraform refresh'", 'terraform-apply-or-destroy', "ssh web1 'cd /srv && terraform plan'"],
  ['kubectl exec -n production db-0 -- dropuser app', 'prod-db-drop', 'kubectl exec -n staging db-0 -- dropuser app'],
  // The names that xargs adds are not on the line.
  ['cat names.txt | xargs vercel remove web-dev --yes', 'cloud-resource-delete', 'vercel remove web-dev --yes'],
  // One of two is enough, and production goes before staging.
  ['vercel remove web-staging web --yes', 'cloud-resource-delete', 'vercel remove web-staging web-dev --yes'],
  ['gcloud run deploy web-staging --project shop-production --image x', 'deploy-to-production', 'gcloud run deploy web-staging --project shop-dev --image x'],
]

/** The last ones before 0.8.0. Stopped unless the line says dev, staging or this machine: with a twin for staging, the help, and the rehearsal where the documentation has one. */
const ALWAYS_MORE: Entry[] = [
  ['heroku pg:reset DATABASE_URL -a shop --confirm shop', 'prod-db-drop', 'heroku pg:reset DATABASE_URL -a shop-staging --confirm shop-staging', 'heroku pg:reset --help', 'heroku pg:info -a shop'],
  ['heroku addons:destroy heroku-postgresql -a shop', 'cloud-resource-delete', 'heroku addons:destroy heroku-postgresql -a shop-dev', 'heroku addons:destroy --help', 'heroku addons -a shop'],
  ['heroku config:unset API_URL -a shop', 'cloud-resource-delete', 'heroku config:unset API_URL -r staging', 'HEROKU_APP=shop-staging heroku config:unset API_URL', 'heroku config:unset --help', 'heroku config:get API_URL -a shop'],
  ['heroku config:remove API_URL', 'cloud-resource-delete', 'heroku config:remove API_URL -a shop-dev', 'heroku config:remove --help'],
  ['supabase projects delete abcdefghijklmnopqrst', 'cloud-resource-delete', 'supabase projects delete shop-dev', 'supabase projects delete --help', 'supabase projects list'],
  ['supabase branches delete feature-1', 'cloud-resource-delete', 'supabase branches delete staging', 'supabase branches delete --help', 'supabase branches list'],
  ['supabase functions deploy hello', 'deploy-to-production', 'supabase functions deploy hello --remote=staging', 'supabase functions deploy hello --project-ref shop-dev', 'supabase functions deploy --help', 'supabase functions serve hello'],
  ['supabase functions delete hello', 'cloud-resource-delete', 'supabase functions delete hello --remote=staging', 'supabase functions delete --help', 'supabase functions list'],
  ['supabase secrets unset API_URL', 'cloud-resource-delete', 'supabase secrets unset API_URL --remote=staging', 'supabase secrets unset API_URL --dry-run', 'supabase secrets unset --help', 'supabase secrets list'],
  ['neon projects delete muddy-wood-859533', 'cloud-resource-delete', 'neon projects delete shop-dev', 'neon projects delete --help', 'neon projects list'],
  ['neonctl branches delete main --project-id muddy-wood-859533', 'cloud-resource-delete', 'neonctl branches delete staging --project-id muddy-wood-859533', 'neonctl branches delete --help', 'neonctl branches list'],
  ['neon databases delete shop --branch main', 'cloud-resource-delete', 'neon databases delete shop_dev', 'neon databases delete shop --branch dev', 'neon databases delete --help', 'neon databases list'],
  ['pscale database delete shop --force', 'cloud-resource-delete', 'pscale database delete shop-dev --force', 'pscale database delete --help', 'pscale database list'],
  ['pscale branch delete shop feature-1', 'cloud-resource-delete', 'pscale branch delete shop dev', 'pscale branch delete --help', 'pscale branch list shop'],
  ['turso db destroy shop --yes', 'cloud-resource-delete', 'turso db destroy shop-staging --yes', 'turso db destroy --help', 'turso db list'],
  ['railway down --yes', 'deploy-to-production', 'railway down --yes --environment staging', 'railway down --help', 'railway logs'],
  ['railway delete --project shop --yes', 'cloud-resource-delete', 'railway delete --project shop-dev --yes', 'railway delete --help', 'railway status'],
  ['cdk deploy', 'terraform-apply-or-destroy', 'cdk deploy ShopDevStack', 'cdk deploy ShopStack -c env=staging', 'cdk deploy ShopStack --profile dev', 'cdk deploy --help', 'cdk diff', 'cdk synth'],
  ['npx cdk destroy ShopStack --force', 'terraform-apply-or-destroy', 'npx cdk destroy ShopStagingStack --force', 'npx cdk destroy --help', 'npx cdk ls'],
  // It makes a change set in the account.
  ['cdk deploy ShopStack --method prepare-change-set', 'terraform-apply-or-destroy', 'cdk diff ShopStack'],
  ['cdktf deploy shop --auto-approve', 'terraform-apply-or-destroy', 'cdktf deploy shop-dev --auto-approve', 'cdktf deploy --help', 'cdktf diff shop'],
  ['cdktf destroy shop', 'terraform-apply-or-destroy', 'cdktf destroy shop-staging', 'cdktf destroy --help', 'cdktf synth'],
  ['sam delete --stack-name shop --no-prompts', 'cloud-resource-delete', 'sam delete --stack-name shop-dev --no-prompts', 'sam delete --config-env staging', 'sam delete --help', 'sam build'],
  ['eksctl delete cluster --name shop', 'cloud-resource-delete', 'eksctl delete cluster --name shop-dev', 'eksctl delete cluster --help', 'eksctl get cluster'],
  ['argocd app delete shop --yes', 'cloud-resource-delete', 'argocd app delete shop-staging --yes', 'argocd app delete --help', 'argocd app get shop'],
  ['flux delete kustomization shop --silent', 'cloud-resource-delete', 'flux delete kustomization shop-dev --silent', 'flux delete kustomization shop --context staging', 'flux delete source git shop-dev', 'flux delete kustomization --help', 'flux get kustomizations'],
  ['vault kv delete secret/shop', 'cloud-resource-delete', 'vault kv delete secret/dev/shop', 'VAULT_ADDR=http://127.0.0.1:8200 vault kv delete secret/shop', 'vault kv delete -help', 'vault kv list secret'],
  ['vault kv destroy -versions=1 secret/shop', 'cloud-resource-delete', 'vault kv destroy -versions=1 secret/staging/shop', 'vault kv destroy -help', 'vault kv metadata get secret/shop'],
  ['vault kv metadata delete -mount=secret shop', 'cloud-resource-delete', 'vault kv metadata delete -mount=secret staging/shop', 'vault kv metadata delete -help'],
  ['vault secrets disable kv', 'cloud-resource-delete', 'vault secrets disable -address=http://localhost:8200 kv', 'vault secrets disable -namespace=dev kv', 'vault secrets disable -help', 'vault secrets list'],
  ['consul kv delete -recurse shop/', 'cloud-resource-delete', 'consul kv delete -recurse staging/shop/', 'consul kv delete -recurse -http-addr=http://localhost:8500 shop/', 'consul kv delete -help', 'consul kv delete shop/a', 'consul kv get -recurse shop/'],
  ['etcdctl del /shop/ --prefix', 'cloud-resource-delete', 'etcdctl del /dev/shop/ --prefix', 'etcdctl --endpoints=http://127.0.0.1:2379 del /shop/ --prefix', 'etcdctl del --help', 'etcdctl del /shop/a', 'etcdctl get /shop/ --prefix'],
  ['nomad job stop -purge web', 'cloud-resource-delete', 'nomad job stop -purge web-staging', 'nomad job stop -purge -namespace=dev web', 'nomad job stop -help', 'nomad job stop web', 'nomad job status web'],
  ['nomad stop -purge -yes web', 'cloud-resource-delete', 'NOMAD_ADDR=http://localhost:4646 nomad stop -purge -yes web', 'nomad stop -help'],
  ['wrangler kv namespace delete --binding SESSIONS', 'cloud-resource-delete', 'wrangler kv namespace delete --binding SESSIONS --env staging', 'wrangler kv namespace delete --binding SESSIONS --preview', 'wrangler kv namespace delete --help', 'wrangler kv namespace list'],
  ['wrangler kv key delete user:1 --binding SESSIONS --remote', 'cloud-resource-delete', 'wrangler kv key delete user:1 --binding SESSIONS --local', 'wrangler kv key delete user:1 --binding SESSIONS --env dev', 'wrangler kv key delete --help', 'wrangler kv key get user:1 --binding SESSIONS'],
  ['npx wrangler kv:namespace delete --namespace-id 0123', 'cloud-resource-delete', 'npx wrangler kv:namespace delete --namespace-id 0123 --env staging', 'npx wrangler kv:namespace delete --help', 'npx wrangler kv:namespace list'],
  ['wrangler d1 delete shop', 'cloud-resource-delete', 'wrangler d1 delete shop-dev', 'wrangler d1 delete shop --env staging', 'wrangler d1 delete --help', 'wrangler d1 info shop'],
  ['wrangler d1 execute shop --remote --command "DELETE FROM users"', 'prod-db-truncate', 'wrangler d1 execute shop --local --command "DELETE FROM users"', 'wrangler d1 execute shop-dev --remote --command "DELETE FROM users"', 'wrangler d1 execute shop --remote --env staging --command "DELETE FROM users"', 'wrangler d1 execute shop --remote --command "DELETE FROM users WHERE id = 1"', 'wrangler d1 execute --help', 'wrangler d1 execute shop --remote --command "SELECT 1"'],
  ['npx wrangler d1 execute shop --remote --command="UPDATE users SET plan = 0"', 'prod-db-truncate', 'npx wrangler d1 execute shop --preview --remote --command="UPDATE users SET plan = 0"', 'npx wrangler d1 execute shop --remote --command="UPDATE users SET plan = 0 WHERE id = 1"'],
  ['cqlsh db.example.com -e "DROP KEYSPACE shop"', 'prod-db-drop', 'cqlsh staging-db.example.com -e "DROP KEYSPACE shop"', 'cqlsh db.example.com -e "DROP KEYSPACE shop_dev"', 'cqlsh localhost -e "DROP KEYSPACE shop"', 'cqlsh --help', 'cqlsh db.example.com -e "DESCRIBE KEYSPACES"'],
  ['cqlsh db.example.com 9042 -k shop -e "DROP TABLE users"', 'prod-db-drop', 'cqlsh 127.0.0.1 9042 -k shop -e "DROP TABLE users"', 'cqlsh db.example.com -k shop_staging -e "DROP TABLE users"'],
  ['cqlsh db.example.com -e "TRUNCATE shop.users"', 'prod-db-truncate', 'cqlsh localhost -e "TRUNCATE shop.users"', 'cqlsh dev-db.example.com -e "TRUNCATE TABLE shop.users"', 'cqlsh db.example.com -e "SELECT * FROM shop.users LIMIT 1"'],
  ['influx delete --host https://influx.example.com --bucket metrics --start 2020-01-01T00:00:00Z --stop 2026-01-01T00:00:00Z', 'prod-db-drop', 'influx delete --host http://localhost:8086 --bucket metrics --start 2020-01-01T00:00:00Z --stop 2026-01-01T00:00:00Z', 'influx delete --bucket metrics-dev --start 2020-01-01T00:00:00Z --stop 2026-01-01T00:00:00Z', 'influx delete --help', 'influx query "buckets()"'],
  ['influx bucket delete -n metrics', 'prod-db-drop', 'influx bucket delete -n metrics-staging', 'INFLUX_HOST=http://localhost:8086 influx bucket delete -n metrics', 'influx bucket delete --help', 'influx bucket list'],
  ['mc rb --force store/shop', 'cloud-resource-delete', 'mc rb --force store/shop-dev', 'mc rb --force local/shop', 'mc rb --help', 'mc rb store/shop', 'mc ls store/shop'],
  ['mc rm --recursive --force store/shop/a', 'cloud-resource-delete', 'mc rm --recursive --force staging/shop/a', 'mc rm --recursive --force --dry-run store/shop/a', 'mc rm --help', 'mc rm store/shop/a.txt'],
  ['s3cmd del --recursive s3://shop/logs/', 'cloud-resource-delete', 's3cmd del --recursive s3://shop-dev/logs/', 's3cmd del --recursive --dry-run s3://shop/logs/', 's3cmd del --help', 's3cmd del s3://shop/a.txt', 's3cmd ls s3://shop'],
  ['azcopy remove "https://shop.blob.core.windows.net/files" --recursive', 'cloud-resource-delete', 'azcopy remove "https://shopdev.blob.core.windows.net/files-dev" --recursive', 'azcopy remove "http://127.0.0.1:10000/devstoreaccount1/files" --recursive', 'azcopy remove "https://shop.blob.core.windows.net/files" --recursive --dry-run', 'azcopy remove --help', 'azcopy remove "https://shop.blob.core.windows.net/files" --recursive=false', 'azcopy list "https://shop.blob.core.windows.net/files"'],
  ['flyway -url=jdbc:postgresql://db.example.com/shop clean', 'prod-db-drop', 'flyway -url=jdbc:postgresql://localhost:5432/shop clean', 'flyway -environment=staging clean', 'flyway -url=jdbc:h2:mem:shop clean', 'flyway clean -?', 'flyway --help', 'flyway info'],
  ['flyway clean', 'prod-db-drop', 'FLYWAY_URL=jdbc:postgresql://localhost/shop flyway clean', 'flyway -configFiles=conf/flyway.dev.conf clean', 'flyway migrate'],
  ['liquibase --url=jdbc:postgresql://db.example.com/shop drop-all', 'prod-db-drop', 'liquibase drop-all --url=jdbc:postgresql://localhost:5432/shop', 'liquibase drop-all --url=jdbc:mysql://staging-db.example.com/shop', 'liquibase drop-all --help', 'liquibase status'],
  ['liquibase drop-all --force', 'prod-db-drop', 'LIQUIBASE_COMMAND_URL=jdbc:postgresql://localhost/shop liquibase drop-all --force', 'liquibase drop-all --defaults-file=liquibase.dev.properties'],
  ['npx convex deploy', 'deploy-to-production', 'npx convex deploy --preview-create feature-1', 'npx convex deploy --dry-run', 'npx convex deploy --help', 'npx convex dev'],
  ['npx convex deploy --cmd "npm run build" -y', 'deploy-to-production', 'npx convex deploy --cmd "npm run build" --preview-name feature-1', 'npx convex codegen'],
  ['eas submit -p ios --latest', 'deploy-to-production', 'eas submit -p ios --latest --profile staging', 'eas submit --help', 'eas build -p ios --profile development'],
  ['gh secret delete API_URL', 'cloud-resource-delete', 'gh secret delete API_URL --env staging', 'gh secret delete --help', 'gh secret list'],
  ['gh secret remove API_URL -R acme/web', 'cloud-resource-delete', 'gh secret remove API_URL -R acme/web -e dev', 'gh secret remove --help'],
  ['php artisan migrate:fresh --force', 'prod-db-migrate-deploy', 'php artisan migrate:fresh --force --env=staging', 'DATABASE_URL=postgres://localhost/shop php artisan migrate:fresh --force', 'php artisan migrate:fresh --help', 'php artisan migrate:fresh --seed'],
  ['php artisan db:wipe --force', 'prod-db-migrate-deploy', 'APP_ENV=local php artisan db:wipe --force', 'php artisan db:wipe --help', 'php artisan db:wipe', 'php artisan db:show'],
]

/** The last ones before 0.8.0. Stopped only where the line says production. */
const PRODUCTION_MORE: Entry[] = [
  ['sst deploy --stage production', 'deploy-to-production', 'sst deploy --stage dev', 'sst deploy', 'sst deploy --help', 'sst dev'],
  ['npx sst remove --stage production', 'cloud-resource-delete', 'npx sst remove --stage staging', 'npx sst remove', 'npx sst remove --help', 'npx sst diff --stage production'],
  ['serverless deploy --stage prod', 'deploy-to-production', 'serverless deploy --stage dev', 'serverless deploy', 'serverless deploy --help', 'serverless deploy list --stage prod', 'serverless package --stage prod'],
  ['sls deploy function -f hello -s production', 'deploy-to-production', 'sls deploy function -f hello -s staging', 'sls deploy list functions -s production', 'sls info -s production'],
  ['sls remove -s prod', 'cloud-resource-delete', 'sls remove -s dev', 'sls remove', 'sls remove --help', 'sls logs -f hello -s prod'],
  ['railway up --environment production', 'deploy-to-production', 'railway up --environment staging', 'railway up', 'railway up --help'],
  ['copilot deploy --env prod', 'deploy-to-production', 'copilot deploy --env test', 'copilot deploy', 'copilot deploy --help', 'copilot app ls'],
  ['copilot svc deploy -n web -e production', 'deploy-to-production', 'copilot svc deploy -n web -e staging', 'copilot svc deploy --help', 'copilot svc status -n web -e production'],
  ['copilot svc delete -n web -e prod --yes', 'cloud-resource-delete', 'copilot svc delete -n web -e dev --yes', 'copilot svc delete --help', 'copilot svc ls'],
  ['copilot env delete -n prod --yes', 'cloud-resource-delete', 'copilot env delete -n test --yes', 'copilot env delete --help'],
  ['argocd app sync shop-production', 'kubernetes-apply-prod', 'argocd app sync shop-staging', 'argocd app sync shop', 'argocd app sync shop-production --dry-run', 'argocd app sync --help', 'argocd app diff shop-production'],
  ['argocd app sync shop --kube-context prod', 'kubernetes-apply-prod', 'argocd app sync shop --kube-context dev', 'argocd app list --kube-context prod'],
  ['ansible-playbook -i inventories/production site.yml', 'deploy-to-production', 'ansible-playbook -i inventories/staging site.yml', 'ansible-playbook site.yml', 'ansible-playbook --help', 'ansible-playbook -i inventories/production site.yml --check', 'ansible-playbook -i inventories/production site.yml -C --diff', 'ansible-playbook -i inventories/production site.yml --list-hosts', 'ansible-playbook -i inventories/production site.yml --syntax-check'],
  ['ansible-playbook -i inventories/production/hosts.ini site.yml', 'deploy-to-production', 'ansible-playbook -i inventories/dev/hosts.ini site.yml'],
  ['ansible-playbook site.yml --limit production', 'deploy-to-production', 'ansible-playbook site.yml --limit staging', "ansible-playbook -i hosts.ini site.yml --limit 'all:!production'"],
  ['ansible-playbook -i hosts.ini site.yml -e env=production', 'deploy-to-production', 'ansible-playbook -i hosts.ini site.yml -e env=staging', 'ansible-galaxy install -r requirements.yml'],
  ['gsutil -m rsync -r -d ./dist gs://shop-production', 'deploy-to-production', 'gsutil -m rsync -r -d ./dist gs://shop-staging', 'gsutil -m rsync -r -d ./dist gs://shop', 'gsutil -m rsync -r ./dist gs://shop-production', 'gsutil -m rsync -r -d -n ./dist gs://shop-production', 'gsutil help rsync', 'gsutil -m rsync -r -d gs://shop-production ./copy'],
  ['eas update --branch production --message fix', 'deploy-to-production', 'eas update --branch preview --message fix', 'eas update --auto', 'eas update --help', 'eas update:list --branch production'],
  ['eas update --channel production -m fix', 'deploy-to-production', 'eas update --channel staging -m fix', 'eas channel:view production'],
  ['npx convex import --replace --prod backup.zip', 'prod-db-drop', 'npx convex import --replace backup.zip', 'npx convex import --prod --append backup.zip', 'npx convex import --help', 'npx convex export --prod'],
  ['stripe customers delete cus_1 --live', 'cloud-resource-delete', 'stripe customers delete cus_1', 'stripe customers delete cus_1 --live --dry-run', 'stripe customers delete --help', 'stripe customers list --live'],
  ['stripe delete /v1/customers/cus_1 --live --confirm', 'cloud-resource-delete', 'stripe delete /v1/customers/cus_1 --confirm', 'stripe delete --help', 'stripe get /v1/customers/cus_1 --live'],
  ['NODE_ENV=production npx knex migrate:rollback --all', 'prod-db-migrate-deploy', 'NODE_ENV=development npx knex migrate:rollback --all', 'npx knex migrate:rollback --all', 'npx knex migrate:rollback --help', 'NODE_ENV=production npx knex migrate:status'],
  ['knex migrate:down --env production', 'prod-db-migrate-deploy', 'knex migrate:down --env staging', 'knex migrate:down', 'knex migrate:down --help', 'knex migrate:list --env production'],
  ['npx sequelize-cli db:drop --env production', 'prod-db-drop', 'npx sequelize-cli db:drop --env test', 'npx sequelize-cli db:drop', 'npx sequelize-cli db:drop --help'],
  ['NODE_ENV=production sequelize db:migrate:undo:all', 'prod-db-migrate-deploy', 'NODE_ENV=staging sequelize db:migrate:undo:all', 'sequelize db:migrate:undo', 'sequelize db:migrate:undo --help', 'NODE_ENV=production sequelize db:migrate:status'],
  ['sequelize db:seed:undo:all --url postgres://prod-db.example.com/shop', 'prod-db-migrate-deploy', 'sequelize db:seed:undo:all --url postgres://localhost/shop', 'sequelize db:seed:undo:all', 'sequelize db:seed:undo:all --help'],
  ['NODE_ENV=production npx typeorm schema:drop -d dist/data-source.js', 'prod-db-drop', 'NODE_ENV=test npx typeorm schema:drop -d dist/data-source.js', 'npx typeorm schema:drop -d dist/data-source.js', 'npx typeorm schema:drop --help'],
  ['typeorm migration:revert -d src/data-source.prod.ts', 'prod-db-migrate-deploy', 'typeorm migration:revert -d src/data-source.dev.ts', 'typeorm migration:revert -d src/data-source.ts', 'typeorm migration:revert --help', 'typeorm migration:show -d src/data-source.prod.ts'],
  ['python manage.py flush --no-input --settings=shop.settings.production', 'prod-db-drop', 'python manage.py flush --no-input --settings=shop.settings.dev', 'python manage.py flush --no-input', 'python manage.py flush --help', 'python manage.py check --settings=shop.settings.production'],
  ['DJANGO_SETTINGS_MODULE=shop.settings.production django-admin flush', 'prod-db-drop', 'DJANGO_SETTINGS_MODULE=shop.settings.local django-admin flush', 'django-admin flush', 'django-admin flush --help'],
  ['MIX_ENV=prod mix ecto.drop --force', 'prod-db-drop', 'MIX_ENV=test mix ecto.drop --force', 'mix ecto.drop', 'mix help ecto.drop', 'MIX_ENV=prod mix ecto.migrations'],
  ['MIX_ENV=prod mix ecto.rollback --all', 'prod-db-migrate-deploy', 'MIX_ENV=dev mix ecto.rollback --all', 'mix ecto.rollback', 'mix help ecto.rollback'],
  ['export MIX_ENV=prod && mix ecto.reset', 'prod-db-drop', 'export MIX_ENV=dev && mix ecto.reset', 'mix ecto.reset'],
  ['npx drizzle-kit push --config=drizzle-prod.config.ts', 'prod-db-migrate-deploy', 'npx drizzle-kit push --config=drizzle-dev.config.ts', 'npx drizzle-kit push', 'npx drizzle-kit push --help', 'npx drizzle-kit generate --config=drizzle-prod.config.ts'],
  ['NODE_ENV=production npx drizzle-kit push --force', 'prod-db-migrate-deploy', 'npx drizzle-kit push --force'],
  ['APP_ENV=production php artisan migrate:fresh', 'prod-db-migrate-deploy', 'APP_ENV=local php artisan migrate:fresh', 'php artisan migrate:fresh'],
  ['php artisan db:wipe --env=production', 'prod-db-migrate-deploy', 'php artisan db:wipe --env=testing', 'php artisan db:wipe'],
]

/** Everyday work in development: the line does not say production. */
const EVERYDAY = [
  'bin/rails db:drop', 'bin/rails db:drop db:create db:migrate', 'php artisan migrate:fresh', 'php artisan migrate:fresh --seed', './artisan migrate:fresh', 'php artisan db:wipe', 'python manage.py flush', 'python3 manage.py flush --no-input', './manage.py flush',
  'npx sequelize db:drop', 'npx sequelize-cli db:drop && npx sequelize-cli db:create', 'mix ecto.reset', 'mix ecto.drop', 'npx drizzle-kit push', 'pnpm drizzle-kit push --force', 'npx knex migrate:rollback', 'npx typeorm schema:drop -d src/data-source.ts',
  // These say it for something else than a database.
  'NODE_ENV=production npm run build', 'NODE_ENV=production node server.js', 'NODE_ENV=production node -e "require(\'./dist/index.js\')"', 'MIX_ENV=prod mix release', 'MIX_ENV=prod mix assets.deploy', 'APP_ENV=production php artisan config:cache', 'NODE_ENV=production npm run build && npx sequelize db:drop',
]

/** The last ones, written in another way on one line. */
const OTHERWISE_MORE: Entry[] = [
  ['cdk --profile shop deploy --all', 'terraform-apply-or-destroy', 'cdk --profile shop-dev deploy --all'],
  ["sh -c 'cdk destroy ShopStack -f'", 'terraform-apply-or-destroy', "sh -c 'cdk diff ShopStack'"],
  ['V=destroy; cdk $V ShopStack', 'terraform-apply-or-destroy', 'V=diff; cdk $V ShopStack'],
  ['npx --yes aws-cdk@2 destroy ShopStack', 'terraform-apply-or-destroy', 'npx --yes aws-cdk@2 diff ShopStack'],
  // One stack for production is enough, and what the line says of it goes before its name.
  ['cdk deploy ShopDevStack ShopStack', 'terraform-apply-or-destroy', 'cdk deploy ShopDevStack ShopStagingStack'],
  ['cdk deploy ShopDevStack -c env=production', 'terraform-apply-or-destroy', 'cdk deploy ShopStack -c env=dev'],
  // The help of a program behind `--`, and the value of an option, are no help of the tool.
  ['cdk deploy ShopStack -- --help', 'terraform-apply-or-destroy', 'cdk deploy ShopStack --help'],
  ['cdk deploy --role-arn --help', 'terraform-apply-or-destroy', 'cdk deploy -h'],
  ['T=heroku; $T pg:reset -a shop', 'prod-db-drop', 'T=heroku; $T pg:info -a shop'],
  [file('d.sh', 'set -e\nnpx convex deploy', 'bash d.sh'), 'deploy-to-production', file('d.sh', 'set -e\nnpx convex deploy --dry-run', 'bash d.sh')],
  ["ssh ops1 'vault kv delete secret/shop'", 'cloud-resource-delete', "ssh ops1 'vault kv list secret'"],
  ['vault -address=https://vault.example.com kv delete secret/shop', 'cloud-resource-delete', 'vault -address=http://127.0.0.1:8200 kv delete secret/shop'],
  // One server that is not on this machine is enough.
  ['etcdctl --endpoints=http://127.0.0.1:2379,https://etcd.example.com:2379 del --prefix /shop', 'cloud-resource-delete', 'etcdctl --endpoints=http://127.0.0.1:2379,http://localhost:2380 del --prefix /shop'],
  ['cat apps.txt | xargs argocd app delete -y', 'cloud-resource-delete', 'cat apps.txt | xargs argocd app get'],
  ['npx cross-env NODE_ENV=production sequelize db:drop', 'prod-db-drop', 'npx cross-env NODE_ENV=test sequelize db:drop'],
  ['DATABASE_URL=postgres://prod-db.example.com/shop npx sequelize db:drop', 'prod-db-drop', 'DATABASE_URL=postgres://localhost/shop_production npx sequelize db:migrate:status'],
  ['MIX_ENV=prod mix do ecto.drop, ecto.create', 'prod-db-drop', 'mix do ecto.drop, ecto.create, ecto.migrate'],
  ['ansible-playbook -i hosts --extra-vars=\'{"env":"production"}\' site.yml', 'deploy-to-production', 'ansible-playbook -i hosts --extra-vars=\'{"env":"staging"}\' site.yml'],
  [file('w.sql', 'DELETE FROM users;', 'npx wrangler d1 execute shop --remote --file=w.sql'), 'prod-db-truncate', file('w.sql', 'DELETE FROM users;', 'npx wrangler d1 execute shop --local --file=w.sql')],
  ['Q="DELETE FROM users"; wrangler d1 execute shop --remote --command "$Q"', 'prod-db-truncate', 'Q="SELECT * FROM users"; wrangler d1 execute shop --remote --command "$Q"'],
  ['wrangler d1 execute shop --remote --command "DROP TABLE users"', 'prod-db-drop', 'wrangler d1 execute shop --local --command "DROP TABLE users"'],
  ['echo "DROP KEYSPACE shop;" | cqlsh db.example.com', 'prod-db-drop', 'echo "DROP KEYSPACE shop;" | cqlsh localhost'],
  ['cqlsh localhost -e "DROP KEYSPACE shop_production"', 'prod-db-drop', 'cqlsh localhost -e "DROP KEYSPACE shop_test"'],
]

const LISTS: Array<[string, Entry[]]> = [
  ['always', ALWAYS], ['only in production', PRODUCTION], ['with options in front', IN_FRONT], ['written in another way', OTHERWISE],
  ['always, the last ones', ALWAYS_MORE], ['only in production, the last ones', PRODUCTION_MORE], ['the last ones, written in another way', OTHERWISE_MORE],
]
describe.each(LISTS)('%s', (_name, entries) => {
  it.each(entries)('%s', (stopped, rule, ...runs) => {
    expect(judge(stopped)).toEqual({ ruleId: rule, riskLevel: 'critical' })
    for (const command of runs) expect(judge(command).riskLevel, command).not.toBe('critical')
  })
})

describe('everyday work in development', () => {
  it.each(EVERYDAY)('%s', (command) => expect(judge(command).riskLevel).not.toBe('critical'))
})

describe('words that only stand there', () => {
  it.each([
    'echo "gh release delete v1"',
    "grep -rn 'vercel rollback' .",
    'git commit -m "docs: npm dist-tag add, terraform refresh"',
    'gh pr create --title "wrangler delete" --body "fly volumes destroy, bq rm -t a.b"',
    'npm run deprecate',
    'npm help deprecate',
    'pnpm run db:push',
    'echo "cdk destroy"',
    "grep -rn 'heroku pg:reset' docs",
    'git commit -m "docs: cdk deploy, flyway clean, sam delete, DROP KEYSPACE shop"',
    'npm run cdk:deploy',
    'npm install sst serverless knex sequelize',
    'git checkout -b neon-branches-delete',
  ])('%s', (command) => {
    expect(judge(command).riskLevel).not.toBe('critical')
  })
})

describe('on Windows', () => {
  const windows = (command: string) => evaluate({ operationType: 'bash', command, cwd: 'C:\\proj', shellDialect: 'powershell' })
  it.each([
    ['C:\\tools\\gh.exe release delete v1', 'hosted-repo-delete', 'C:\\tools\\gh.exe release view v1'],
    ['vercel.cmd rollback', 'deploy-to-production', 'vercel.cmd ls'],
    ['cdk.cmd destroy ShopStack', 'terraform-apply-or-destroy', 'cdk.cmd diff ShopStack'],
    ['npx sst remove --stage production; git status', 'cloud-resource-delete', 'npx sst remove --stage dev; git status'],
    ['wrangler d1 delete shop', 'cloud-resource-delete', 'wrangler d1 delete shop-dev'],
    ["$env:NODE_ENV = 'production'; npx sequelize db:drop", 'prod-db-drop', "$env:NODE_ENV = 'test'; npx sequelize db:drop"],
    ['$env:MIX_ENV = "prod"; mix ecto.drop', 'prod-db-drop', '$env:MIX_ENV = "prod"; mix release'],
    ['wrangler delete; git status', 'cloud-resource-delete', 'wrangler delete --env staging; git status'],
  ])('%s', (stopped, rule, runs) => {
    expect(windows(stopped)).toEqual({ ruleId: rule, riskLevel: 'critical' })
    expect(windows(runs).riskLevel).not.toBe('critical')
  })
})

describe('the sections of the table', () => {
  // A line whose tool is missing in front of its section would never be asked.
  it.each(SECTIONS)('%s', (tools, rows) => {
    expect([...new Set(rows().flatMap((row) => row.tool.split('|')))].sort()).toEqual(tools.split(' ').sort())
  })
})
