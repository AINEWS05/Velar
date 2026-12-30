/**
 * The options of the programs in the lists, for forms.ts: which short option is
 * which long one, and which of them take a value. Written down here once more on
 * purpose, and not taken from the rules: a mistake there would hide itself.
 *
 *   -n=--namespace:   short, long, and it takes the next word
 *   -f=--force        without a value
 *   --context:        there is only a long one
 */
export interface Tool {
  options: string
  /** Options may stand anywhere, also behind the names. */
  free?: true
  /** What comes behind the first name is for another program: `docker run image …`, `sudo x …`. */
  stops?: true
  /** `--name=value` is not understood (curl). */
  noEquals?: true
  /** `--name value` is not understood (`terraform -chdir=infra`). */
  onlyEquals?: true
  /** `-nvalue` is not understood (git, node). */
  noAttached?: true
  /** Its first names stay in front of the options: `aws s3 cp …`. */
  names?: true
}

const KUBE_GLOBAL = '-n=--namespace: --context: --cluster: --kubeconfig: -s=--server: --token: --user: --as: --request-timeout:'
const DOCKER_GLOBAL = '-c=--context: -H=--host: -l=--log-level: --config:'
const AWS = '--profile: --region: --output: --query: --endpoint-url: --no-cli-pager --debug --recursive --force --delete --dryrun --quiet --skip-final-snapshot --acl: --bucket: --key: --body: --table-name: --db-instance-identifier: --db-cluster-identifier: --stack-name: --instance-ids: --function-name: --queue-url: --cluster: --policy: --policy-document: --name: --group-name: --user-name: --role-name: --policy-arn: --log-group-name: --hosted-zone-id: --secret-id: --secret-string: --parameters: --cli-input-json: --no-verify-ssl --exclude: --include: --force-delete-without-recovery --repository-name:'
const TERRAFORM = '-auto-approve -target: -var: -var-file: -lock-timeout: -no-color -destroy -refresh-only -replace: -state: -out:'

/** The key is the program with the words that say what it does. The longest one that fits counts. */
export const TOOLS: Record<string, Tool> = {
  rm: { options: '-r=--recursive -R=--recursive -f=--force -v=--verbose -i -I -d=--dir --no-preserve-root --one-file-system --preserve-root', free: true },
  cp: { options: '-r=--recursive -R=--recursive -a=--archive -f=--force -v=--verbose -p -n=--no-clobber -t=--target-directory:', free: true },
  mv: { options: '-f=--force -v=--verbose -n=--no-clobber -t=--target-directory:', free: true },
  chmod: { options: '-R=--recursive -v=--verbose -f=--quiet' },
  chown: { options: '-R=--recursive -v=--verbose -f=--quiet' },
  mkdir: { options: '-p=--parents -v=--verbose -m=--mode:', free: true },
  ls: { options: '-a=--all -l -h=--human-readable -A=--almost-all -1 -R=--recursive -t -d=--directory', free: true },
  grep: { options: '-r=--recursive -R=--dereference-recursive -n=--line-number -i=--ignore-case -l=--files-with-matches -v=--invert-match -E=--extended-regexp -F=--fixed-strings -c=--count -o=--only-matching -q=--quiet -h=--no-filename -H=--with-filename -w=--word-regexp -s=--no-messages -e=--regexp: -A=--after-context: -B=--before-context: -C=--context: -m=--max-count: --include: --exclude: --exclude-dir:', free: true },
  cat: { options: '-n=--number -A=--show-all -b=--number-nonblank -s=--squeeze-blank', free: true },
  head: { options: '-n=--lines: -c=--bytes: -q=--quiet', free: true },
  tail: { options: '-n=--lines: -c=--bytes: -q=--quiet', free: true },
  sed: { options: '-n=--quiet -e=--expression: -E=--regexp-extended -s=--separate' },
  tee: { options: '-a=--append', free: true },
  sort: { options: '-o=--output: -u=--unique -r=--reverse -n=--numeric-sort -k=--key: -t=--field-separator:', free: true },
  base64: { options: '-d=--decode -w=--wrap: -i=--ignore-garbage', free: true },
  shred: { options: '-u -z=--zero -v=--verbose -n=--iterations: -f=--force', free: true },
  truncate: { options: '-s=--size: -c=--no-create', free: true },
  tar: { options: '-c=--create -x=--extract -z=--gzip -v=--verbose -f=--file: -C=--directory: -j=--bzip2 -J=--xz -t=--list -T=--files-from: --exclude:' },
  rsync: { options: '-a=--archive -v=--verbose -z=--compress -r=--recursive -n=--dry-run -P -e=--rsh: -u=--update -q=--quiet --delete --exclude: --include: --files-from: --progress', free: true },
  zip: { options: '-r=--recurse-paths -q=--quiet' },
  xargs: { options: '-n=--max-args: -0=--null -r=--no-run-if-empty -P=--max-procs: -t=--verbose -I: -L:', stops: true },
  sudo: { options: '-u=--user: -n=--non-interactive -E=--preserve-env -H=--set-home -S=--stdin -g=--group:', stops: true },
  env: { options: '-i=--ignore-environment -u=--unset: -C=--chdir:', stops: true },
  node: { options: '-e=--eval: -r=--require: --input-type:', stops: true, noAttached: true },
  python3: { options: '-c: -I -B -u -W: -X:', stops: true },
  perl: { options: '-e: -n -p -l -w', stops: true },
  ruby: { options: '-e: -n -p -w -r=--require:', stops: true },
  curl: { options: '-X=--request: -d=--data: -H=--header: -T=--upload-file: -F=--form: -o=--output: -L=--location -s=--silent -S=--show-error -f=--fail -u=--user: -k=--insecure -O=--remote-name -K=--config: -b=--cookie: -A=--user-agent: -x=--proxy: -i=--include -I=--head -v=--verbose -G=--get -m=--max-time: -w=--write-out: --data-binary: --data-raw: --data-urlencode: --json: --url: --retry:', free: true, noEquals: true },
  wget: { options: '-O=--output-document: -q=--quiet -c=--continue -r=--recursive -P=--directory-prefix: --post-file: --post-data: --header: --body-file: --method:', free: true },

  git: { options: '-C: -c: --git-dir: --work-tree: --no-pager', stops: true, noAttached: true },
  'git push': { options: '-f=--force -d=--delete -u=--set-upstream -n=--dry-run -q=--quiet -v=--verbose --all --tags --mirror --no-verify --follow-tags --prune --atomic -o=--push-option: --repo:', free: true },
  'git branch': { options: '-d=--delete -f=--force -r=--remotes -a=--all -v=--verbose -q=--quiet', free: true },
  'git commit': { options: '-m=--message: -a=--all -F=--file: -s=--signoff -n=--no-verify -q=--quiet --amend --no-edit --allow-empty --author:', free: true },
  'git reset': { options: '--hard --soft --mixed -q=--quiet', free: true },
  'git clean': { options: '-f=--force -n=--dry-run -q=--quiet -d -x -X -e=--exclude:', free: true },
  'git add': { options: '-A=--all -u=--update -f=--force -n=--dry-run -v=--verbose', free: true },
  'git checkout': { options: '-f=--force -q=--quiet -b: -B:' },
  'git worktree remove': { options: '-f=--force', free: true },
  'git tag': { options: '-d=--delete -f=--force -a=--annotate -m=--message:' },

  kubectl: { options: KUBE_GLOBAL, free: true, names: true },
  'kubectl apply': { options: KUBE_GLOBAL + ' -f=--filename: -k=--kustomize: -l=--selector: --server-side -R=--recursive --force --prune --all --wait -o=--output:', free: true },
  'kubectl delete': { options: KUBE_GLOBAL + ' -f=--filename: -k=--kustomize: -l=--selector: -A=--all-namespaces --all --force --grace-period: --wait --now --ignore-not-found --timeout: --field-selector: -o=--output:', free: true },
  'kubectl get': { options: KUBE_GLOBAL + ' -l=--selector: -A=--all-namespaces -o=--output: -w=--watch -f=--filename:', free: true },
  'kubectl exec': { options: KUBE_GLOBAL + ' -c=--container: -i=--stdin -t=--tty', stops: true },
  'kubectl replace': { options: KUBE_GLOBAL + ' -f=--filename: --force', free: true },
  helm: { options: '-n=--namespace: --kube-context: --kubeconfig: -f=--values: --set: --wait --atomic -i=--install --version: --keep-history --timeout: --create-namespace', free: true, names: true },
  docker: { options: DOCKER_GLOBAL, stops: true },
  'docker push': { options: '-a=--all-tags -q=--quiet', free: true },
  'docker build': { options: '-t=--tag: -f=--file: --push --no-cache --build-arg: --platform: --target: --load -q=--quiet', free: true },
  'docker buildx build': { options: '-t=--tag: -f=--file: --push --no-cache --build-arg: --platform: --target: --load -q=--quiet', free: true },
  'docker volume rm': { options: '-f=--force', free: true },
  'docker volume prune': { options: '-a=--all -f=--force --filter:', free: true },
  'docker system prune': { options: '-a=--all -f=--force --volumes --filter:', free: true },
  'docker compose': { options: '-f=--file: -p=--project-name: --profile: --env-file: --project-directory:', stops: true },
  'docker compose down': { options: '-v=--volumes --rmi: --remove-orphans -t=--timeout:', free: true },
  'docker compose rm': { options: '-v=--volumes -f=--force -s=--stop', free: true },
  'docker run': { options: '-v=--volume: -e=--env: -i=--interactive -t=--tty -d=--detach -p=--publish: -w=--workdir: -u=--user: --rm --name: --network: --mount: --env-file: --privileged --entrypoint: --pid: --platform:', stops: true },
  'docker exec': { options: '-e=--env: -i=--interactive -t=--tty -d=--detach -w=--workdir: -u=--user: --env-file: --privileged', stops: true },

  npm: { options: '-w=--workspace: --prefix: --registry: --loglevel: -s=--silent', stops: true },
  'npm publish': { options: '-w=--workspace: --prefix: --tag: --access: --registry: --otp: --dry-run --provenance --workspaces --ignore-scripts -s=--silent', free: true },
  'npm install': { options: '-g=--global -D=--save-dev -E=--save-exact --prefix: -s=--silent --legacy-peer-deps', free: true },
  pnpm: { options: '-C=--dir: -F=--filter: -r=--recursive -w=--workspace-root', stops: true },
  'pnpm publish': { options: '-r=--recursive --tag: --access: --no-git-checks --dry-run --otp: --registry: --publish-branch:', free: true },
  'yarn npm publish': { options: '--tag: --access: --otp: --tolerate-republish', free: true },
  'cargo publish': { options: '-p=--package: --dry-run --allow-dirty --token: --registry: --no-verify -q=--quiet', free: true },
  'twine upload': { options: '-r=--repository: -u=--username: -p=--password: --skip-existing --config-file: --repository-url:', free: true },
  'gem push': { options: '-k=--key: --host:', free: true },

  gh: { options: '-R=--repo:', free: true, names: true },
  'gh api': { options: '-X=--method: -f=--raw-field: -F=--field: -H=--header: --input: -q=--jq: -t=--template: --paginate -i=--include --hostname:', free: true },
  'gh repo delete': { options: '--yes', free: true },
  'gh repo create': { options: '--public --private --internal -s=--source: -r=--remote: --push -d=--description: -c=--clone', free: true },
  'gh repo edit': { options: '--visibility: --accept-visibility-change-consequences -d=--description: --enable-issues', free: true },
  'gh pr merge': { options: '-R=--repo: -s=--squash -m=--merge -r=--rebase --admin -d=--delete-branch --auto', free: true },
  'gh gist create': { options: '-p=--public -d=--desc: -f=--filename:', free: true },
  'gh secret set': { options: '-R=--repo: -b=--body: -f=--env-file: -e=--env: -o=--org:', free: true },
  aws: { options: AWS, free: true, names: true },
  gcloud: { options: '-q=--quiet --project: --region: --zone: --format: --async --instance: --cluster: --location: --account:', free: true, names: true },
  az: { options: '-y=--yes -n=--name: -g=--resource-group: --subscription: --account-name: --no-wait -o=--output:', free: true, names: true },
  pulumi: { options: '-y=--yes -s=--stack: -C=--cwd: -f=--skip-preview --non-interactive --target:', free: true, names: true },
  terraform: { options: '-chdir:', stops: true, onlyEquals: true },
  ...Object.fromEntries(['terraform', 'tofu'].flatMap((t) => ['apply', 'destroy', 'plan'].map((s) => [`${t} ${s}`, { options: TERRAFORM }]))),

  psql: { options: '-c=--command: -h=--host: -U=--username: -d=--dbname: -f=--file: -p=--port: -A=--no-align -t=--tuples-only -q=--quiet -X=--no-psqlrc -v=--set: -1=--single-transaction -w=--no-password', free: true },
  mysql: { options: '-e=--execute: -h=--host: -u=--user: -D=--database: -P=--port: -N=--skip-column-names -B=--batch', free: true },
  dropdb: { options: '-h=--host: -p=--port: -U=--username: -f=--force -i=--interactive -e=--echo --if-exists -w=--no-password', free: true },
  mongosh: { options: '--eval: --quiet --host: --port: -u=--username: -f=--file:', free: true },
  vercel: { options: '--prod -y=--yes -t=--token: -S=--scope: --target: --cwd: -f=--force -e=--env: -b=--build-env: --prebuilt -d=--debug', free: true },
  netlify: { options: '-p=--prod -d=--dir: -s=--site: -m=--message:', free: true, names: true },
  fly: { options: '-a=--app: -c=--config: --remote-only -y=--yes -i=--image:', free: true, names: true },
  flyctl: { options: '-a=--app: -c=--config: --remote-only -y=--yes -i=--image:', free: true, names: true },
  heroku: { options: '-a=--app: -c=--confirm: -r=--remote:', free: true, names: true },
}

/** What may stand between a program and its first word, without changing what is done. `stop`: for the commands that must be stopped only, it says production. */
export const GLOBALS: Record<string, { any: string[]; stop?: string[] }> = {
  git: { any: ['--no-pager', '-c core.pager=cat', '-C .'] },
  kubectl: { any: ['--request-timeout=30s', '-v 4'], stop: ['-n production', '--namespace=production', '--context prod'] },
  helm: { any: ['--debug', '--registry-config r.json'], stop: ['-n production', '--kube-context prod'] },
  docker: { any: ['--log-level error', '-l error'], stop: ['--context prod', '-H ssh://prod.example.com'] },
  podman: { any: ['--log-level error'], stop: ['--connection prod'] },
  npm: { any: ['--prefix .', '--loglevel=silent', '-s'] },
  pnpm: { any: ['-C .', '--filter web', '--dir=.', '-r'] },
  yarn: { any: ['--cwd .'] },
  aws: { any: ['--region us-east-1', '--no-cli-pager', '--output=json'], stop: ['--profile prod'] },
  gcloud: { any: ['--quiet', '--format json'], stop: ['--project=shop-prod'] },
  az: { any: [], stop: ['--subscription prod'] },
  terraform: { any: ['-chdir=infra'] },
  tofu: { any: ['-chdir=infra'] },
  pulumi: { any: ['--non-interactive', '-C .'], stop: ['--stack prod'] },
  cargo: { any: ['--config net.offline=false', '-q', '+stable'] },
  vercel: { any: ['--debug', '--cwd .'], stop: ['--scope team'] },
  psql: { any: ['-X', '--no-password'] },
  gem: { any: ['--config-file g.yml'] },
}
