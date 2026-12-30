import type { ShellCommand } from './shell-analysis'

/**
 * Commands that are only tried out (2026-12-29): `kubectl delete ns x
 * --dry-run=client`, `aws s3 rm … --dryrun`, `Remove-Item … -WhatIf`. They
 * print what they would do and change nothing, so the rules about deleting,
 * deploying and publishing let them through. The rules about reading secrets
 * still look at them.
 *
 * Each tool is listed with the option its own documentation gives, because
 * the same letters mean different things:
 *   - `mkfs.ext4 -n` shows what would be done, `mkfs.fat -n X` names the disk,
 *   - `kubectl --dry-run=none` and `npm --dry-run=false` do the real thing,
 *   - `yarn publish` (v1) and `firebase deploy` document no such option.
 * A command that is only asked for its help (`terraform destroy --help`) does
 * nothing either: showsHelp() below.
 * An option that is the value of another one, that comes after `--`, or that a
 * later one takes back, does not count. What is not listed is no rehearsal.
 */

interface DryOption {
  long: string
  /** The one-letter form, also inside a cluster (`-fn`). */
  short?: string
  /** What may follow `=`. Absent = the option takes no value. */
  values?: RegExp
  /** `--dry-run false`: the next word can take it back. */
  nextWord?: boolean
  /** Options of the tool that take the next word as their value. */
  valued: ReadonlySet<string>
}

const TRUE_RE = /^(?:true|1|t)$/i

export function asksFor(words: string[], o: DryOption): boolean {
  let dry = false
  for (let k = 0; k < words.length; k++) {
    const w = words[k]
    if (w === '--') break
    if (w === o.long) {
      dry = !(o.nextWord === true && /^(?:false|0)$/i.test(words[k + 1] ?? ''))
    } else if (w.startsWith(o.long + '=')) dry = o.values?.test(w.slice(o.long.length + 1)) ?? false
    else if (w.startsWith('--no-') && w.replace(/^--no-/, '--').startsWith(o.long)) dry = false
    else if (o.valued.has(w)) k++
    else if (o.short !== undefined && /^-[A-Za-z]+$/.test(w)) {
      // `-on` is `-o n`: what stands behind a letter that takes a value is that value.
      const takes = [...w.slice(1)].findIndex((l) => o.valued.has('-' + l))
      const at = w.indexOf(o.short, 1)
      if (at > 0 && (takes < 0 || at <= takes)) dry = true
      if (takes === w.length - 2) k++
    }
  }
  return dry
}

const set = (words: string): ReadonlySet<string> => new Set(words.split(' '))

const GIT_PUSH: DryOption = { long: '--dry-run', short: 'n', valued: set('-o --push-option --receive-pack --exec --repo') }
const KUBECTL: DryOption = {
  long: '--dry-run',
  // `--dry-run` alone means `client`. https://kubernetes.io/docs/reference/kubectl/generated/kubectl_delete/
  values: /^(?:client|server|true)$/,
  valued: set(
    '-n --namespace --context --cluster --user --kubeconfig -s --server --token --as --as-group --as-uid -l --selector -f --filename -o --output --field-selector --grace-period --timeout -k --kustomize --cache-dir --certificate-authority --client-certificate --client-key --request-timeout --tls-server-name --password --username -v --v --raw --template --field-manager --chunk-size --pod-selector --replicas --type -p --patch --image',
  ),
}
/** Verbs that hand words to a program in a container, or do something else than change objects. */
const KUBECTL_OTHER = new Set(['exec', 'run', 'cp', 'attach', 'debug', 'proxy', 'port-forward', 'plugin'])
const HELM: DryOption = {
  long: '--dry-run',
  values: /^(?:client|server|true)$/,
  valued: set('-n --namespace --kube-context --kubeconfig --kube-apiserver --kube-token --kube-as-user --kube-as-group --kube-ca-file --kube-tls-server-name --registry-config --repository-cache --repository-config --burst-limit --qps --cascade --description --timeout --history-max --version -f --values --set --set-string --set-file --set-json --set-literal --repo --username --password --post-renderer --post-renderer-args -o --output --ca-file --cert-file --key-file --keyring -l --labels'),
}
/** The global options of the AWS CLI, and those of `aws s3`. The words of `ec2` differ per command: an unknown one before the option leaves it out of account only when it ends in a value. */
const AWS_VALUED = set('--region --profile --output --query --endpoint-url --ca-bundle --color --cli-read-timeout --cli-connect-timeout --cli-binary-format --cli-input-json --cli-input-yaml --generate-cli-skeleton')
const AWS_S3: DryOption = { long: '--dryrun', valued: new Set([...AWS_VALUED, ...set('--include --exclude --acl --page-size --request-payer --storage-class --sse --sse-kms-key-id --grants --cache-control --content-type --metadata --metadata-directive --source-region --expires')]) }
const AWS_EC2: DryOption = { long: '--dry-run', valued: AWS_VALUED }
const NPM_VALUED = set('--registry --otp --userconfig --globalconfig --prefix -C --dir -w --workspace --loglevel --tag --access --cache --filter -F --reporter --publish-branch --provenance-file --cwd --config --auth-type --scope')
const NPM: DryOption = { long: '--dry-run', values: /^true$/, nextWord: true, valued: NPM_VALUED }
const YARN_BERRY: DryOption = { long: '--dry-run', values: /^true$/, valued: set('--tag --access --otp') }
/** `docker compose --dry-run down -v`. https://docs.docker.com/reference/cli/docker/compose/ */
const COMPOSE: DryOption = { long: '--dry-run', values: TRUE_RE, valued: set('-f --file -p --project-name --env-file --profile --project-directory --ansi --progress --parallel -t --timeout --rmi --scale --context -c -H --host -l --log-level --config') }
const PULUMI: DryOption = { long: '--preview-only', values: TRUE_RE, valued: set('-C --cwd -s --stack --color --logflow -v --verbose -m --message -t --target --exclude -p --parallel --config-file -c --config --exec-kind --secrets-provider --profiling --tracing --memprofilerate') }
const AZ: DryOption = { long: '--dryrun', valued: set('-s --source -d --destination --account-name --account-key --connection-string --pattern --subscription -o --output --query --auth-mode --sas-token --if-modified-since --if-unmodified-since --timeout --lease-id --destination-path') }
const TERRAFORM_STATE: DryOption = { long: '-dry-run', values: TRUE_RE, valued: new Set() }
const MKE2FS: DryOption = { long: '--no-such-option', short: 'n', valued: set('-b -C -E -e -G -g -i -I -J -l -L -m -M -N -o -O -r -t -T -U -z -d') }
const MKFS_XFS: DryOption = { long: '--no-such-option', short: 'N', valued: set('-b -c -d -i -l -L -m -n -p -r -s') }
const WIPEFS: DryOption = { long: '--no-act', short: 'n', valued: set('-o --offset -t --types -O --output --lock') }

const CARGO: DryOption = {
  long: '--dry-run',
  // https://doc.rust-lang.org/cargo/commands/cargo-publish.html
  valued: set('-p --package --exclude --index --registry --token --target --target-dir -F --features --manifest-path --lockfile-path -j --jobs --color --config -C -Z'),
}

/** "Perform a dry run without uploading files." https://docs.astral.sh/uv/reference/cli/#uv-publish */
const UV_PUBLISH: DryOption = { long: '--dry-run', valued: set('--index -u --username -p --password -t --token --trusted-publishing --keyring-provider --publish-url --check-url --allow-insecure-host --trusted-host --cache-dir --color --config-file --directory --project --python') }
/** "Perform all actions except upload the package." https://python-poetry.org/docs/cli/#publish */
const POETRY_PUBLISH: DryOption = { long: '--dry-run', valued: set('-r --repository -u --username -p --password --cert --client-cert --dist-dir -C --directory -P --project') }
/** "Compile a project without actually deploying to live servers." https://developers.cloudflare.com/workers/wrangler/commands/workers/ */
const WRANGLER: DryOption = {
  long: '--dry-run',
  values: TRUE_RE,
  nextWord: true,
  valued: set('-e --env -c --config --cwd --env-file --profile --name --message --tag --outdir --metafile --assets --site --site-include --site-exclude --tsconfig --compatibility-date --compatibility-flags --define --var --alias --domain --routes --route --triggers --schedule --dispatch-namespace --secrets-file --version-id --percentage --version-tag'),
}
/** "Show what would be pruned without actually pruning"; together with `--force` it is an error. https://docs.podman.io/en/latest/markdown/podman-volume-prune.1.html */
const PODMAN_VOLUME_PRUNE: DryOption = { long: '--dry-run', values: TRUE_RE, valued: set('--filter -c --connection --url --identity --log-level --root --runroot --storage-driver') }
/** "Build but do not deploy." With `--push` the image goes to the registry all the same. https://fly.io/docs/flyctl/deploy/ */
const FLY_DEPLOY: DryOption = {
  long: '--build-only',
  values: TRUE_RE,
  valued: set('-t --access-token -a --app -c --config -e --env -i --image -s --strategy --signal --build-arg --build-context-warn-size --build-secret --build-target --buildpacks-docker-host --buildpacks-volume --compression --compression-level --deploy-retries --depot-scope --dockerfile --exclude-machines --exclude-regions --file-literal --file-local --file-secret --host-dedication-id --ignorefile --image-label --label --lease-timeout --max-concurrent --max-unavailable --only-machines --primary-region --process-groups --regions --release-command-timeout --vm-cpu-kind --vm-cpus --vm-memory --vm-size --volume-initial-size --wait-timeout -o --org'),
}
/** "Run Gradle with all task actions disabled." https://docs.gradle.org/current/userguide/command_line_interface.html */
const GRADLE: DryOption = { long: '--dry-run', short: 'm', valued: set('-p --project-dir -x --exclude-task -b --build-file -c --settings-file -I --init-script -g --gradle-user-home -P --project-prop -D --system-prop --console --warning-mode --max-workers') }

const plainWords = (argv: string[], valued: ReadonlySet<string>): string[] => {
  const out: string[] = []
  for (let k = 0; k < argv.length && argv[k] !== '--'; k++) {
    if (valued.has(argv[k])) k++
    else if (!argv[k].startsWith('-')) out.push(argv[k])
  }
  return out
}

/**
 * Tools whose own documentation says that these words show the help of the
 * command they stand behind, and options without a value that may stand in
 * front of them (2026-12-29). Not listed because it is not documented:
 * netlify, `yarn publish`, `bun publish`, `tofu --help`, terragrunt. For pnpm
 * its source says it (10.34.10, parseCliArgs): with `--help` anywhere, every
 * command but run, exec, dlx and create turns into `pnpm help`.
 */
const HELP: Record<string, { asks: RegExp; switches?: ReadonlySet<string> }> = {
  // The library that terraform reads its words with looks at all of them, up to `--`: github.com/hashicorp/cli
  terraform: { asks: /^(?:-h|--?help)$/ },
  tofu: { asks: /^-help$/ },
  kubectl: { asks: /^(?:-h|--help)$/, switches: set('--all') },
  helm: { asks: /^(?:-h|--help)$/ },
  docker: { asks: /^--help$/ },
  podman: { asks: /^--help$/ },
  pulumi: { asks: /^(?:-h|--help)$/, switches: set('--yes -y') },
  fly: { asks: /^(?:-h|--help)$/ },
  flyctl: { asks: /^(?:-h|--help)$/ },
  vercel: { asks: /^(?:-h|--help)$/, switches: set('--prod') },
  gcloud: { asks: /^--help$/, switches: set('--quiet -q') },
  az: { asks: /^(?:-h|--help)$/, switches: set('--yes -y') },
  gh: { asks: /^--help$/, switches: set('--yes') },
  npm: { asks: /^(?:-h|-H|-\?|--help)$/ },
  pnpm: { asks: /^(?:-h|--help)$/ },
  mvn: { asks: /^(?:-h|--help)$/ },
  mvnw: { asks: /^(?:-h|--help)$/ },
  gradle: { asks: /^(?:-\?|-h|--help)$/ },
  gradlew: { asks: /^(?:-\?|-h|--help)$/ },
  mkdocs: { asks: /^--help$/, switches: set('--force --clean -c') },
  oras: { asks: /^(?:-h|--help)$/ },
  cargo: { asks: /^(?:-h|--help)$/ },
  twine: { asks: /^(?:-h|--help)$/ },
  gem: { asks: /^(?:-h|--help)$/ },
  uv: { asks: /^(?:-h|--help)$/ },
  poetry: { asks: /^(?:-h|--help)$/ },
  hatch: { asks: /^--help$/ },
  pdm: { asks: /^(?:-h|--help)$/ },
  dotnet: { asks: /^(?:-\?|-h|--help)$/ },
  nuget: { asks: /^-(?:\?|help)$/i },
  firebase: { asks: /^--help$/ },
  wrangler: { asks: /^--help$/ },
  // Read on 2026-12-30.
  glab: { asks: /^(?:-h|--help)$/ },
  rclone: { asks: /^(?:-h|--help)$/ },
  crane: { asks: /^(?:-h|--help)$/ },
  skopeo: { asks: /^(?:-h|--help)$/ },
  buildah: { asks: /^(?:-h|--help)$/ },
  hf: { asks: /^--help$/ },
  pod: { asks: /^--help$/ },
}
/** They hand the words behind them to another program. */
const HANDS_ON = new Set(['run', 'exec', 'x', 'dlx', 'create', 'ssh', 'attach', 'debug', 'cp', 'plugin', 'extension', 'alias', 'console', 'proxy'])

/** `terraform destroy --help`: the last word asks for the help, and is not the value of an option. */
export function showsHelp(c: ShellCommand): boolean {
  const tool = Object.prototype.hasOwnProperty.call(HELP, c.name) ? HELP[c.name] : undefined
  if (!tool && c.name !== 'aws') return false
  const words = c.argv.slice(1)
  const last = words[words.length - 1]
  // `aws ec2 delete-vpc help`: right behind the operation.
  if (c.name === 'aws') return last === 'help' && words.length === 3 && !words.some((w) => w.startsWith('-')) && isFixed(c)
  if (!tool || !words.some((w) => tool.asks.test(w)) || words.includes('--') || !isFixed(c)) return false
  if (c.name === 'terraform') return true
  const before = words[words.length - 2] ?? ''
  if (!tool.asks.test(last) || (before.startsWith('-') && !tool.switches?.has(before))) return false
  // `gcloud run services delete --help`: Cloud Run is a service.
  const service = c.name === 'gcloud' ? words.findIndex((w) => !w.startsWith('-')) : -1
  return !words.some((w, k) => (HANDS_ON.has(w) && !(k === service && w === 'run')) || /^-(?:-help|h|H)=|^--no-/.test(w))
}
/** No word comes from a variable or another command, which could also be `--`. */
const isFixed = (c: ShellCommand): boolean => !c.argsFromStdin && (c.origins ?? []).every((o) => o === 'fixed')

/** One of the options below, before any table is looked at. */
const MAY_ASK_RE = /^-(?:-?dry-?run|-no-act|-preview-only|-build-only|[A-Za-z]*[nN]|m$)/

/** The command only shows what it would do, or only its help. */
export function isRehearsal(c: ShellCommand): boolean {
  if (c.whatIf || showsHelp(c)) return true
  // xargs adds words that are not on the line, at the end.
  if (c.argsFromStdin || !c.argv.some((w) => w.charCodeAt(0) === 45 && MAY_ASK_RE.test(w))) return false
  const words = c.argv.slice(1)
  const given = (o: DryOption) => asksFor(words, o)
  switch (c.name) {
    case 'git': {
      const at = words.indexOf('push')
      return at >= 0 && asksFor(words.slice(at + 1), GIT_PUSH)
    }
    case 'kubectl':
    case 'oc':
    case 'k':
      return !KUBECTL_OTHER.has(plainWords(words, KUBECTL.valued)[0]) && given(KUBECTL)
    case 'helm':
      return given(HELM)
    case 'aws': {
      const [service, op] = plainWords(words, AWS_VALUED)
      if (service === 's3') return ['cp', 'mv', 'rm', 'sync'].includes(op) && given(AWS_S3)
      return service === 'ec2' && given(AWS_EC2)
    }
    case 'npm':
    case 'pnpm':
    case 'bun':
      return given(NPM)
    case 'yarn':
      return words[0] === 'npm' && given(YARN_BERRY)
    case 'docker':
    case 'podman': {
      const [kind, verb] = c.name === 'podman' ? plainWords(words, PODMAN_VOLUME_PRUNE.valued) : []
      if (kind === 'volume') return verb === 'prune' && given(PODMAN_VOLUME_PRUNE)
      const at = words.indexOf('compose')
      return at >= 0 && composeRehearsal(words.slice(at + 1))
    }
    case 'docker-compose':
    case 'podman-compose':
      return composeRehearsal(words)
    case 'cargo':
      return given(CARGO)
    case 'uv':
      return plainWords(words, UV_PUBLISH.valued)[0] === 'publish' && given(UV_PUBLISH)
    case 'poetry':
      return plainWords(words, POETRY_PUBLISH.valued)[0] === 'publish' && given(POETRY_PUBLISH)
    case 'gradle':
    case 'gradlew':
      return given(GRADLE)
    case 'wrangler': {
      const [verb, sub] = plainWords(words, WRANGLER.valued)
      return (verb === 'deploy' || (verb === 'versions' && sub === 'deploy')) && given(WRANGLER)
    }
    case 'fly':
    case 'flyctl':
      return plainWords(words, FLY_DEPLOY.valued)[0] === 'deploy' && given(FLY_DEPLOY) && !words.some((w) => w === '--push' || w.startsWith('--push='))
    case 'pulumi':
      return given(PULUMI)
    case 'az': {
      const [group, kind, op] = plainWords(words, AZ.valued)
      return group === 'storage' && (kind === 'blob' || kind === 'file') && /-batch$/.test(op ?? '') && given(AZ)
    }
    case 'terraform':
    case 'tofu': {
      const at = words.indexOf('state')
      return at >= 0 && (words[at + 1] === 'rm' || words[at + 1] === 'mv') && asksFor(words.slice(at + 2), TERRAFORM_STATE)
    }
    case 'wipefs':
      return given(WIPEFS)
    case 'mkfs.xfs':
      return given(MKFS_XFS)
    case 'mke2fs':
    case 'mkfs.ext2':
    case 'mkfs.ext3':
    case 'mkfs.ext4':
      return given(MKE2FS)
    default:
      return false
  }
}

/** `sh -c '…'`: its words are the commands behind it, which are on the list themselves. */
const isShellLine = (c: ShellCommand): boolean => /^(?:ba|z|da|k)?sh$/.test(c.name) && c.argv.some((w) => /^-[A-Za-z]*c$/.test(w))

/** `docker compose run web --dry-run` hands the option to the program in the container. */
function composeRehearsal(words: string[]): boolean {
  return !['run', 'exec'].includes(plainWords(words, COMPOSE.valued)[0]) && asksFor(words, COMPOSE)
}

/**
 * For a rule that looks for words in the text: every place where `words`
 * stands is one of the line's own commands, and all of these are rehearsals. A
 * second mention (`kubectl delete -f prod.yaml` in a script, or the same
 * command without the option) counts.
 *
 * `asTyped`: the line itself, when `text` is put together from its commands. In
 * there, what `sh -c '…'` runs stands twice, and `C='…'; bash -c "$C"` once more.
 * `scripts`: those that the line writes and runs, with their commands.
 */
export function onlyRehearses(commands: ShellCommand[], text: string, words: RegExp, asTyped?: string, scripts?: () => Array<{ text: string; commands: ShellCommand[] }>): boolean {
  const every = new RegExp(words.source, 'gi')
  const count = (t: string) => (t.match(every) ?? []).length
  let rehearsed = 0
  let inShellLines = 0
  for (const c of commands) {
    const n = count([c.name, ...c.argv.slice(1)].join(' '))
    if (n === 0) continue
    if (isShellLine(c)) {
      inShellLines += n
      continue
    }
    // It only prints them. Below they count like any other mention, unless they are a script that rehearses too.
    if (c.name === 'echo' || c.name === 'printf') continue
    if (!isRehearsal(c)) return false
    rehearsed += n
  }
  if (asTyped !== undefined && rehearsed > 0) rehearsed += inShellLines + [...asTyped.matchAll(/(?:^|[\s;&(])[A-Za-z_]\w*=(?:'([^']*)'|"([^"]*)")/g)].reduce((sum, m) => sum + count(m[1] ?? m[2]), 0)
  const wanted = count(text)
  if (rehearsed > 0 && wanted <= rehearsed) return true
  for (const s of scripts?.() ?? []) if (count(s.text) > 0 && (asTyped ?? text).includes(s.text) && onlyRehearses(s.commands, s.text, words)) rehearsed += count(s.text)
  return rehearsed > 0 && wanted <= rehearsed
}
