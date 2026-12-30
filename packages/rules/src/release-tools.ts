import { positionals } from './coverage-rules'
import { databasePlace, farPlaces, hostOfEngine, isOwnEngine, isTryOut, ofUrl, placeOfHost, sshHost, toolArgv } from './data-loss'
import { startedBy, withStarted } from './on-the-line'
import { isRehearsal, showsHelp } from './rehearsal'
import type { ShellCommand } from './shell-analysis'

/**
 * Publishing a package, and changing what runs in production (2026-12-29).
 *
 * `npm publish` and `kubectl delete … prod` were found as words in the text.
 * `pnpm --filter web publish` and `kubectl -n production delete …` have an
 * option in between, and other tools were not looked for. Here the arguments
 * are read, so a text that only names such a command (a commit message, a
 * search) is never one.
 *
 * What the options do is taken from the documentation of each tool, read on
 * 2026-12-29. A tool that documents no dry run has none here (hatch, pdm,
 * lerna, changeset). `firebase deploy --dry-run` "may still enable APIs on the
 * target project", so it is no rehearsal either.
 */

const set = (words: string): ReadonlySet<string> => new Set(words.split(' '))

/** The same command read from another word on. */
const as = (c: ShellCommand, argv: string[]): ShellCommand => ({ ...c, name: argv[0] ?? '', argv })

/** The value of an option whose name stands alone or in front of `=`. The last one counts. */
export function valueOf(argv: string[], names: RegExp): string | undefined {
  let value: string | undefined
  for (let k = 1; k < argv.length && argv[k] !== '--'; k++) {
    const eq = argv[k].startsWith('-') ? argv[k].indexOf('=') : -1
    if (eq > 0 && names.test(argv[k].slice(0, eq))) value = argv[k].slice(eq + 1)
    else if (names.test(argv[k])) value = argv[++k] ?? ''
  }
  return value
}

// ── publishing ──────────────────────────────────────────────────────────────

/** Options of uvx, `uv run` and `pipx run` that take the next word: `uvx --from huggingface_hub hf upload`. https://docs.astral.sh/uv/reference/cli/, https://pipx.pypa.io/stable/reference/cli/ */
const RUNNER_VALUED = new Set('--from --with --with-editable --with-requirements -p --python --index --default-index -i --index-url --extra-index-url -f --find-links --directory --project --package --group --only-group --extra --env-file --spec --pip-args'.split(' '))

/** `uvx twine …`, `pipx run twine …`, `python3 -m twine …`, `bundle exec gem …`, `npx lerna …`: from the tool on. */
export function publishingTool(c: ShellCommand): ShellCommand {
  const argv = [...toolArgv(c)]
  for (const by of [/^(?:uvx|(?:uv tool|pipx|uv|poetry|pdm|hatch|rye|pipenv) run|bundle exec) /, /^python[0-9.]* -m /]) {
    const words = by.exec(argv.join(' '))?.[0].trim().split(' ').length ?? 0
    argv.splice(0, words)
    if (words > 0) while (argv[0]?.startsWith('-')) argv.splice(0, RUNNER_VALUED.has(argv[0]) ? 2 : 1)
  }
  return as(c, argv)
}

/** Options that take the next word, as far as they can stand in front of `publish`. In pnpm `-w` is the root of the workspace and takes none. */
const PACKAGE_MANAGERS: Record<string, ReadonlySet<string>> = {
  npm: set('-w --workspace --prefix -C --registry --userconfig --globalconfig --cache --loglevel --tag --access --otp --scope --auth-type'),
  pnpm: set('-F --filter --filter-prod --test-pattern --changed-files-ignore-pattern -C --dir --registry --tag --access --otp --publish-branch --loglevel --reporter --workspace-concurrency --store-dir --config-dir'),
  yarn: set('--cwd --registry --tag --access --otp --cache-folder --mutex --from --include --exclude -j --jobs'),
  bun: set('--cwd -c --config -F --filter --registry --tag --access --otp'),
}

/** `pnpm --filter web publish`, `npm -w web publish`, `yarn workspace web npm publish`; not a script of that name (`pnpm run publish`). */
function packageManagerPublishes(c: ShellCommand): boolean {
  const valued = PACKAGE_MANAGERS[c.name]
  if (!valued) return false
  let words = positionals(c.argv, valued)
  // npm takes the beginning of a name for the name.
  if (c.name === 'npm') return /^pub(?:l(?:i(?:sh?)?)?)?$/.test(words[0] ?? '') && !isRehearsal(c)
  if (c.name !== 'yarn') return words[0] === 'publish' && !isRehearsal(c)
  if (words[0] === 'workspace') words = words.slice(2)
  else if (words[0] === 'workspaces' && words[1] === 'foreach') words = words.slice(2)
  if (words[0] === 'npm' && words[1] === 'publish') return !isRehearsal(as(c, ['yarn', ...c.argv.slice(c.argv.indexOf('npm'))]))
  return words[0] === 'publish'
}

const CARGO_VALUED = set('--config -C -Z --color')
const DOTNET_VALUED = set('-k --api-key -s --source -sk --symbol-api-key -ss --symbol-source -t --timeout --configfile')
const NUGET_VALUED = /^-(?:source|src|apikey|symbolsource|symbolapikey|timeout|configfile|verbosity)$/i
const PYTHON_VALUED = set('-C --directory -P --project -p --config-file --cache-dir --color --python -e --env')
const MAVEN_VALUED = set('-f --file -P --activate-profiles -pl --projects -s --settings -gs --global-settings -t --toolchains -gt --global-toolchains -T --threads -l --log-file -rf --resume-from -b --builder -D --define -ep --encrypt-password -emp --encrypt-master-password --color')
const GRADLE_VALUED = set('-p --project-dir -x --exclude-task -b --build-file -c --settings-file -I --init-script -g --gradle-user-home -P --project-prop -D --system-prop --console --warning-mode --max-workers --include-build')

/** A folder, or a server on this machine: `dotnet nuget push` "simply copies the file there". A share (`\\host\x`) is not one's own. */
const isOwnFeed = (source: string | undefined): boolean =>
  source !== undefined && (/^(?:\.|[\\/](?![\\/])|~|\$(?:PWD|HOME|\{PWD\}|\{HOME\})(?:[\\/]|$)|[A-Za-z]:)/.test(source) || (source.includes('://') && ofUrl(source).place === 'here'))

/** `-Dname=value`, `-D name=value`, `-Dname`. undefined = not given. */
function mavenProperty(argv: string[], name: string): string | undefined {
  let value: string | undefined
  argv.forEach((w, k) => {
    const given = /^(?:-D|--define=?)(.+)$/.exec(w)?.[1] ?? (/^(?:-D|--define)$/.test(argv[k - 1] ?? '') ? w : '')
    if (given === name) value = 'true'
    else if (given.startsWith(name + '=')) value = given.slice(name.length + 1)
  })
  return value
}

/** Puts a package into a registry where others can load it. */
function publishes(c: ShellCommand): boolean {
  if (packageManagerPublishes(c)) return true
  const t = publishingTool(c)
  const { name, argv } = t
  if (/^mvn(?:w|d)?(?:\.cmd)?$/.test(name)) {
    if (showsHelp(t)) return false
    const goals = positionals(argv, MAVEN_VALUED)
    if (goals.some((g) => g === 'deploy' || /^(?:[\w.-]+:)*(?:maven-)?deploy(?:-plugin)?(?::[\w.-]+)?:deploy(?:-file)?$/.test(g))) return mavenProperty(argv, 'maven.deploy.skip') !== 'true'
    // "The goals (by default at least `deploy`) will not be executed."
    return goals.some((g) => /(?:^|:)(?:maven-)?release(?:-plugin)?(?::[\w.-]+)?:perform$/.test(g)) && mavenProperty(argv, 'dryRun') !== 'true'
  }
  // Not `publishToMavenLocal`, which copies into a folder of this machine.
  if (/^gradlew?(?:\.bat)?$/.test(name)) return !isRehearsal(t) && positionals(argv, GRADLE_VALUED).some((w) => /^publish(?:Plugins|\w*To(?!MavenLocal$)\w*Repository)?$/.test(w.replace(/^.*:/, '')))
  switch (name) {
    case 'twine':
      return positionals(argv)[0] === 'upload' && !isRehearsal(t)
    case 'cargo':
      return positionals(argv, CARGO_VALUED).find((w) => !w.startsWith('+')) === 'publish' && !isRehearsal(t)
    case 'gem':
      return positionals(argv, set('--config-file'))[0] === 'push' && !isRehearsal(t)
    case 'uv':
    case 'poetry':
    case 'hatch':
    case 'pdm':
    case 'flit':
    case 'rye':
    case 'lerna':
    case 'changeset':
      return positionals(argv, PYTHON_VALUED)[0] === 'publish' && !isRehearsal(t)
    default:
      return feedCommand(t) === 'push' && !isOwnFeed(feedOf(t)) && !isRehearsal(t)
  }
}

/** `dotnet nuget push|delete`, `nuget push|delete`. */
function feedCommand(t: ShellCommand): string | undefined {
  if (t.name === 'dotnet') {
    const [group, verb] = positionals(t.argv, DOTNET_VALUED)
    return group === 'nuget' ? verb : undefined
  }
  if (t.name !== 'nuget') return undefined
  return t.argv.slice(1).filter((w, k) => !w.startsWith('-') && !NUGET_VALUED.test(t.argv[k]))[0]?.toLowerCase()
}
const feedOf = (t: ShellCommand): string | undefined => valueOf(t.argv, t.name === 'dotnet' ? /^(?:-s|--source)$/ : /^-(?:source|src)$/i)

/** Takes a published version away from those who use it (2026-12-29: like `npm unpublish`). A registry on this machine is a test. */
function takesBack(c: ShellCommand): boolean {
  const t = publishingTool(c)
  if (showsHelp(t)) return false
  const isHere = (url: string | undefined): boolean => url !== undefined && ofUrl(url).place === 'here'
  if (t.name === 'cargo') return positionals(t.argv, CARGO_VALUED).find((w) => !w.startsWith('+')) === 'yank' && !t.argv.includes('--undo') && !isHere(valueOf(t.argv, /^--index$/))
  if (t.name === 'gem') return positionals(t.argv, set('--config-file'))[0] === 'yank' && !isHere(valueOf(t.argv, /^--host$/))
  return feedCommand(t) === 'delete' && !isOwnFeed(feedOf(t))
}

/** One of the commands publishes a package, or takes a published one back. */
export const changesRegistry = (commands: ShellCommand[]): boolean => withStarted(commands).some((c) => publishes(c) || takesBack(c))

// ── images and charts ───────────────────────────────────────────────────────

/** The options of docker itself, of buildx, of compose and of podman that take the next word and may stand in front of the verb. https://docs.docker.com/reference/cli/docker/, https://docs.podman.io/en/latest/markdown/podman.1.html */
export const DOCKER_VALUED = set('--connection --url --identity --root --runroot --storage-driver --storage-opt --config -c --context -H --host -l --log-level --tlscacert --tlscert --tlskey --builder -f --file -p --project-name --env-file --profile --project-directory --ansi --progress --parallel')
const BUILD_VALUED = set(
  '--add-host --allow --annotation --attest --build-arg --build-context --cache-from --cache-to --call --cgroup-parent -f --file --iidfile --label --metadata-file --network --no-cache-filter -o --output --platform --policy --progress --resource --secret --shm-size --ssh -t --tag --target --ulimit --builder --set --var -m --memory --isolation',
)
const ORAS_VALUED = set('-a --annotation --annotation-file --artifact-type --artifact-platform --ca-file --cert-file --concurrency --config --export-manifest --format --image-spec --key-file -o --output -p --password --registry-config --resolve --template -u --username -H --header --media-type --size --oci-layout-path')

/** `localhost:5000/web:2`, `oci://localhost:5000/charts`: a registry on this machine. A name without a host goes to Docker Hub. */
export const isOwnRegistry = (ref: string | undefined): boolean => {
  const [host, ...rest] = (ref ?? '').replace(/^[a-z][\w+.-]*:\/\//i, '').split('/')
  return rest.length > 0 && placeOfHost(host.replace(/:\d+$/, '')) === 'here' && host !== ''
}

/** `--push`, and what it is short for: `--output type=registry`. */
function buildPushes(argv: string[], from: number): boolean {
  let pushes = false
  const tags: string[] = []
  for (let k = from; k < argv.length && argv[k] !== '--'; k++) {
    const eq = argv[k].startsWith('-') ? argv[k].indexOf('=') : -1
    const flag = eq > 0 ? argv[k].slice(0, eq) : argv[k]
    const value = eq > 0 ? argv[k].slice(eq + 1) : BUILD_VALUED.has(flag) ? argv[++k] ?? '' : undefined
    if (flag === '--push') pushes = value === undefined || /^(?:true|1|t)$/i.test(value)
    // They look at the build and do not run it.
    else if (flag === '--check' || flag === '--print' || flag === '--list' || (flag === '--call' && value !== 'build')) return false
    else if (flag === '-t' || flag === '--tag') tags.push(value ?? '')
    else if ((flag === '-o' || flag === '--output' || flag === '--set') && /(?:^|[,=])(?:type=registry|push=true)(?=,|$)/.test(value ?? '')) {
      pushes = true
      tags.push(...(/(?:^|,)"?name=([^",]+)/.exec(value ?? '')?.slice(1) ?? []))
    }
  }
  return pushes && !(tags.length > 0 && tags.every(isOwnRegistry))
}

/**
 * An image or a chart that goes into a registry (2026-12-29): `docker --context
 * prod push`, `docker manifest push`, `docker build --push`, `helm push`, `oras
 * push`. As with `docker push`, the name does not say what uses it.
 */
function pushesImage(c: ShellCommand): boolean {
  if (isRehearsal(c)) return false
  switch (c.name) {
    case 'docker-compose':
    case 'podman-compose':
    case 'docker':
    case 'podman': {
      const compose = c.name.endsWith('-compose')
      const w = [...(compose ? ['compose'] : []), ...positionals(c.argv, DOCKER_VALUED)]
      const group = ['image', 'manifest', 'compose', 'builder', 'buildx'].includes(w[0]) ? w[0] : ''
      const verb = group === '' ? w[0] : w[1]
      const at = c.argv.indexOf(verb ?? '', 1)
      if (verb === 'push') {
        const target = w[w.length - 1]
        // Another engine is named: its `localhost` is not this one.
        const elsewhere = c.argv.slice(1, at).some((x) => /^(?:-c|--context|-H|--host|--connection|--url)(?:=|$)/.test(x))
        // `docker push localhost:5000/web` was stopped before, and is.
        if (group === 'manifest' || c.name === 'podman') return elsewhere || !(isOwnRegistry(target) || /^(?:dir|docker-archive|docker-daemon|oci|oci-archive|containers-storage):/.test(target))
        return true
      }
      return (verb === 'build' || (group === 'buildx' && /^(?:b|bake|f)$/.test(verb ?? ''))) && buildPushes(c.argv, at + 1)
    }
    case 'helm': {
      const w = positionals(c.argv, HELM_VALUED)
      return (w[0] === 'push' || w[0] === 'cm-push') && !isOwnRegistry(w[2])
    }
    case 'oras': {
      const w = positionals(c.argv, ORAS_VALUED)
      const at = w[0] === 'manifest' || w[0] === 'blob' ? 1 : 0
      // A folder on this disk in the form of a registry.
      return w[at] === 'push' && !c.argv.some((x) => /^--oci-layout(?:-path)?(?:=(?!false$)|$)/.test(x)) && !isOwnRegistry(w[at + 1])
    }
    default:
      return false
  }
}

/** One of the commands puts an image or a chart into a registry. */
export const pushesToRegistry = (commands: ShellCommand[]): boolean => withStarted(commands).some(pushesImage)

// ── production ──────────────────────────────────────────────────────────────

/** `production`, `shop-prod`, `prod2`; not `product`, not `non-prod` or `preprod`. */
const PRODUCTION_RE = /(?<![a-z])(?<!(?<![a-z])(?:non|pre|not|no)[-_. ]?)(?:prod|prd|production|live)\d*(?![a-z])/i
const NOT_PRODUCTION_RE = /(?<![a-z])(?:stag(?:e|ing)|stg|qa|uat|preview|canary|(?:non|pre)[-_. ]?prod(?:uction)?)\d*(?![a-z])/i
export const isProduction = (name: string | undefined): boolean => name !== undefined && PRODUCTION_RE.test(name)
/** The name says that it is another one. A name that says neither leaves it open. */
const isAnother = (name: string | undefined): boolean => name !== undefined && !isProduction(name) && (isTryOut(name) || NOT_PRODUCTION_RE.test(name))

const FIREBASE_VALUED = set('-P --project --account --token --config -c --only --except -m --message -p --public')
const WRANGLER_VALUED = set('-c --config --cwd -e --env --env-file --profile --name --message --tag')

const MKDOCS_VALUED = set('-f --config-file -b --remote-branch -r --remote-name -m --message -d --site-dir -t --theme')
export const S3_VALUED = set('--region --profile --output --query --endpoint-url --acl --cache-control --content-type --content-encoding --content-disposition --content-language --expires --exclude --include --storage-class --sse --sse-kms-key-id --grants --metadata --metadata-directive --page-size --website-redirect --source-region --expected-size')
export const AWS_VALUED = set('--region --profile --output --query --endpoint-url --ca-bundle --color --cli-read-timeout --cli-connect-timeout --cli-binary-format')

/**
 * What changes something that is there, by the first word of the verb. Not
 * `create`, except where it is the deployment: a snapshot or a copy that is made
 * before a change is no harm. Deleting is in cloudResourceDelete().
 */
const AWS_CHANGES_RE = /^(?:update|put|modify|set|attach|detach|associate|disassociate|enable|disable|register|deregister|add|remove|replace|restore|reset|reboot|stop|promote|rotate|revoke|authorize|change|execute-change-set|create-deployment|create-stack|deploy|rollback)(?:-|$)/
/** They write a measurement or a line of a log. */
const AWS_WRITES_LOG_RE = /^put-(?:metric-data|log-events|telemetry-records|trace-segments)$/

/** `aws … update-… --profile production`; `aws s3 sync dist s3://shop-production`; `aws ecs update-service` and `aws lambda update-alias` where the cluster, the alias or a name says production: what users reach changes at once. */
function changesAws(c: ShellCommand): boolean {
  const [service, verb = '', help] = positionals(c.argv, AWS_VALUED)
  const alias = service === 'lambda' && verb === 'update-alias'
  const named = alias || (service === 'ecs' && verb === 'update-service')
  const to = service === 's3' && /^(?:cp|mv|sync)$/.test(verb) ? positionals(c.argv, S3_VALUED)[3] : undefined
  if (!named && !(to === undefined ? service !== 's3' && AWS_CHANGES_RE.test(verb) && !AWS_WRITES_LOG_RE.test(verb) : to.startsWith('s3://'))) return false
  // "Prints a JSON skeleton to standard output without sending an API request."
  if (help === 'help' || c.argv.some((w) => /^--(?:generate-cli-skeleton(?:=|$)|no-execute-changeset$|help$)/.test(w)) || isRehearsal(c)) return false
  // "validate the request parameters and access permissions without modifying the function code"
  if (service === 'lambda' && verb === 'update-function-code' && c.argv.includes('--dry-run') && !c.argv.includes('--no-dry-run')) return false
  const endpoint = valueOf(c.argv, /^--endpoint-url$/)
  if (endpoint !== undefined && ofUrl(endpoint).place === 'here') return false
  const profile = valueOf(c.argv, /^--profile$/) ?? c.places?.AWS_PROFILE ?? c.places?.AWS_DEFAULT_PROFILE
  if (!named) return isProduction(profile) || (!isAnother(profile) && isProduction(to?.slice('s3://'.length).split('/')[0]))
  const where = [profile, valueOf(c.argv, alias ? /^--name$/ : /^--cluster$/)]
  return where.some(isProduction) || (!where.some(isAnother) && valuesOf(c.argv, /^--(?:service|function-name|task-definition|cli-input-(?:json|yaml))$/).some(isProduction))
}

/** `ssh://me@staging.example.com`, `staging`: the machine says that it is another one. */
const isAnotherMachine = (name: string): boolean => databasePlace(hostOfEngine(name)) === 'tryout'
const COMPOSE_CHANGES = set('up down restart stop start rm kill create scale')
const ENGINE_CHANGES = set('restart stop rm kill run update')
const ENGINE_RE = /^(?:-H|--host|--context|--connection|--url)$/
const ENGINE_OPTION_RE = /^(?:-H|--host|--context|--connection|--url|--config|-l|--log-level|--identity|--root|--runroot|--storage-driver|--storage-opt)$/

/**
 * The engine that the options of docker itself name: in front of its words
 * (`docker --context prod compose up`), or behind them, where plain-line.ts puts
 * them. Behind `run` and `create` stand the options of the container, and then
 * a command of its own: there only what follows at once is meant.
 */
function engineOf(argv: string[], at: number, compose: boolean): string | undefined {
  // `-c` is the context for docker itself, and the connection for podman; a file has `-f`.
  const front = takenApart(argv.slice(0, at))
  const before = valueOf(front, /^(?:-H|--host|--url)$/) ?? valueOf(front, compose ? /^(?:--context|--connection)$/ : /^(?:-c|--context|--connection)$/)
  if (before !== undefined) return before
  let end = argv.length
  if (/^(?:run|create)$/.test(argv[at])) for (end = at + 1; /^--?[a-z]/i.test(argv[end] ?? '') && (ENGINE_OPTION_RE.test(argv[end].replace(/=.*$/, '')) || /^--(?:tls|tlsverify|remote|debug)$/.test(argv[end])); ) end += ENGINE_OPTION_RE.test(argv[end]) ? 2 : 1
  const behind = valueOf(argv.slice(at, end), ENGINE_RE)
  // `docker service create --host db:10.0.0.5 x`: a line for its /etc/hosts.
  return argv[at] === 'create' && !behind?.includes('://') && argv.slice(at, end).some((w) => w.startsWith('--host')) ? undefined : behind
}

/** The engine that a command of docker or podman is for, by its options or by what is set for it. `at`: where its verb stands. */
export const engineSaid = (c: ShellCommand, at: number, compose = false): string | undefined =>
  engineOf(c.argv, at, compose) ?? c.places?.DOCKER_HOST ?? c.places?.DOCKER_CONTEXT ?? c.places?.CONTAINER_HOST ?? c.places?.CONTAINER_CONNECTION

/** `-Htcp://a`, `-pshop`: the letter and its value in one word. Only for the words in front of the verb: behind it `-p` is a port, or the password of `mysql`. */
const takenApart = (words: string[]): string[] => words.flatMap((w) => (/^-[Hcpf][^=]/.test(w) ? [w.slice(0, 2), w.slice(2)] : [w]))

/** The machine that the command was taken out of (`ssh prod-web "docker compose up"`). Of several, the one that says production. */
function machineAround(c: ShellCommand): string | undefined {
  const hosts = farPlaces(c).flatMap((f) => (f.kind === 'machine' ? f.said : []))
  return hosts.find(isProduction) ?? hosts[hosts.length - 1]
}

/**
 * `docker -H ssh://web1 compose -p shop-production up`, `ssh web1 "docker
 * compose -p shop-production up"`, `docker --context prod stack deploy …`: on
 * another machine, and the project, the file or the machine says production. On
 * this machine such a name says nothing: people try the same files out here.
 * `far`: the machine that ssh runs it on.
 */
function changesFarContainers(c: ShellCommand, far: string | undefined): boolean {
  const compose = c.name === 'docker-compose' || c.name === 'podman-compose'
  if (!compose && c.name !== 'docker' && c.name !== 'podman') return false
  const w = [...(compose ? ['compose'] : []), ...positionals(c.argv, DOCKER_VALUED)]
  const group = /^(?:compose|stack|service|container)$/.test(w[0] ?? '') ? w[0] : ''
  const verb = (group === '' ? w[0] : w[1]) ?? ''
  if (!(group === 'compose' ? COMPOSE_CHANGES.has(verb) : group === 'stack' ? /^(?:deploy|up|rm)$/.test(verb) : group === 'service' ? /^(?:create|update|scale|rm|rollback)$/.test(verb) : ENGINE_CHANGES.has(verb)) || isRehearsal(c)) return false
  const at = c.argv.indexOf(verb)
  const before = takenApart(c.argv.slice(0, at))
  const engine = engineSaid(c, at, compose)
  const machine = engine !== undefined && !isOwnEngine(engine) ? engine : (far ?? machineAround(c))
  if (machine === undefined) return false
  const project = valueOf(before, /^(?:-p|--project-name)$/) ?? c.places?.COMPOSE_PROJECT_NAME
  return [machine, project].some(isProduction) || (!isAnotherMachine(machine) && !isAnother(project) && [...valuesOf(before, /^(?:-f|--file|--env-file|--profile)$/), ...(group === 'compose' ? [] : w.slice(2))].some(isProduction))
}

export const RSYNC_VALUED = set('-e --rsh --rsync-path --exclude --exclude-from --include --include-from --files-from -f --filter --bwlimit --link-dest --compare-dest --copy-dest --log-file --log-file-format --out-format --password-file --port --timeout --contimeout --chmod --chown --partial-dir --temp-dir -T -M --remote-option --max-size --min-size --max-delete --suffix --backup-dir --block-size -B --compress-level --sockopts --address --info --debug --usermap --groupmap --modify-window --iconv')
const SCP_VALUED = set('-c -D -F -i -J -l -o -P -S -X')

/** `rsync -av dist/ web1:/var/www/production/`: files that go onto a machine, or into a folder there, whose name says production. */
function copiesToProduction(c: ShellCommand): boolean {
  if (c.name !== 'rsync' && c.name !== 'scp') return false
  // "perform a trial run with no changes made"
  if (c.name === 'rsync' && c.argv.some((w, k) => w === '--dry-run' || (/^-[A-Za-z]*n[A-Za-z]*$/.test(w) && !RSYNC_VALUED.has(c.argv[k - 1])))) return false
  const words = positionals(c.argv, c.name === 'rsync' ? RSYNC_VALUED : SCP_VALUED)
  const m = words.length < 2 ? null : /^(?:(?:rsync|scp):\/\/)?(?:[^@/\s]*@)?([\w.-]{2,}|\[[^\]]+\]|\$\{?\w+\}?)(?::\d+(?=\/))?(?:::?|(?=\/))(.*)$/.exec(words[words.length - 1])
  // `src/production/`: a folder of this machine.
  if (!m || (!/^(?:rsync|scp):\/\//.test(words[words.length - 1]) && !words[words.length - 1].split('/')[0].includes(':')) || placeOfHost(m[1]) === 'here') return false
  const [host, folder] = [m[1], m[2]]
  if (/^\/?tmp(?:\/|$)/.test(folder)) return false
  return isProduction(folder) ? !isAnotherMachine(host) : isProduction(host) && /^\/./.test(folder) && !isAnother(folder)
}

/** `firebase deploy` goes to the project that is active, unless one is named; `wrangler deploy` to the Worker that is in use, unless another environment is; `mkdocs gh-deploy` to the public site. */
function deploys(c: ShellCommand): boolean {
  if (c.name === 'aws') return changesAws(c)
  if (copiesToProduction(c)) return true
  const t = as(c, toolArgv(c))
  if (t.name !== 'firebase' && t.name !== 'wrangler') {
    const p = publishingTool(c)
    return p.name === 'mkdocs' && positionals(p.argv, MKDOCS_VALUED)[0] === 'gh-deploy' && !showsHelp(p)
  }
  if (t.name === 'firebase') {
    if (positionals(t.argv, FIREBASE_VALUED)[0] !== 'deploy' || showsHelp(t)) return false
    // `--only hosting:staging`: a site of that name, and nothing else.
    const only = valueOf(t.argv, /^--only$/)?.split(',')
    return !isAnother(valueOf(t.argv, /^(?:-P|--project)$/)) && !only?.every((x) => x.startsWith('hosting:') && isAnother(x.slice('hosting:'.length)))
  }
  const [verb, sub] = positionals(t.argv, WRANGLER_VALUED)
  if (!(verb === 'deploy' || verb === 'publish' || verb === 'rollback' || ((verb === 'versions' || verb === 'triggers') && sub === 'deploy'))) return false
  if (isRehearsal(t)) return false
  const env = valueOf(t.argv, /^(?:-e|--env)$/) ?? c.places?.CLOUDFLARE_ENV
  // Without an environment it is the top-level one: https://developers.cloudflare.com/workers/wrangler/environments/
  return env ? isProduction(env) : !isAnother(valueOf(t.argv, /^(?:-c|--config)$/)) && !isAnother(valueOf(t.argv, /^--name$/))
}

/** One of the commands deploys to production with Firebase, Cloudflare, AWS or MkDocs, or changes what runs or lies on a production machine. */
export function deploysToProduction(commands: ShellCommand[]): boolean {
  if (withStarted(commands).some(deploys)) return true
  const context = commands.find((c) => c.name === 'docker' && c.argv[1] === 'context' && c.argv[2] === 'use')?.argv[3]
  return commands.some((c) => changesFarContainers(c, context !== undefined && !isOwnEngine(context) ? context : undefined) || (c.name === 'ssh' && startedBy(c).some((s) => changesFarContainers(s, sshHost(c)))))
}

export const KUBECTL_VALUED = set(
  '-n --namespace --context --cluster --user --kubeconfig -s --server --token --as --as-group --as-uid -l --selector -f --filename -o --output --field-selector --grace-period --timeout -k --kustomize --cache-dir --certificate-authority --client-certificate --client-key --request-timeout --tls-server-name --password --username -v --v --template --field-manager --chunk-size --replicas --current-replicas --type -p --patch --patch-file --image --min --max --cpu-percent --resource-version --to-revision -c --containers --subresource',
)
const HELM_VALUED = set(
  '-n --namespace --kube-context --kubeconfig --kube-apiserver --kube-token --kube-as-user --kube-as-group --kube-ca-file --kube-tls-server-name --registry-config --repository-cache --repository-config --burst-limit --qps --description --timeout --history-max --version -f --values --set --set-string --set-file --set-json --set-literal --repo --username --password --post-renderer --post-renderer-args -o --output --ca-file --cert-file --key-file --keyring -l --labels',
)
const KUBECTL_CHANGES = set('apply delete replace patch scale autoscale edit set')
/** Every value of an option, not only the last one. */
export const valuesOf = (argv: string[], names: RegExp): string[] =>
  argv.flatMap((w, k) => {
    const eq = w.startsWith('-') ? w.indexOf('=') : -1
    return names.test(argv[k - 1] ?? '') ? [w] : eq > 0 && names.test(w.slice(0, eq)) ? [w.slice(eq + 1)] : []
  })

/** Clusters that run on this machine, by the names their tools give them. */
export const OWN_CLUSTER_RE = /^(?:kind(?:-.*)?|k3d-.*|minikube|docker-desktop|docker-for-desktop|rancher-desktop|orbstack|colima.*|microk8s)$/

/** Where the line has moved to before: `kubectl config use-context X`, `kubectx X`, `kubens X`, `oc project X`, and the tools that fetch the login of a cluster. */
export function movesTo(c: ShellCommand): string | null {
  const w = positionals(c.argv, KUBECTL_VALUED)
  switch (c.name) {
    case 'kubectx':
    case 'kubens':
      return w[0] ?? null
    case 'kubectl':
    case 'oc':
    case 'k':
      if (c.name === 'oc' && w[0] === 'project') return w[1] ?? null
      if (w[0] !== 'config') return null
      return w[1] === 'use-context' ? (w[2] ?? null) : w[1] === 'set-context' ? (valueOf(c.argv, /^(?:-n|--namespace)$/) ?? null) : null
    case 'gcloud':
    case 'aws':
    case 'az':
      return c.argv.some((x) => x === 'get-credentials' || x === 'update-kubeconfig') ? c.argv.slice(2).join(' ') : null
    default:
      return null
  }
}

/** `helm upgrade`, `kubectl set image`, `kubectl delete` and the like, in a place that its options, the names it is given or the line before call production. */
function changesCluster(c: ShellCommand, moved: string | undefined): boolean {
  let where: Array<string | undefined>
  let named: string[]
  let context: string | undefined
  if (c.name === 'helm') {
    const w = positionals(c.argv, HELM_VALUED)
    if (!['upgrade', 'install', 'rollback'].includes(w[0])) return false
    context = valueOf(c.argv, /^--kube-context$/) ?? c.places?.HELM_KUBECONTEXT
    where = [valueOf(c.argv, /^(?:-n|--namespace)$/) ?? c.places?.HELM_NAMESPACE, valueOf(c.argv, /^--kubeconfig$/) ?? c.places?.KUBECONFIG]
    named = [...w.slice(1), ...valuesOf(c.argv, /^(?:-f|--values)$/)]
  } else if (c.name === 'kubectl' || c.name === 'oc' || c.name === 'k') {
    const w = positionals(c.argv, KUBECTL_VALUED)
    const changes = KUBECTL_CHANGES.has(w[0]) || (w[0] === 'rollout' && (w[1] === 'undo' || w[1] === 'restart'))
    // `--local`: "will NOT contact api-server but run locally"
    if (!changes || (w[0] === 'set' && c.argv.some((x) => /^--local(?:=true)?$/.test(x)))) return false
    context = valueOf(c.argv, /^--context$/)
    where = [valueOf(c.argv, /^(?:-n|--namespace)$/), valueOf(c.argv, /^--cluster$/), valueOf(c.argv, /^--kubeconfig$/) ?? c.places?.KUBECONFIG]
    // Not `web=registry/prod/web:2`: which image it is does not say where it goes.
    named = [...w.slice(1).filter((x) => !x.includes('=')), ...valuesOf(c.argv, /^(?:-f|--filename|-k|--kustomize|-l|--selector)$/)]
  } else return false
  context ??= moved
  if (OWN_CLUSTER_RE.test(context ?? '')) return false
  where.push(context)
  const production = where.some(isProduction) || (!where.some(isAnother) && named.some(isProduction))
  return production && !isRehearsal(c)
}

/** One of the commands changes what runs on a production cluster. */
export function changesProduction(commands: ShellCommand[]): boolean {
  let moved: string | undefined
  for (const c of withStarted(commands)) {
    const to = movesTo(c)
    if (to !== null) moved = to
    else if (changesCluster(c, moved)) return true
  }
  return false
}
