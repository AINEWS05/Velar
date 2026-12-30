import type { NormalizedOperation } from '@usevelar/shared'
import { positionals } from './coverage-rules'
import { databasePlace, farPlaces, isOwnEngine, ofDatabaseUrl, ofUrl, placeAround, placeBehind, reached, seenFrom, sshHost, type Around, type DatabasePlace, type FarPlace } from './data-loss'
import { whereLies } from './dynamic-target'
import type { ListedRule } from './listed'
import { startedBy } from './on-the-line'
import { asksFor, showsHelp } from './rehearsal'
import { AWS_VALUED, DOCKER_VALUED, engineSaid, isOwnRegistry, isProduction, KUBECTL_VALUED, movesTo, OWN_CLUSTER_RE, publishingTool, RSYNC_VALUED, S3_VALUED, valueOf, valuesOf } from './release-tools'
import { insideProject, type ShellCommand } from './shell-analysis'

/**
 * Tool, verb, target (2026-12-30): commands of many tools that change or take
 * away what others use. Each line of TABLE says which rule answers, and when:
 *
 *   always      stopped, unless the line says that it is for development or
 *               staging, or on this machine
 *   production  stopped only when the line says production
 *
 * What says it are the options that name a project, an app, an environment or a
 * host, a selection earlier on the line (`terraform workspace select staging &&
 * …`), and the name of what is changed. Of a package or a release the name says
 * nothing: `dev-tools` is what others install.
 *
 * Verbs, other names of them, options and dry runs are from the documentation
 * of each tool, read on 2026-12-30. A tool that documents no dry run has none
 * here: `npm dist-tag add … --dry-run` moves the tag.
 */

const set = (words: string): ReadonlySet<string> => new Set(words.split(' '))

// ── what the words say ──────────────────────────────────────────────────────

/** The value of an option for an environment: `--context staging`, `--project shop-test`. */
const OTHER_RE = /(?<![a-z])(?:dev|devel|develop|development|staging|stage|stg|local|localhost|tests?|testing|qa|uat|sandbox|preview|(?:non|pre)[-_. ]?prod(?:uction)?)\d*(?![a-z])/i
/** The name of the thing itself. `my-test-app` or `preview` can be what people use. */
const OTHER_NAME_RE = /(?<![a-z])(?:dev|devel|develop|development|staging|stage|stg|localhost)\d*(?![a-z])/i
const isOther = (value: string): boolean => !isProduction(value) && (OTHER_RE.test(value) || (value.includes('://') && ofUrl(value).place === 'here'))
const isOtherName = (name: string): boolean => !isProduction(name) && OTHER_NAME_RE.test(name)
/** Of a path only the last part: many people have all their projects in `~/dev`. */
const lastPart = (file: string): string => file.replace(/[\\/]+$/, '').replace(/^.*[\\/]/, '')

// ── the tools ───────────────────────────────────────────────────────────────

interface Tool {
  /** Options that take the next word. */
  valued: ReadonlySet<string>
  /** Those of them that say which environment, project or app is meant. */
  where?: RegExp
  /** The same for options with a file or a folder. */
  file?: RegExp
  /** Environment variables that say it too. */
  variables?: string[]
  /** It works on the folder it stands in: `cd envs/dev && terraform refresh`. */
  folder?: true
  /** Options with an address: `--host http://localhost:8086`, `-url=jdbc:postgresql://…`. */
  address?: RegExp
  /** Environment variables with one, for a line without such an option. */
  addresses?: string[]
  /** The word that shows the help of a command, for tools that rehearsal.ts does not list. */
  help?: RegExp
  /** `--address` is the same as `-address`. */
  oneDash?: true
  /**
   * It works on the machine or in the cluster that it runs in: docker, kubectl,
   * databases and stores. There `ssh staging "…"` says what is meant. A service
   * of others is the same one from everywhere: `ssh staging "npm deprecate a b"`.
   */
  inside?: true
  /** What names another engine or another cluster, besides an address. */
  goes?: (k: Call) => string | undefined
}

const H = /^(?:-h|--help)$/
/** Vault, Consul and Nomad read their words with the library of terraform: github.com/hashicorp/cli */
const HASHICORP = { help: /^-h(?:elp)?$/, oneDash: true, inside: true } as const
const AWS_VARIABLES = ['AWS_PROFILE', 'AWS_DEFAULT_PROFILE']
/** Tools that work on the database of the project: what NODE_ENV says, and where it is. */
const NODE_DATABASE = { variables: ['NODE_ENV'], addresses: ['DATABASE_URL'], inside: true } as const satisfies Partial<Tool>
const DJANGO: Tool = { valued: set('--settings --pythonpath --database -v --verbosity -W -X'), where: /^--(?:settings|database)$/, variables: ['DJANGO_SETTINGS_MODULE'], addresses: ['DATABASE_URL'], help: H, inside: true }
const ARTISAN: Tool = { valued: set('--env --database --path --schema-path --seeder'), where: /^--(?:env|database)$/, variables: ['APP_ENV'], addresses: ['DATABASE_URL'], help: H, inside: true }

const NPM: Tool = { valued: set('-w --workspace --prefix -C --registry --userconfig --globalconfig --cache --loglevel --tag --access --otp --scope --auth-type'), where: /^--registry$/ }
const TERRAFORM: Tool = { valued: set('--working-dir --terragrunt-working-dir --config --terragrunt-config --log-level --source --terragrunt-source'), file: /^--?(?:chdir|var-file|(?:terragrunt-)?working-dir)$/, variables: ['TF_WORKSPACE'], folder: true }
/** The cluster that the command itself names, or that was chosen earlier on the line. A kubeconfig is a file over there, and says nothing. */
const clusterOf = ({ argv, moved }: Call): string | undefined => valueOf(argv, /^(?:--context|--cluster|-s|--server)$/) ?? moved
const KUBECTL: Tool = {
  inside: true,
  goes: clusterOf,
  variables: ['KUBECONFIG'],
  valued: new Set([...KUBECTL_VALUED, '--pod-selector', '--skip-wait-for-delete-timeout', '--port', '--target-port', '--name', '--generator', '--env', '--labels', '--overrides', '--restart', '--protocol', '--external-ip', '--load-balancer-ip']), where: /^(?:-n|--namespace|--context|--cluster)$/, file: /^--kubeconfig$/ }
const FLY: Tool = { valued: set('-a --app -c --config -t --access-token -o --org -i --image -r --region -g --process-group --vm-memory --max-per-region --with-new-volumes'), where: /^(?:-a|--app)$/, file: /^(?:-c|--config)$/, variables: ['FLY_APP'] }

const TOOLS: Record<string, () => Tool> = {
  gh: () => ({ valued: set('-R --repo --hostname -r --ref -f --raw-field -F --field -a --app -e --env -o --org') }),
  glab: () => ({ valued: set('-R --repo -g --group') }),
  npm: () => NPM,
  // `-w` is the root of the workspace, and takes no word.
  pnpm: () => ({ ...NPM, valued: set('-F --filter --filter-prod -C --dir --registry --userconfig --loglevel --reporter --tag --access --otp') }),
  yarn: () => ({ valued: set('--cwd --registry --tag --access --otp --cache-folder --mutex'), where: /^--registry$/ }),
  cargo: () => ({ valued: set('--config -C -Z --color --index --registry --token -a --add -r --remove --version --vers'), where: /^(?:--index|--registry)$/ }),
  gem: () => ({ valued: set('--config-file --host --otp -k --key -a --add -r --remove -p --http-proxy'), where: /^--host$/ }),
  deno: () => ({ valued: set('-c --config --token --import-map --lock --env-file') }),
  dart: () => ({ valued: set('-C --directory --server'), where: /^--server$/ }),
  pod: () => ({ valued: set('--swift-version') }),
  crane: () => ({ valued: set('--platform --image-refs') }),
  skopeo: () => ({
    valued: set(
      '--command-timeout --policy --registries.d --registries-conf --override-arch --override-os --override-variant --tmpdir --user-agent-prefix --additional-tag --authfile --src-authfile --dest-authfile --dest-shared-blob-dir --digestfile --encrypt-layer -f --format --multi-arch --sign-by --sign-by-sigstore --sign-by-sigstore-private-key --sign-by-sq-fingerprint --sign-passphrase-file --sign-identity --src-shared-blob-dir --encryption-key --decryption-key --src-creds --dest-creds --creds --src-cert-dir --dest-cert-dir --cert-dir --src-daemon-host --dest-daemon-host --dest-compress-format --dest-compress-level --src-registry-token --dest-registry-token --registry-token --retry-times --retry-delay --src-username --src-password --dest-username --dest-password --username --password --image-parallel-copies',
    ),
  }),
  buildah: () => ({ valued: set('--log-level --root --runroot --storage-driver --storage-opt --registries-conf --registries-conf-dir --authfile --cert-dir --compression-format --compression-level --creds --digestfile --encrypt-layer --encryption-key -f --format --retry --retry-delay --sign-by') }),
  hf: () => ({ valued: set('--repo-type --revision --include --exclude --delete --commit-message --commit-description --every --token --num-workers') }),
  terraform: () => TERRAFORM,
  tofu: () => TERRAFORM,
  terragrunt: () => TERRAFORM,
  pulumi: () => ({ valued: set('-C --cwd -s --stack --color --logflow -v --verbose --file --profiling --tracing --memprofilerate'), where: /^(?:-s|--stack)$/, file: /^(?:-C|--cwd)$/, variables: ['PULUMI_STACK'], folder: true }),
  rclone: () => ({
    valued: set(
      '--backup-dir --bind --buffer-size --bwlimit --bwlimit-file --ca-cert --checkers --client-cert --client-key --compare-dest --config --contimeout --copy-dest --cutoff-mode --disable --dscp --dump --exclude --exclude-from --exclude-if-present --expect-continue-timeout --expire --files-from --files-from-raw -f --filter --filter-from --header --header-download --header-upload --include --include-from --log-file --log-format --log-level --low-level-retries --max-age --max-backlog --max-delete --max-delete-size --max-depth --max-duration --max-size --max-transfer --metadata-set --min-age --min-size --modify-window --multi-thread-cutoff --multi-thread-streams --order-by --partial-suffix --password-command --retries --retries-sleep --stats --stats-log-level --suffix --temp-dir --timeout --tpslimit --tpslimit-burst --track-renames-strategy --transfers --user-agent',
    ),
  }),
  kubectl: () => KUBECTL,
  oc: () => KUBECTL,
  k: () => KUBECTL,
  gcloud: () => ({
    valued: set(
      '--project --account --configuration --zone --region --location --format --filter --verbosity --image --source --port --memory --cpu --service-account --set-env-vars --update-env-vars --env-vars-file --set-secrets --update-secrets --concurrency --timeout --max-instances --min-instances --platform --tag --revision-suffix --labels --update-labels --vpc-connector --vpc-egress --network --subnet --add-cloudsql-instances --execution-environment --ingress --command --args --function --base-image --version -v --bucket --appyaml --image-url --ignore-file',
    ),
    where: /^(?:--project|--configuration)$/,
    variables: ['CLOUDSDK_CORE_PROJECT'],
  }),
  vercel: () => ({ valued: set('--cwd -S --scope -T --team -t --token -A --local-config -Q --global-config --environment --git-branch --timeout --confirm-name --project --next --limit'), where: /^--project$/ }),
  netlify: () => ({ valued: set('--auth --filter --context --scope -s --site') }),
  wrangler: () => ({ valued: set('-c --config --cwd -e --env --env-file --profile --name --message --tag -J --jurisdiction --project-name --binding --namespace-id --persist-to'), where: /^(?:-e|--env|--name)$/, file: /^(?:-c|--config)$/, variables: ['CLOUDFLARE_ENV'] }),
  firebase: () => ({ valued: set('-P --project --account --token --config -c --database --instance --region --only --except'), where: /^(?:-P|--project)$/ }),
  fly: () => FLY,
  heroku: () => ({ valued: set('-a --app -r --remote -c --confirm -e --extensions'), where: /^(?:-a|--app|-r|--remote)$/, variables: ['HEROKU_APP'], help: H }),
  doctl: () => ({ valued: set('-u --api-url --context -c --config -o --output -t --access-token --trace --http-retry-max --http-retry-wait-max --http-retry-wait-min --interactive --region --tag-name --format'), where: /^--context$/ }),
  supabase: () => ({ valued: set('--db-url --version --workdir --network-id --profile --project-ref --stack -o --output --output-format --dns-resolver -p --password --agent -j --jobs --import-map'), where: /^--project-ref$/, help: H }),
  bq: () => ({ valued: set('--project_id --location --format --dataset_id --job_id --api --bigqueryrc --ca_certificates_file --max_rows_per_request'), where: /^--?project_id$/ }),
  docker: () => ({ valued: DOCKER_VALUED, inside: true, goes: ownEngine }),
  aws: () => ({ valued: new Set([...AWS_VALUED, ...S3_VALUED, ...set('--function-name --zip-file --s3-bucket --s3-key --s3-object-version --image-uri --revision-id --architectures --code-sha256 --description')]), where: /^--profile$/, variables: ['AWS_PROFILE', 'AWS_DEFAULT_PROFILE'] }),
  az: () => ({ valued: set('-g --resource-group -n --name --subscription --ids -o --output --query'), where: /^(?:-g|--resource-group|--subscription)$/ }),
  dropuser: () => ({ inside: true, valued: set('-h --host -p --port -U --username') }),
  pg_restore: () => ({ inside: true, valued: set('-d --dbname -f --file -F --format -I --index -j --jobs -L --use-list -n --schema -N --exclude-schema -P --function -S --superuser -t --table -T --trigger -h --host -p --port -U --username --role --section --filter --compress --restrict-key --transaction-size') }),
  mysqladmin: () => ({ inside: true, valued: set('-h --host -P --port -u --user -S --socket -i --sleep --protocol --defaults-file --defaults-extra-file --default-character-set --connect-timeout --shutdown-timeout -c --count') }),
  mongorestore: () => ({ inside: true, valued: set('--uri -h --host --port -d --db -c --collection -u --username -p --password --authenticationDatabase --authenticationMechanism --nsInclude --nsExclude --nsFrom --nsTo --archive --dir --config --numInsertionWorkersPerCollection -j --numParallelCollections --writeConcern --sslCAFile --sslPEMKeyFile --sslPEMKeyPassword --sslCRLFile --oplogFile --oplogLimit --compressors') }),
  rsync: () => ({ valued: RSYNC_VALUED }),

  // Read on 2026-12-30, the last ones before 0.8.0.
  neon: () => ({ valued: set('--project-id --org-id --branch --api-key --profile --config-dir --context-file -o --output'), where: /^--(?:project-id|branch)$/, help: H }),
  pscale: () => ({ valued: set('--org --config --api-url --service-token --service-token-id -f --format'), help: H }),
  turso: () => ({ valued: set('-c --config-path'), help: H }),
  railway: () => ({ valued: set('-s --service -e --environment -p --project --2fa-code -m --message'), where: /^(?:-e|--environment|-p|--project)$/, help: H }),
  cdk: () => ({
    valued: set(
      '-a --app -c --context --profile --role-arn -r --output -o --plugin -p --proxy --ca-bundle-path --build --toolkit-stack-name --require-approval --parameters --outputs-file -O --tags -t --concurrency --method -m --change-set-name --notification-arns --progress --build-exclude -E --rollback-trigger-alarm-arns --monitoring-time-minutes',
    ),
    where: /^--profile$/,
    variables: AWS_VARIABLES,
    help: H,
  }),
  cdktf: () => ({ valued: set('-a --app -o --output --outputs-file --parallelism --terraform-parallelism --var --var-file --log-level --log-file-directory'), file: /^--var-file$/, help: H }),
  sam: () => ({ valued: set('--config-env --config-file --profile --region --s3-bucket --s3-prefix --stack-name'), where: /^--(?:config-env|profile)$/, file: /^--config-file$/, variables: AWS_VARIABLES, help: /^--help$/ }),
  eksctl: () => ({ valued: set('-n --name -r --region -f --config-file -p --profile --timeout --parallel --pod-eviction-wait-period --cfn-role-arn'), where: /^(?:-p|--profile)$/, file: /^(?:-f|--config-file)$/, variables: AWS_VARIABLES, help: H }),
  argocd: () => ({
    valued: set(
      '-N --app-namespace -p --propagation-policy -l --selector --argocd-context --auth-token --client-crt --client-crt-key --config --controller-name --grpc-web-root-path -H --header --http-retry-max --kube-context --logformat --loglevel --port-forward-namespace --redis-compress --redis-haproxy-name --redis-name --repo-server-name --server --server-crt --server-name --info --label --local --local-repo-root -o --output --project --resource --retry-limit --revision --revisions --source-names --source-positions --strategy --timeout',
    ),
    where: /^(?:-N|--app-namespace|--argocd-context|--kube-context)$/,
    address: /^--server$/,
    help: H,
  }),
  flux: () => ({
    inside: true,
    goes: clusterOf,
    valued: set('-n --namespace --context --cluster --kubeconfig --as --as-group --as-uid --as-user-extra --cache-dir --certificate-authority --client-certificate --client-key --kube-api-burst --kube-api-qps --proxy-url --server --timeout --tls-server-name --token --user'),
    where: /^(?:-n|--namespace|--context|--cluster)$/,
    file: /^--kubeconfig$/,
    variables: ['KUBECONFIG'],
    help: H,
  }),
  vault: () => ({ valued: set('-address -agent-address -namespace -ns -mount -versions -format -ca-cert -ca-path -client-cert -client-key -tls-server-name -wrap-ttl -mfa -header -unlock-key'), where: /^-(?:namespace|ns|mount)$/, address: /^-address$/, addresses: ['VAULT_ADDR'], ...HASHICORP }),
  consul: () => ({ valued: set('-http-addr -token -token-file -datacenter -namespace -partition -ca-file -ca-path -client-cert -client-key -tls-server-name -modify-index'), where: /^-(?:datacenter|namespace|partition)$/, address: /^-http-addr$/, addresses: ['CONSUL_HTTP_ADDR'], ...HASHICORP }),
  nomad: () => ({ valued: set('-address -region -namespace -ca-cert -ca-path -client-cert -client-key -tls-server-name -token -eval-priority'), where: /^-(?:namespace|region)$/, address: /^-address$/, addresses: ['NOMAD_ADDR'], ...HASHICORP }),
  etcdctl: () => ({ inside: true, valued: set('--endpoints --cacert --cert --key --user --password --command-timeout --dial-timeout -w --write-out -d --discovery-srv --keepalive-time --keepalive-timeout'), address: /^--endpoints$/, addresses: ['ETCDCTL_ENDPOINTS'], help: H }),
  influx: () => ({ inside: true, valued: set('-c --active-config --configs-path --host -o --org --org-id -t --token -b --bucket --bucket-id -p --predicate --start --stop -n --name -i --id'), where: /^(?:-c|--active-config|-o|--org)$/, address: /^--host$/, addresses: ['INFLUX_HOST'], help: H }),
  mc: () => ({ valued: set('-C --config-dir --older-than --newer-than --rewind --version-id --vid --enc-kms --enc-s3 --enc-c --resolve --limit-upload --limit-download -H --custom-header'), help: H }),
  s3cmd: () => ({ valued: set('-c --config --access_key --secret_key --access_token --host --host-bucket --region --exclude --exclude-from --rexclude --rexclude-from --include --include-from --rinclude --rinclude-from'), address: /^--host$/, help: H }),
  azcopy: () => ({
    valued: set('--from-to --include-path --exclude-path --include-pattern --exclude-pattern --list-of-files --list-of-versions --delete-snapshots --permanent-delete --trailing-dot --log-level --output-type --output-level --cap-mbps --trusted-microsoft-suffixes'),
    help: H,
  }),
  flyway: () => ({ inside: true, valued: new Set(), where: /^-environment$/, file: /^-configFiles$/, address: /^-(?:environments\.[\w-]+\.)?url$/, addresses: ['FLYWAY_URL'], help: /^-(?:\?|h|help)$/, oneDash: true }),
  liquibase: () => ({ inside: true, valued: set('--url --username --password --defaults-file --changelog-file --default-schema-name --default-catalog-name --driver --driver-properties-file --classpath --schemas --log-level --search-path'), file: /^--defaults-file$/, address: /^--url$/, addresses: ['LIQUIBASE_COMMAND_URL'], help: H }),
  convex: () => ({ valued: set('--cmd --cmd-url-env-var-name --preview-run --preview-name --preview-create --env-file --url --admin-key --message --table --format --component --deployment --deployment-name --typecheck --codegen'), help: H }),
  eas: () => ({ valued: set('-m --message -p --platform --branch --channel --input-dir --private-key-path --environment --rollout-percentage -g --groups -e --profile --id --path --url --what-to-test'), help: /^--help$/ }),
  php: () => ARTISAN,
  artisan: () => ARTISAN,
  sst: () => ({ valued: set('--stage --target --exclude --config'), where: /^--stage$/, variables: ['SST_STAGE', ...AWS_VARIABLES], help: /^--help$/ }),
  serverless: () => ({ valued: set('-s --stage -r --region --aws-profile -c --config -p --package --param --org --app -f --function -n --name'), where: /^(?:-s|--stage|--aws-profile)$/, file: /^(?:-c|--config)$/, variables: AWS_VARIABLES, help: H }),
  copilot: () => ({ valued: set('-a --app -e --env -n --name --profile --region --resource-tags --tag --aws-access-key-id --aws-secret-access-key --aws-session-token'), where: /^(?:-e|--env|--profile)$/, variables: AWS_VARIABLES, help: H }),
  'ansible-playbook': () => ({
    valued: set(
      '-i --inventory --inventory-file -l --limit -e --extra-vars -t --tags --skip-tags -u --user -c --connection -f --forks -M --module-path -T --timeout --vault-id --vault-password-file --vault-pass-file --private-key --key-file --become-method --become-user --become-password-file --become-pass-file --connection-password-file --conn-pass-file --start-at-task --ssh-common-args --ssh-extra-args --scp-extra-args --sftp-extra-args',
    ),
    help: H,
  }),
  gsutil: () => ({ valued: set('-h -o -u -a -x -j') }),
  stripe: () => ({ valued: set('--api-key --color --config --device-name --log-level -p --project-name -d --data -e --expand -i --idempotency -v --stripe-version --stripe-account --stripe-context -H --request-header'), help: H }),
  knex: () => ({ valued: set('--env --knexfile --knexpath --cwd --client --connection --migrations-directory --migrations-table-name'), where: /^--env$/, file: /^--knexfile$/, address: /^--connection$/, ...NODE_DATABASE, help: H }),
  sequelize: () => ({ valued: set('--env --config --options-path --migrations-path --seeders-path --models-path --url --to --name --seed'), where: /^--env$/, file: /^--config$/, address: /^--url$/, ...NODE_DATABASE, help: /^--help$/ }),
  typeorm: () => ({ valued: set('-d --dataSource -t --transaction'), file: /^(?:-d|--dataSource)$/, ...NODE_DATABASE, help: H }),
  'drizzle-kit': () => ({ valued: set('--config --dialect --schema --url --driver --tablesFilter --schemaFilter --extensionsFilters'), file: /^--config$/, address: /^--url$/, ...NODE_DATABASE, help: H }),
  python: () => DJANGO,
  'manage.py': () => DJANGO,
  'django-admin': () => DJANGO,
  mix: () => ({ inside: true, valued: set('-r --repo -n --step --to --to-exclusive --migrations-path --prefix --pool-size --log-level'), variables: ['MIX_ENV'], addresses: ['DATABASE_URL'] }),
}

/** Whether the name of a machine or a cluster can say that a command of this tool is for staging (Tool.inside). */
export const worksInside = (name: string): boolean => TOOLS[name]?.().inside === true

/** Another name of the same program, or of the package that brings it. */
const NAMES: Record<string, string> = {
  'huggingface-cli': 'hf', flutter: 'dart', vc: 'vercel', ntl: 'netlify', 'netlify-cli': 'netlify', flyctl: 'fly', podman: 'docker', 'mariadb-admin': 'mysqladmin', 'firebase-tools': 'firebase',
  neonctl: 'neon', 'aws-cdk': 'cdk', 'cdktf-cli': 'cdktf', mcli: 'mc', 'eas-cli': 'eas', sls: 'serverless', 'sequelize-cli': 'sequelize', 'typeorm-ts-node-commonjs': 'typeorm', 'typeorm-ts-node-esm': 'typeorm', django: 'django-admin',
}

// ── one command ─────────────────────────────────────────────────────────────

interface Call {
  c: ShellCommand
  tool: Tool
  argv: string[]
  /** The words behind the verb. */
  rest: string[]
  /** What a selection earlier on the line says (`pulumi stack select dev && …`). */
  moved: string | undefined
  /** The machine or the cluster that it is started on, by its name. */
  behind: string | undefined
  /** The same as a place. null = on this machine. */
  around: Around | null
  cwd: string | undefined
}

const DRY = { long: '--dry-run', values: /^(?:true|1|t)$/i }
const KUBECTL_DRY = { long: '--dry-run', values: /^(?:client|server|true)$/ }
const has = (argv: string[], option: RegExp): boolean => argv.some((w) => option.test(w))
/** `-t`, `--table`, `-t=true`, not `-t=false`. */
const isSet = (argv: string[], option: RegExp): boolean => argv.some((w) => option.test(w.replace(/=.*$/, '')) && !/=(?:false|0|f)$/i.test(w))

/** The addresses that the line names: `--host http://localhost:8086`, `VAULT_ADDR=…`, `DATABASE_URL=…`. */
function addressesOf({ tool, argv, c }: Call): string[] {
  const given = tool.address ? valuesOf(argv, tool.address) : []
  return given.length > 0 ? given : (tool.addresses ?? []).flatMap((v) => c.places?.[v] ?? [])
}
/** A database in memory or in a file: `jdbc:h2:mem:shop`, `jdbc:sqlite:dev.db`. */
const IN_FILE_RE = /^(?:h2:(?!tcp:|ssl:)|sqlite:|hsqldb:(?:mem|file|res):|duckdb:)/i
const IN_MEMORY_RE = /^(?:(?:h2|hsqldb):mem:|sqlite::memory:)/i
/** Nowhere = the machine that the command runs on, when that is another one. */
const NOWHERE: DatabasePlace = 'unsaid'
/** Where an address leads. For `ssh web1 "vault … -address=http://127.0.0.1:8200"` that is web1, and the address has said nothing. */
function placeOfAddress(address: string, { around }: Call): { place: DatabasePlace; name: string } {
  const url = address.replace(/^jdbc:/i, '').replace(/^oracle:\w+:@(?:\/\/)?/i, 'x://').replace(/;.*$/, '')
  const seen = (place: DatabasePlace): DatabasePlace => (around === null ? place : seenFrom({ ...around, place: NOWHERE }, place, url))
  // On another machine the name of the file counts, as with `sqlite3 dev.db`.
  if (IN_FILE_RE.test(url)) return { place: IN_MEMORY_RE.test(url) ? 'here' : seen('here'), name: around === null ? '' : url.replace(/^.*[:/]/, '') }
  const { place, name } = ofDatabaseUrl(/:\/\/|^\$/.test(url) ? url : 'x://' + url)
  return { place: seen(place), name }
}
/** What an address says, in words that the table knows. `jdbc:postgresql://localhost:5432/shop_dev` → `localhost`, `staging`. */
function ofAddress(address: string, k: Call): string[] {
  const { place, name } = placeOfAddress(address, k)
  return [{ here: 'localhost', tryout: 'staging', production: 'production' }[place as string] ?? '', isProduction(name) ? 'production' : isOtherName(name) ? 'staging' : ''].filter((w) => w !== '')
}
/** Everything that has an address on the line is on this machine. */
const isAtHome = (k: Call): boolean => {
  const said = addressesOf(k).map((a) => ofAddress(a, k))
  return said.length > 0 && said.every((words) => words.includes('localhost') && !words.includes('production'))
}
/**
 * What the machine or the cluster says that the command runs in. Production
 * always counts. That it is staging counts for a tool that works on that
 * machine (Tool.inside), and only while the command does not lead away from it:
 * `ssh staging "vault kv delete -address=https://vault.example.com secret/a"`.
 */
function ofPlace(k: Call): string[] {
  if (k.behind === undefined) return []
  if (isProduction(k.behind)) return [k.behind]
  if (!k.tool.inside || k.tool.goes?.(k) !== undefined || addressesOf(k).some((a) => placeOfAddress(a, k).place !== NOWHERE)) return []
  return [k.behind]
}

/** The options, the variables and the selection that say which environment is meant. */
function said(k: Call): string[] {
  const { tool, argv, moved, c } = k
  const options = tool.where ? valuesOf(argv, tool.where) : []
  const variables = options.length > 0 ? [] : (tool.variables ?? []).flatMap((v) => c.places?.[v] ?? []).map(lastPart)
  // Not `~/dev`, where many people have all their projects.
  const folder = tool.folder && typeof c.dir === 'string' && insideProject(c.dir) ? [lastPart(c.dir)] : []
  return [...options, ...variables, ...folder, ...addressesOf(k).flatMap((a) => ofAddress(a, k)), ...(tool.file ? valuesOf(argv, tool.file).map(lastPart) : []), ...(options.length === 0 && moved !== undefined ? [moved] : []), ...ofPlace(k)]
}

// ── the names of what is changed ────────────────────────────────────────────

/** They say nothing. */
const none = (): string[] => []
const every = (k: Call): string[] => k.rest
const files = (k: Call): string[] => k.rest.map(lastPart)
/** `remote:bucket/a/b`: the remote and the bucket. */
const bucketOf = (word: string): string => /^:?[^:/]*:\/?[^/]*/.exec(word)?.[0] ?? word
/** `project:dataset.table`: not the name of the table. */
const datasetOf = (word: string): string => word.replace(/(?<=.)\.[^.]*$/, '')
const optionsNamed = (names: RegExp) => (k: Call): string[] => valuesOf(k.argv, names)

// ── where else it can go ────────────────────────────────────────────────────

/** The registry that `skopeo` and `buildah` write to. undefined = a folder, a file or the images of this machine. */
const registryOf = (to: string | undefined): string | undefined => (to === undefined ? '' : /^docker:\/\//.test(to) ? to : /^(?:containers-storage|dir|docker-archive|docker-daemon|oci|oci-archive|ostree|sif|tarball):/.test(to) ? undefined : to)
const goesToRegistry = (to: string | undefined): boolean => {
  const registry = registryOf(to)
  return registry !== undefined && !isOwnRegistry(registry)
}

/** `rclone sync remote:b ./data`: into a folder of the project, or a temporary one. */
const intoOwnFolder = (k: Call): boolean => k.rest.length === 2 && !/^[^/\\]+:/.test(k.rest[1]) && k.c.dir !== null && /^(?:inside|temporary)$/.test(whereLies(k.rest[1], k.c.dir, k.cwd))

/** Without a name of an environment, all of them, or the one that is asked for: production is one of these. */
const environmentsOf = (k: Call, names: string[]): boolean => names.length === 0 || names.some((n) => !/^(?:dev|development|preview|deploy-preview|branch-deploy|branch:.*)$/i.test(n) && !isOther(n))
/** `--context production deploy-preview` */
function contextsOf(argv: string[]): string[] {
  const at = argv.findIndex((w) => /^--context(?:=|$)/.test(w))
  if (at < 0) return []
  const end = argv.findIndex((w, k) => k > at && w.startsWith('-'))
  return [...(argv[at].includes('=') ? [argv[at].slice('--context='.length)] : []), ...argv.slice(at + 1, end < 0 ? undefined : end)]
}

/** `--remote=staging`: the value stands only behind `=`. */
const remotesOf = ({ argv }: Call): string[] => argv.flatMap((w) => /^--remote=(.+)$/.exec(w)?.[1] ?? [])

/** `supabase db push`: to the linked project, or since version 3 only with `--remote`. The version is not on the line. */
function pushesSchema({ argv }: Call): boolean {
  if (isSet(argv, /^--local$/)) return false
  const to = valueOf(argv, /^--db-url$/) ?? argv.map((w) => /^--remote=(.+)$/.exec(w)?.[1]).find(Boolean)
  if (to === undefined) return true
  if (!to.includes('://') && !to.startsWith('$')) return !isOther(to)
  const target = ofDatabaseUrl(to)
  return !['here', 'tryout'].includes(target.place) || isProduction(target.name)
}

/** `docker --context prod …`: an engine that is not on this machine. */
function ownEngine({ argv, c, moved }: Call): string | undefined {
  // plain-line.ts puts the options of docker itself behind the words.
  const engine = engineSaid({ ...c, argv }, argv.findIndex((w) => /^(?:node|config|secret)$/.test(w))) ?? moved
  return engine !== undefined && !isOwnEngine(engine) ? engine : undefined
}
/** The same, or the one of the machine that it runs on: `ssh prod-1 "docker …"`. */
const engineOf = (k: Call): string | undefined => ownEngine(k) ?? k.behind

/** The databases that a client is told to work on: production, and not one of this machine. */
function onProduction({ around }: Call, hosts: Array<string | undefined>, urls: Array<string | undefined>, names: Array<string | undefined>): boolean {
  const targets = urls.filter((u): u is string => u !== undefined && /:\/\/|^\$/.test(u)).map((by) => ({ ...ofDatabaseUrl(by), by }))
  // `rs0/db1.example.com:27017,db2…`
  const machines = hosts.filter((h) => h !== undefined).map((h) => h.replace(/^[\w-]+\/(?=\w)/, '').replace(/:\d+(?:,.*)?$/, '')).map((by) => ({ place: databasePlace(by), by }))
  const said = [...machines, ...targets].filter((t) => t.place !== 'unsaid')
  const places = said.length > 0 ? said.map((t) => seenFrom(around, t.place, t.by)) : [seenFrom(around, 'unsaid')]
  if (places.includes('production')) return true
  if (places.includes('here') || places.includes('tryout')) return false
  return [...names, ...targets.map((t) => t.name)].some((n) => n !== undefined && !/^[a-z][\w+.-]*:\/\//i.test(n) && isProduction(n))
}
const postgres = (k: Call, names: string[]): boolean => {
  const base = valueOf(k.argv, /^(?:-d|--dbname)$/)
  return onProduction(k, [valueOf(k.argv, /^(?:-h|--host)$/) ?? k.c.places?.PGHOST ?? k.c.places?.PGHOSTADDR], [base], [base, ...names])
}

const REMOTE_RE = /^(?:rsync:\/\/)?(?:[^@/\s]*@)?([\w.-]{2,}|\[[^\]]+\]|\$\{?\w+\}?)(?::\d+(?=\/))?(?:::?|(?=\/))(.*)$/
/** `rsync --delete dist/ prod:web/`: what is there and not here is gone. Also a folder of this machine, outside the project. */
function mirrorsToProduction({ c, rest, cwd }: Call): boolean {
  const to = rest[rest.length - 1]
  if (rest.length < 2) return false
  const isRemote = to.startsWith('rsync://') || (to.split('/')[0].includes(':') && !/^[A-Za-z]:[\\/]/.test(to))
  if (!isRemote) return isProduction(to) && whereLies(to, c.dir ?? undefined, cwd) === 'outside'
  const [, host = '', folder = ''] = REMOTE_RE.exec(to) ?? []
  if (databasePlace(host) === 'here' || /^\/?tmp(?:\/|$)/.test(folder)) return false
  return isProduction(folder) ? !isOtherName(host) : isProduction(host) && !isOtherName(folder)
}

/** `-f environment=production`, `-c stage=dev`, `-e "env=staging region=eu"` */
const settingsIn = (names: RegExp) => (k: Call): string[] =>
  // `{"env":"production"}`
  valuesOf(k.argv, names).flatMap((v) => v.replace(/["'{},]+/g, ' ').replace(/\s+:\s*/g, '=').split(/\s+/)).flatMap((w) => /^[\w@/:.-]*(?:env|environment|stage|target|tier)=(.*)$/i.exec(w)?.[1] ?? [])

/** `ShopDevStack` → `Shop-Dev-Stack`: in the CDK a stack is a class. */
const stacksOf = (k: Call): string[] => k.rest.map((w) => w.replace(/(?<=[a-z\d])(?=[A-Z])/g, '-'))
/** `flux delete kustomization web`, `flux delete source git web`, `flux delete ks/web`: without the kind. */
const fluxNames = ({ rest }: Call): string[] => rest.slice(/^(?:source|image)$/.test(rest[0] ?? '') ? 2 : rest.length > 1 ? 1 : 0)
/** `local/shop/a`: the server and the bucket. In the configuration that `mc` makes, `local` is this machine. Without a server it is a folder. */
const minioNames = (k: Call): string[] =>
  k.rest.map((w) => {
    if (/^[./~\\]|^[A-Za-z]:/.test(w)) return k.c.dir !== null && /^(?:inside|temporary)$/.test(whereLies(w, k.c.dir, k.cwd)) ? 'localhost' : 'folder'
    const [server, bucket = ''] = w.split('/')
    return isOther(server) ? 'localhost' : `${server}/${bucket}`
  })
/** `https://shop.blob.core.windows.net/files?sv=…`: without the key in it. */
const blobNames = (k: Call): string[] => k.rest.slice(0, 1).map((w) => (w.includes('://') && ofUrl(w).place === 'here' ? 'localhost' : w.replace(/[?#].*$/, '')))
/** `-i inventories/production/hosts`, `--limit 'web:!production'`, `-e env=production` */
const inventoriesOf = (k: Call): string[] => [
  ...valuesOf(k.argv, /^(?:-i|--inventory|--inventory-file)$/).map(lastTwo),
  ...valuesOf(k.argv, /^(?:-l|--limit)$/).map((v) => v.split(/[:,]/).filter((p) => !p.startsWith('!')).join(',')),
  ...settingsIn(/^(?:-e|--extra-vars)$/)(k),
]
const lastTwo = (file: string): string => file.split(/[\\/]/).slice(-2).join('/')
/** Laravel asks before it empties a database in production, unless it is told not to: https://laravel.com/docs/12.x/migrations */
const isForced = (k: Call): boolean => k.argv.includes('--force') || said(k).some(isProduction)

// ── the table ───────────────────────────────────────────────────────────────

interface Row {
  tool: string
  /** The words of the command, as the beginning of a regular expression. */
  verb: string
  stops: 'always' | 'production'
  rule: ListedRule
  /** The names of what is changed, where they say which environment it is. */
  names?: (k: Call) => string[]
  /** What says the environment besides the options of the tool. */
  also?: (k: Call) => string[]
  /** Only then. */
  when?: (k: Call) => boolean
  /** Whether the line says production, where options and names of the tool do not tell. */
  says?: (k: Call) => boolean
  /** The dry run that the tool documents. */
  dry?: { long: string; short?: string; values?: RegExp }
}

/** The lines of the table, for the tools that stand in front of them: a section is only made for a line with one of its tools. */
export const SECTIONS: Array<[tools: string, rows: () => Row[]]> = [
  // GitHub, GitLab
  ['gh glab', () => [
    { tool: 'gh', verb: 'release delete(?:-asset)?|issue delete', stops: 'always', rule: 'hosted-repo-delete' },
    { tool: 'glab', verb: 'release delete', stops: 'always', rule: 'hosted-repo-delete' },
    { tool: 'gh', verb: 'workflow run', stops: 'production', rule: 'deploy-to-production', names: (k) => k.rest.slice(0, 1), also: settingsIn(/^(?:-f|--raw-field|-F|--field)$/) },

    { tool: 'gh', verb: 'secret (?:delete|remove)', stops: 'always', rule: 'cloud-resource-delete', also: optionsNamed(/^(?:-e|--env)$/) },
  ]],

  // Packages: what others install, and who may change it
  ['npm pnpm yarn cargo gem deno dart pod hf', () => [
    { tool: 'npm|pnpm', verb: '(?:un)?depr(?:e(?:c(?:a(?:te?)?)?)?)?', stops: 'always', rule: 'npm-publish', dry: DRY },
    { tool: 'npm|pnpm', verb: 'dist-?t(?:ags?)? (?:add|a|set|s|rm|r|del|d|remove)', stops: 'always', rule: 'npm-publish' },
    { tool: 'npm|pnpm', verb: 'access (?:set|grant|revoke|public|restricted|2fa-(?:not-)?required)|(?:owner|author) (?:add|rm|remove)|team destroy', stops: 'always', rule: 'npm-publish' },
    { tool: 'yarn', verb: '(?:npm )?tag (?:add|rm|remove)|owner (?:add|rm|remove)|team destroy', stops: 'always', rule: 'npm-publish' },
    { tool: 'cargo', verb: 'owner', stops: 'always', rule: 'npm-publish', when: (k) => has(k.argv, /^(?:--(?:add|remove)(?:=|$)|-[ar])/) },
    { tool: 'cargo', verb: 'yank', stops: 'always', rule: 'npm-publish', when: (k) => k.argv.includes('--undo') },
    { tool: 'gem', verb: 'own(?:er?)?', stops: 'always', rule: 'npm-publish', when: (k) => has(k.argv, /^(?:--(?:add|remove)(?:=|$)|-[ar])/) },
    { tool: 'deno', verb: 'publish', stops: 'always', rule: 'npm-publish', dry: { long: '--dry-run' } },
    { tool: 'dart', verb: 'pub (?:publish|lish)', stops: 'always', rule: 'npm-publish', dry: { long: '--dry-run', short: 'n' } },
    { tool: 'pod', verb: 'trunk (?:push|delete|deprecate)', stops: 'always', rule: 'npm-publish' },
    { tool: 'hf', verb: 'upload(?:-large-folder)?', stops: 'always', rule: 'npm-publish', names: (k) => k.rest.slice(0, 1) },
  ]],

  // Images
  ['crane skopeo buildah', () => [
    { tool: 'crane', verb: 'push', stops: 'always', rule: 'docker-push', names: (k) => k.rest.slice(1, 2), when: (k) => !isOwnRegistry(k.rest[1]) },
    { tool: 'crane', verb: 'delete', stops: 'always', rule: 'docker-push', names: every, when: (k) => !isOwnRegistry(k.rest[0]) },
    { tool: 'skopeo', verb: 'copy', stops: 'always', rule: 'docker-push', names: (k) => k.rest.slice(-1), when: (k) => goesToRegistry(k.rest[k.rest.length - 1]) },
    { tool: 'skopeo', verb: 'delete', stops: 'always', rule: 'docker-push', names: every, when: (k) => goesToRegistry(k.rest[0]) },
    { tool: 'buildah', verb: 'push', stops: 'always', rule: 'docker-push', names: (k) => k.rest.slice(-1), when: (k) => goesToRegistry(k.rest[k.rest.length - 1]) },
  ]],

  // Infrastructure and its state
  ['terraform tofu terragrunt pulumi cdk cdktf', () => [
    { tool: 'terraform|tofu|terragrunt', verb: '(?:run-all |run )?refresh', stops: 'always', rule: 'terraform-apply-or-destroy' },
    { tool: 'terraform|tofu|terragrunt', verb: '(?:run )?workspace delete', stops: 'always', rule: 'iac-state-surgery', names: every },
    { tool: 'pulumi', verb: 'stack import', stops: 'always', rule: 'iac-state-surgery' },
    { tool: 'pulumi', verb: 'stack (?:rm|remove)', stops: 'always', rule: 'iac-state-surgery', names: every },
    // `urn:pulumi:dev::shop::…`: the stack stands in it.
    { tool: 'pulumi', verb: 'state (?:rm|remove|delete)', stops: 'always', rule: 'iac-state-surgery', names: (k) => k.rest.map((w) => /^urn:pulumi:([^:]*)::/.exec(w)?.[1] ?? w) },
    { tool: 'pulumi', verb: 'cancel', stops: 'production', rule: 'iac-state-surgery', names: every },
    // `--method prepare-change-set` makes a change set, so it is no dry run.
    { tool: 'cdk', verb: 'deploy|destroy', stops: 'always', rule: 'terraform-apply-or-destroy', names: stacksOf, also: settingsIn(/^(?:-c|--context)$/) },
    { tool: 'cdktf', verb: 'deploy|apply|destroy', stops: 'always', rule: 'terraform-apply-or-destroy', names: stacksOf },
  ]],

  // Kubernetes and containers
  ['kubectl oc k docker argocd flux', () => [
    { tool: 'kubectl|oc|k', verb: '(?:adm )?drain', stops: 'always', rule: 'kubectl-delete-broad', names: every, dry: KUBECTL_DRY },
    { tool: 'kubectl|oc|k', verb: 'create|expose|run|(?:adm )?taint', stops: 'production', rule: 'kubernetes-apply-prod', names: (k) => [...k.rest.filter((w) => !w.includes('=')), ...valuesOf(k.argv, /^(?:-f|--filename|-k|--kustomize)$/)], when: (k) => !k.argv.includes('create') || has(k.argv, /^(?:-f|--filename|-k|--kustomize)/), dry: KUBECTL_DRY },
    { tool: 'docker', verb: '(?:node|config|secret) (?:rm|remove)', stops: 'production', rule: 'deploy-to-production', names: (k) => (engineOf(k) === undefined ? [] : k.rest), also: (k) => [engineOf(k) ?? ''], when: (k) => engineOf(k) !== undefined },

    { tool: 'argocd', verb: 'app delete', stops: 'always', rule: 'cloud-resource-delete', names: every },
    { tool: 'argocd', verb: 'app sync', stops: 'production', rule: 'kubernetes-apply-prod', names: (k) => [...k.rest, ...valuesOf(k.argv, /^--project$/)], also: settingsIn(/^(?:-l|--selector)$/), dry: DRY },
    { tool: 'flux', verb: 'delete', stops: 'always', rule: 'cloud-resource-delete', names: fluxNames },
  ]],

  // Clouds and hosting: a new version that users get, or an old one
  ['gcloud az vercel heroku firebase fly aws rsync supabase railway convex eas sst serverless copilot ansible-playbook gsutil', () => [
    { tool: 'gcloud', verb: '(?:(?:alpha|beta) )?(?:run|app) deploy', stops: 'always', rule: 'deploy-to-production', names: files },
    { tool: 'gcloud', verb: '(?:(?:alpha|beta) )?compute instances (?:stop|reset)', stops: 'production', rule: 'deploy-to-production', names: every },
    { tool: 'az', verb: 'vm restart', stops: 'production', rule: 'deploy-to-production', names: optionsNamed(/^(?:-n|--name|--ids)$/) },
    { tool: 'vercel', verb: '(?:promote|rollback)(?! status(?: |$))', stops: 'always', rule: 'deploy-to-production' },
    { tool: 'vercel', verb: 'alias(?:es)? (?:rm|remove)', stops: 'always', rule: 'deploy-to-production', names: every },
    { tool: 'heroku', verb: '(?:releases:)?rollback', stops: 'always', rule: 'deploy-to-production' },
    { tool: 'firebase', verb: 'hosting:disable', stops: 'always', rule: 'deploy-to-production' },
    { tool: 'fly', verb: 'apps? restart|scale (?:count|vm|memory)', stops: 'production', rule: 'deploy-to-production', names: every },
    { tool: 'aws', verb: 'lambda (?:update-function-code|publish-version)', stops: 'production', rule: 'deploy-to-production', names: optionsNamed(/^--function-name$/), when: (k) => !(k.argv.includes('update-function-code') && k.argv.includes('--dry-run') && !k.argv.includes('--no-dry-run')) },
    { tool: 'aws', verb: 's3 sync', stops: 'production', rule: 'deploy-to-production', names: (k) => k.rest.slice(1, 2), when: (k) => k.argv.includes('--delete') && /^s3:/i.test(k.rest[1] ?? ''), dry: { long: '--dryrun' } },
    { tool: 'rsync', verb: '', stops: 'production', rule: 'deploy-to-production', when: (k) => has(k.argv, /^--del(?:ete(?:-\w+)*)?$/), says: mirrorsToProduction, dry: { long: '--dry-run', short: 'n' } },

    { tool: 'supabase', verb: 'functions deploy', stops: 'always', rule: 'deploy-to-production', also: remotesOf },
    { tool: 'railway', verb: 'down', stops: 'always', rule: 'deploy-to-production', names: optionsNamed(/^(?:-s|--service)$/) },
    { tool: 'railway', verb: 'up', stops: 'production', rule: 'deploy-to-production', names: optionsNamed(/^(?:-s|--service)$/) },
    // Without a key for a preview it goes to production, also from a project that develops on another deployment.
    { tool: 'convex', verb: 'deploy', stops: 'always', rule: 'deploy-to-production', when: (k) => !has(k.argv, /^--preview-(?:name|create)(?:=|$)/), dry: { long: '--dry-run' } },
    { tool: 'eas', verb: 'submit|build:submit', stops: 'always', rule: 'deploy-to-production', also: optionsNamed(/^(?:-e|--profile)$/) },
    { tool: 'eas', verb: 'update', stops: 'production', rule: 'deploy-to-production', also: optionsNamed(/^--(?:branch|channel|environment)$/) },
    { tool: 'sst', verb: 'deploy', stops: 'production', rule: 'deploy-to-production' },
    { tool: 'serverless', verb: 'deploy(?! list(?: |$))', stops: 'production', rule: 'deploy-to-production' },
    { tool: 'copilot', verb: '(?:(?:svc|job|env|pipeline) )?deploy', stops: 'production', rule: 'deploy-to-production', names: optionsNamed(/^(?:-n|--name|-a|--app)$/) },
    { tool: 'ansible-playbook', verb: '', stops: 'production', rule: 'deploy-to-production', names: (k) => k.rest.map(lastTwo), also: inventoriesOf, when: (k) => !has(k.argv, /^--(?:syntax-check|list-(?:hosts|tasks|tags)|version)$/), dry: { long: '--check', short: 'C' } },
    { tool: 'gsutil', verb: 'rsync', stops: 'production', rule: 'deploy-to-production', names: (k) => k.rest.slice(1, 2), when: (k) => /^gs:/i.test(k.rest[1] ?? '') && asksFor(k.argv.slice(1), { long: '-d', short: 'd', valued: k.tool.valued }), dry: { long: '-n', short: 'n' } },
  ]],

  // The same: what is taken away
  ['vercel netlify wrangler firebase fly doctl bq rclone heroku supabase neon pscale turso railway sam eksctl sst serverless copilot vault consul etcdctl nomad mc s3cmd azcopy stripe', () => [
    { tool: 'vercel', verb: 'rm|remove|projects? (?:rm|remove|delete)', stops: 'always', rule: 'cloud-resource-delete', names: every },
    { tool: 'vercel', verb: 'env (?:rm|remove)', stops: 'always', rule: 'cloud-resource-delete', when: (k) => environmentsOf(k, [...k.rest.slice(1, 2), ...valuesOf(k.argv, /^--environment$/).flatMap((v) => v.split(','))]) },
    { tool: 'netlify', verb: 'sites:delete', stops: 'always', rule: 'cloud-resource-delete', names: every },
    { tool: 'netlify', verb: 'env:(?:set|unset)', stops: 'always', rule: 'cloud-resource-delete', when: (k) => environmentsOf(k, contextsOf(k.argv)) },
    { tool: 'wrangler', verb: 'delete', stops: 'always', rule: 'cloud-resource-delete', dry: DRY },
    { tool: 'wrangler', verb: '(?:versions |pages )?secret delete', stops: 'always', rule: 'cloud-resource-delete', names: optionsNamed(/^--project-name$/) },
    { tool: 'wrangler', verb: '(?:pages project|r2 bucket) delete', stops: 'always', rule: 'cloud-resource-delete', names: every },
    { tool: 'firebase', verb: 'functions:(?:delete|secrets:destroy)|firestore:databases:delete|database:remove', stops: 'always', rule: 'cloud-resource-delete' },
    { tool: 'firebase', verb: 'firestore:delete', stops: 'always', rule: 'cloud-resource-delete', when: (k) => databasePlace(k.c.places?.FIRESTORE_EMULATOR_HOST?.replace(/:\d+$/, '')) !== 'here' },
    { tool: 'fly', verb: '(?:machines?|m) (?:destroy|rm|remove)|(?:volumes?|vol|v) (?:destroy|rm|delete)', stops: 'always', rule: 'cloud-resource-delete' },
    { tool: 'doctl', verb: '(?!auth )(?:(?!(?:get|list|ls|create|c|update|u|show|logs) )[\\w-]+ ){1,3}(?:delete(?:-[\\w-]+)?|del|d|rm|remove|destroy)', stops: 'always', rule: 'cloud-resource-delete', names: every },
    { tool: 'bq', verb: 'rm', stops: 'always', rule: 'cloud-resource-delete', names: (k) => k.rest.map(isSet(k.argv, /^--?(?:d|dataset)$/) ? String : datasetOf) },
    { tool: 'rclone', verb: 'sync', stops: 'always', rule: 'cloud-resource-delete', names: (k) => k.rest.slice(1, 2).map(bucketOf), when: (k) => !intoOwnFolder(k), dry: { ...DRY, short: 'n' } },
    { tool: 'rclone', verb: 'delete|purge', stops: 'always', rule: 'cloud-resource-delete', names: (k) => k.rest.map(bucketOf), dry: { ...DRY, short: 'n' } },
    { tool: 'heroku', verb: 'addons:destroy', stops: 'always', rule: 'cloud-resource-delete', names: every },
    { tool: 'heroku', verb: 'config:(?:unset|remove)', stops: 'always', rule: 'cloud-resource-delete' },
    { tool: 'supabase', verb: '(?:projects|branches) delete', stops: 'always', rule: 'cloud-resource-delete', names: every, also: remotesOf },
    { tool: 'supabase', verb: 'functions delete', stops: 'always', rule: 'cloud-resource-delete', also: remotesOf },
    { tool: 'supabase', verb: 'secrets unset', stops: 'always', rule: 'cloud-resource-delete', also: remotesOf, dry: { long: '--dry-run' } },
    { tool: 'neon', verb: '(?:projects?|branch(?:es)?|(?:postgres )?(?:databases?|db)) delete', stops: 'always', rule: 'cloud-resource-delete', names: every },
    // `pscale branch delete shop dev`: the database and its branch.
    { tool: 'pscale', verb: '(?:database|db|branch) (?:delete|rm)', stops: 'always', rule: 'cloud-resource-delete', names: (k) => [k.rest.join('/')] },
    { tool: 'turso', verb: 'db destroy', stops: 'always', rule: 'cloud-resource-delete', names: every },
    { tool: 'railway', verb: 'delete|rm|remove', stops: 'always', rule: 'cloud-resource-delete' },
    { tool: 'sam', verb: 'delete', stops: 'always', rule: 'cloud-resource-delete', names: optionsNamed(/^--stack-name$/) },
    { tool: 'eksctl', verb: 'delete cluster', stops: 'always', rule: 'cloud-resource-delete', names: (k) => [...k.rest, ...valuesOf(k.argv, /^(?:-n|--name)$/)] },
    { tool: 'sst', verb: 'remove', stops: 'production', rule: 'cloud-resource-delete' },
    { tool: 'serverless', verb: 'remove', stops: 'production', rule: 'cloud-resource-delete' },
    { tool: 'copilot', verb: '(?:(?:svc|job|env|app|pipeline|task) )?delete', stops: 'production', rule: 'cloud-resource-delete', names: optionsNamed(/^(?:-n|--name|-a|--app)$/) },
    { tool: 'wrangler', verb: 'd1 delete', stops: 'always', rule: 'cloud-resource-delete', names: every },
    // Up to 3.59 with a colon. `kv key` was for the store of Cloudflare up to 3.x, and is for the one of this machine since 4: the version is not on the line.
    { tool: 'wrangler', verb: 'kv[: ]namespace delete', stops: 'always', rule: 'cloud-resource-delete', names: (k) => [...k.rest, ...valuesOf(k.argv, /^--binding$/)], when: (k) => !isSet(k.argv, /^--preview$/) },
    { tool: 'wrangler', verb: 'kv[: ]key delete', stops: 'always', rule: 'cloud-resource-delete', names: optionsNamed(/^--binding$/), when: (k) => !isSet(k.argv, /^--(?:local|preview)$/) },
    { tool: 'vault', verb: 'kv (?:delete|destroy|metadata delete)|secrets disable', stops: 'always', rule: 'cloud-resource-delete', names: every },
    { tool: 'consul', verb: 'kv delete', stops: 'always', rule: 'cloud-resource-delete', names: every, when: (k) => isSet(k.argv, /^-recurse$/) },
    { tool: 'etcdctl', verb: 'del', stops: 'always', rule: 'cloud-resource-delete', names: every, when: (k) => isSet(k.argv, /^--prefix$/) },
    { tool: 'nomad', verb: '(?:job )?stop', stops: 'always', rule: 'cloud-resource-delete', names: every, when: (k) => isSet(k.argv, /^-purge$/) },
    { tool: 'mc', verb: 'rb', stops: 'always', rule: 'cloud-resource-delete', names: minioNames, when: (k) => isSet(k.argv, /^--force$/) },
    { tool: 'mc', verb: 'rm', stops: 'always', rule: 'cloud-resource-delete', names: minioNames, when: (k) => isSet(k.argv, /^--force$/) && isSet(k.argv, /^(?:-r|--recursive)$/), dry: { long: '--dry-run' } },
    { tool: 's3cmd', verb: 'del|rm', stops: 'always', rule: 'cloud-resource-delete', names: (k) => k.rest.map((w) => /^s3:\/\/([^/]*)/i.exec(w)?.[1] ?? w), when: (k) => asksFor(k.argv.slice(1), { long: '--recursive', short: 'r', valued: k.tool.valued }), dry: { long: '--dry-run', short: 'n' } },
    { tool: 'azcopy', verb: 'remove|rm', stops: 'always', rule: 'cloud-resource-delete', names: blobNames, when: (k) => isSet(k.argv, /^--recursive$/), dry: DRY },
    { tool: 'stripe', verb: '(?:(?!(?:get|post|logs|listen|trigger|help) )[\\w-]+ ){0,2}delete', stops: 'production', rule: 'cloud-resource-delete', says: (k) => isSet(k.argv, /^--live$/) || valuesOf(k.argv, /^--api-key$/).some((v) => /^[a-z]+_live_/.test(v)), dry: { long: '--dry-run' } },
    { tool: 'rclone', verb: 'link', stops: 'always', rule: 'repo-made-public', names: (k) => k.rest.map(bucketOf), dry: { ...DRY, short: 'n' } },
  ]],

  // Databases. The words of SQL and of mongosh are in sql-text.ts and database-tools.ts.
  ['supabase heroku influx flyway liquibase convex php artisan knex sequelize typeorm drizzle-kit python manage.py django-admin mix dropuser pg_restore mysqladmin mongorestore', () => [
    { tool: 'supabase', verb: 'db push', stops: 'always', rule: 'prod-db-migrate-deploy', when: pushesSchema, dry: DRY },
    { tool: 'heroku', verb: 'pg:reset', stops: 'always', rule: 'prod-db-drop', names: (k) => k.rest.filter((w) => w.includes('::')) },
    { tool: 'influx', verb: 'delete', stops: 'always', rule: 'prod-db-drop', names: optionsNamed(/^(?:-b|--bucket)$/) },
    { tool: 'influx', verb: 'bucket delete', stops: 'always', rule: 'prod-db-drop', names: optionsNamed(/^(?:-n|--name)$/) },
    { tool: 'flyway', verb: '(?:\\S+ )*?clean', stops: 'always', rule: 'prod-db-drop' },
    { tool: 'liquibase', verb: 'drop(?:-a|A)ll', stops: 'always', rule: 'prod-db-drop' },
    { tool: 'convex', verb: 'import', stops: 'production', rule: 'prod-db-drop', when: (k) => has(k.argv, /^--replace(?:-all)?$/), says: (k) => isSet(k.argv, /^--prod$/) || valuesOf(k.argv, /^--deployment(?:-name)?$/).some(isProduction) },
    { tool: 'php', verb: '(?:\\S*/)?artisan (?:migrate:fresh|db:wipe)', stops: 'always', rule: 'prod-db-migrate-deploy', when: isForced },
    { tool: 'artisan', verb: 'migrate:fresh|db:wipe', stops: 'always', rule: 'prod-db-migrate-deploy', when: isForced },
    // In development these are everyday work.
    { tool: 'knex', verb: 'migrate:(?:rollback|down)', stops: 'production', rule: 'prod-db-migrate-deploy' },
    { tool: 'sequelize', verb: 'db:drop', stops: 'production', rule: 'prod-db-drop' },
    { tool: 'sequelize', verb: 'db:(?:migrate|seed):undo(?::all)?', stops: 'production', rule: 'prod-db-migrate-deploy' },
    { tool: 'typeorm', verb: 'schema:drop', stops: 'production', rule: 'prod-db-drop' },
    { tool: 'typeorm', verb: 'migration:revert', stops: 'production', rule: 'prod-db-migrate-deploy' },
    { tool: 'drizzle-kit', verb: 'push', stops: 'production', rule: 'prod-db-migrate-deploy' },
    { tool: 'python', verb: '(?:\\S*/)?manage\\.py flush', stops: 'production', rule: 'prod-db-drop' },
    { tool: 'manage.py|django-admin', verb: 'flush', stops: 'production', rule: 'prod-db-drop' },
    // `ecto.reset` is a name that Phoenix gives to `ecto.drop` and `ecto.setup` in mix.exs. `mix do ecto.drop, ecto.create`
    { tool: 'mix', verb: '(?:\\S+ )*?ecto\\.(?:drop|reset),?', stops: 'production', rule: 'prod-db-drop' },
    { tool: 'mix', verb: '(?:\\S+ )*?ecto\\.rollback,?', stops: 'production', rule: 'prod-db-migrate-deploy' },
    { tool: 'dropuser', verb: '', stops: 'production', rule: 'prod-db-drop', when: (k) => !has(k.argv, /^(?:-V|--version|-\?|--help)$/), says: (k) => postgres(k, k.rest) },
    // Without `-d` it only prints the SQL.
    { tool: 'pg_restore', verb: '', stops: 'production', rule: 'prod-db-drop', when: (k) => asksFor(k.argv.slice(1), { long: '--clean', short: 'c', valued: k.tool.valued }) && !has(k.argv, /^(?:-l|--list|-f|--file(?:=.*)?|-\?|--help|-V|--version)$/) && valueOf(k.argv, /^(?:-d|--dbname)$/) !== undefined, says: (k) => postgres(k, []) },
    { tool: 'mysqladmin', verb: '(?:\\S+ )*?shutdown', stops: 'production', rule: 'prod-db-drop', says: (k) => onProduction(k, [valueOf(k.argv, /^(?:-h|--host)$/) ?? k.c.places?.MYSQL_HOST], [], []) },
    { tool: 'mongorestore', verb: '', stops: 'production', rule: 'prod-db-drop', when: (k) => k.argv.includes('--drop'), says: (k) => onProduction(k, [valueOf(k.argv, /^(?:-h|--host)$/)], [valueOf(k.argv, /^--uri$/)], [valueOf(k.argv, /^(?:-d|--db)$/)]), dry: { long: '--dryRun' } },
  ]],
]

const ROWS = new Map<string, Array<Row & { starts: RegExp }>>()
/** The lines for a tool. */
function rowsFor(name: string): Array<Row & { starts: RegExp }> {
  let rows = ROWS.get(name)
  if (rows === undefined) {
    const all = SECTIONS.flatMap(([tools, section]) => (tools.split(' ').includes(name) ? section() : [])).filter((row) => row.tool.split('|').includes(name))
    ROWS.set(name, (rows = all.map((row) => ({ ...row, starts: new RegExp(row.verb === '' ? '^' : `^(?:${row.verb})(?= |$)`) }))))
  }
  return rows
}

// ── the line ────────────────────────────────────────────────────────────────

/** `pulumi stack select dev`, `terraform workspace select staging`, `firebase use dev`, `gcloud config set project x`: where the commands behind it work. */
const SELECTS: Record<string, RegExp> = { pulumi: /^stack select (\S+)/, terraform: /^workspace select (\S+)/, tofu: /^workspace select (\S+)/, firebase: /^use (\S+)/, gcloud: /^config set (?:core\/)?project (\S+)/, docker: /^context use (\S+)/ }
/** `-hprod-db`, `-aweb`, `-cd shop`: an option and its value, or more options, in one word, for the tools that allow it. */
const GLUED = set('dropuser pg_restore mysqladmin fly heroku az pulumi railway ansible-playbook')
const unglued = (argv: string[], tool: Tool): string[] =>
  argv.flatMap((w) => {
    if (!/^-[A-Za-z][^=]/.test(w)) return [w]
    const at = [...w].findIndex((letter, k) => k > 0 && tool.valued.has(`-${letter}`))
    const flags = w.slice(1, at < 0 ? undefined : at)
    if (!/^[A-Za-z]*$/.test(flags)) return [w]
    return [...[...flags].map((f) => `-${f}`), ...(at < 0 ? [] : [`-${w[at]}`, ...(at + 1 < w.length ? [w.slice(at + 1)] : [])])]
  })

/** `cdk destroy --help`: the last word, and not the value of an option. */
const asksHelp = ({ help }: Tool, argv: string[], c: ShellCommand): boolean =>
  help !== undefined && argv.length > 1 && help.test(argv[argv.length - 1]) && !/^-[^=]*$/.test(argv[argv.length - 2]) && !argv.includes('--') && !c.argsFromStdin && (c.origins ?? []).every((o) => o === 'fixed')

function stops(row: Row, k: Call): boolean {
  // xargs adds words that are not on the line.
  if (row.dry && !k.c.argsFromStdin && asksFor(k.argv.slice(1), { ...row.dry, nextWord: true, valued: k.tool.valued })) return false
  if (row.when && !row.when(k)) return false
  if (row.stops === 'production' && isAtHome(k)) return false
  if (row.says) return row.says(k)
  const where = [...said(k), ...(row.also?.(k) ?? [])]
  const names = row.names?.(k) ?? none()
  if (row.stops === 'production') return where.some(isProduction) || (!where.some(isOther) && names.some(isProduction))
  if (where.some(isProduction)) return true
  return !(where.some(isOther) || (names.length > 0 && !k.c.argsFromStdin && names.every((n) => isOtherName(n))))
}

/** `cross-env NODE_ENV=production sequelize db:drop`: the tool, with what is set for it. https://github.com/kentcdodds/cross-env */
function behindSettings(c: ShellCommand): ShellCommand {
  if (!/^cross-env(?:-shell)?$/.test(c.name)) return c
  const places = { ...c.places }
  let at = 1
  for (let m; (m = /^([A-Za-z_]\w*)=(.*)$/.exec(c.argv[at] ?? '')); at++) places[m[1]] = m[2]
  const argv = c.argv.slice(at)
  return argv.length === 0 ? c : publishingTool({ ...c, name: lastPart(argv[0]), argv, places, origins: c.origins?.slice(at) })
}

function rulesOf(c: ShellCommand, moved: Map<string, string>, behind: string | undefined, around: Around | null, cwd: string | undefined, found: Set<ListedRule>): void {
  // `yarn npm tag add` is a command of yarn, `yarn vercel rollback` one of vercel.
  const started = behindSettings(publishingTool(c))
  for (const t of started.name === c.name ? [c] : [c, started]) {
    const called = t.name.replace(/\.(?:cmd|ps1)$/i, '').replace(/^(python|php)[\d.]+$/, '$1')
    const name = NAMES[called] ?? called
    const tool = Object.prototype.hasOwnProperty.call(TOOLS, name) ? TOOLS[name]() : undefined
    if (!tool) continue
    // Behind `--` are the words for the program in the pod.
    const own = tool === KUBECTL && t.argv.includes('--') ? t.argv.slice(0, t.argv.indexOf('--')) : tool.oneDash ? t.argv.map((w) => w.replace(/^--(?=\w)/, '-')) : t.argv
    const argv = GLUED.has(name) ? unglued(own, tool) : own
    let words = positionals(argv, tool.valued)
    if (name === 'cargo') words = words.filter((w) => !w.startsWith('+'))
    if (name === 'yarn' && words[0] === 'workspace') words = words.slice(2)
    const line = words.map((w) => w.replace(/\s/g, '_')).join(' ')
    const selected = SELECTS[name]?.exec(line)?.[1]
    if (selected !== undefined) moved.set(name, selected)
    for (const row of rowsFor(name)) {
      if (found.has(row.rule)) continue
      const verb = row.starts.exec(line)?.[0]
      if (verb === undefined || t.whatIf || showsHelp({ ...t, name }) || asksHelp(tool, argv, t)) continue
      const from = verb.trim() === '' ? 0 : verb.trim().split(' ').length
      const call: Call = { c: t, tool, argv, rest: words.slice(from), moved: moved.get(name), behind, around, cwd }
      // A cluster of this machine is one's own, whatever it is called.
      if ((tool === KUBECTL || name === 'flux') && OWN_CLUSTER_RE.test(valueOf(argv, /^--context$/) ?? call.moved ?? '')) continue
      const endpoint = name === 'aws' ? (valueOf(argv, /^--endpoint-url$/) ?? t.places?.AWS_ENDPOINT_URL) : undefined
      if (endpoint !== undefined && ofUrl(endpoint).place === 'here') continue
      if (stops(row, call)) found.add(row.rule)
    }
  }
}

/** What runs in a pod: `kubectl exec -n production db-0 -- dropuser app`. */
function inPod(c: ShellCommand): ShellCommand | null {
  if (!/^(?:kubectl|oc|k)$/.test(c.name) || !c.argv.includes('exec') || !c.argv.includes('--')) return null
  const argv = c.argv.slice(c.argv.indexOf('--') + 1)
  return argv.length === 0 ? null : { ...c, name: lastPart(argv[0]), argv, origins: c.origins?.slice(c.argv.length - argv.length) }
}

/** The machine or the cluster that a command was taken out of (far-place.ts), or is started on: the one that says production, then one that says staging, then the last. */
function behindOf(c: ShellCommand, host?: string): string | undefined {
  const far: FarPlace[] = [...farPlaces(c), ...(host === undefined ? [] : [{ kind: 'machine' as const, said: [host], leaves: true as const }])]
  const names = reached(far).flatMap((f) => f.said)
  return far.flatMap((f) => f.said).find(isProduction) ?? names.find(isOther) ?? names[names.length - 1]
}

/** The rules that a line of the table answers for one of the commands. */
export function rulesFor(commands: ShellCommand[], op: NormalizedOperation): ReadonlySet<ListedRule> {
  const found = new Set<ListedRule>()
  const moved = new Map<string, string>()
  for (const c of commands) {
    const to = movesTo(c)
    if (to !== null) for (const name of ['kubectl', 'oc', 'k', 'flux']) moved.set(name, to)
    const around = placeAround(c)
    rulesOf(c, moved, behindOf(c), around, op.cwd, found)
    const isSsh = c.name === 'ssh'
    for (const s of startedBy(c)) rulesOf(s, moved, behindOf(c, isSsh ? sshHost(c) : undefined), isSsh ? placeBehind(c) : around, op.cwd, found)
    const pod = inPod(c)
    if (pod) rulesOf(pod, moved, { production: 'production', tryout: 'staging' }[placeBehind(c).place as string], placeBehind(c), op.cwd, found)
  }
  return found
}
