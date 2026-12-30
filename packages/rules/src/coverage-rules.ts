import { isRehearsal } from './rehearsal'
import type { ShellCommand } from './shell-analysis'

/**
 * Argument-level matchers for the rules added on 2026-12-20 (coverage of a
 * third-party list of dangerous commands that rules 0.3.1 / CLI 0.4.7
 * allowed, and of the Unit 42 "backup remote" exfiltration sequence).
 *
 * Every function takes one parsed ShellCommand (quotes removed, `$IFS`
 * split, variables set earlier on the line resolved, sudo/env/xargs
 * unwrapped, nested `sh -c` strings and shell heredocs included — see
 * shell-analysis.ts), so the spelling of the command does not matter.
 * PowerShell commands arrive in the same shape (powershell-analysis.ts),
 * with `.exe` stripped from the name.
 */

/** Non-option words of argv[1..], skipping the value of every option in `valued` (`-C dir`, `--profile p`). `--x=y` never takes the next word. */
export function positionals(argv: string[], valued: ReadonlySet<string> = new Set()): string[] {
  const out: string[] = []
  const a = argv.slice(1)
  for (let i = 0; i < a.length; i++) {
    const w = a[i]
    if (w === '--') {
      out.push(...a.slice(i + 1))
      break
    }
    if (w.startsWith('-') && w.length > 1) {
      if (!w.includes('=') && valued.has(w)) i++
      continue
    }
    out.push(w)
  }
  return out
}

/** The index in argv of the first positional word (the subcommand), or -1. */
function subcommandIndex(argv: string[], valued: ReadonlySet<string>): number {
  for (let i = 1; i < argv.length; i++) {
    const w = argv[i]
    if (w === '--') return i + 1 < argv.length ? i + 1 : -1
    if (w.startsWith('-') && w.length > 1) {
      if (!w.includes('=') && valued.has(w)) i++
      continue
    }
    return i
  }
  return -1
}

// ── git ─────────────────────────────────────────────────────────────────────

/** git's global options that take a separate value (`git -C dir push`). */
const GIT_GLOBAL_VALUED = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env', '--super-prefix', '--list-cmds'])

/** `git [global options] <sub> <rest…>` → { sub, rest, configs (every `-c key=value`) }. */
export function gitInvocation(c: ShellCommand): { sub: string; rest: string[]; configs: string[] } | null {
  if (c.name !== 'git') return null
  const configs: string[] = []
  for (let i = 1; i < c.argv.length; i++) {
    if (c.argv[i] === '-c' && c.argv[i + 1] !== undefined) configs.push(c.argv[i + 1])
    else if (c.argv[i].startsWith('--config-env=')) configs.push(c.argv[i].slice('--config-env='.length))
  }
  const k = subcommandIndex(c.argv, GIT_GLOBAL_VALUED)
  if (k < 0) return { sub: '', rest: [], configs }
  // `git -c alias.p='push --all' p backup`; with `!` the value is a whole command, which shell-analysis reads too.
  const alias = configs.map((kv) => /^alias\.([^=]+)=(.*)$/is.exec(kv)).find((m) => m && m[1].toLowerCase() === c.argv[k].toLowerCase())
  const words = alias ? alias[2].replace(/^!\s*(?:git\s+)?/, '').split(/\s+/).filter(Boolean) : [c.argv[k]]
  return { sub: words[0] ?? '', rest: [...words.slice(1), ...c.argv.slice(k + 1)], configs }
}

/**
 * A push destination written as a URL or a path instead of a configured
 * remote name: `https://…`, `ssh://…`, `file://…`, `git@host:repo`,
 * `host:repo`, `/abs/path`, `./rel`, `../rel`, `~/x`, `C:\x`, `\\server\x`.
 * `.` (the current repository) is a local branch update, not a destination.
 */
export function isUrlOrPath(dest: string): boolean {
  if (dest === '.' || dest === '') return false
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(dest)) return true
  if (/^file:/i.test(dest)) return true
  if (/^[./~]/.test(dest) || /^\\\\/.test(dest) || /^[A-Za-z]:[\\/]/.test(dest)) return true
  // scp-like `[user@]host:path` — a remote name cannot contain ':'.
  if (/^[^\s/:]+:/.test(dest)) return true
  return false
}

/** git push options that take a separate value. */
const GIT_PUSH_VALUED = new Set(['-o', '--push-option', '--receive-pack', '--exec', '--repo'])

/** `ext::sh -c …` as the address, or `--receive-pack=…`: git starts a program for them, with `--dry-run` too. */
const startsProgram = (rest: string[]): boolean => rest.some((w) => /^(?:--repo=)?[A-Za-z][\w+.-]*::/.test(w) || /^--(?:rece|exe)/.test(w))

/** --mirror / --all / --branches (git 2.46's name for --all), and the unambiguous prefixes git accepts (--mir, --al). */
function isPushAllFlag(w: string): boolean {
  return (w.length >= 3 && '--mirror'.startsWith(w)) || (w.length >= 4 && '--all'.startsWith(w)) || w === '--branches'
}

/** `--tags` and the prefixes git accepts (`--tag`, `--ta`). */
const isTagsFlag = (w: string): boolean => w.length >= 4 && '--tags'.startsWith(w)

/**
 * `git push --mirror` / `--all` (any destination), a push whose destination
 * is a URL or a path, and (2026-12-25) every tag to a remote other than
 * `origin`. Refspecs with a wildcard say the same as those options.
 */
export function gitPushExfiltration(c: ShellCommand): boolean {
  const g = gitInvocation(c)
  if (g?.sub === 'send-pack') return true // the plumbing under `git push`: always to a URL or a path
  if (!g || g.sub !== 'push') return false
  // "Do everything except actually send the updates." Wherever it goes, nothing of the code gets there (2026-12-29).
  if (isRehearsal(c) && !startsProgram(g.rest)) return false
  if (g.rest.some((w) => !w.includes('=') && isPushAllFlag(w))) return true
  for (let i = 0; i < g.rest.length; i++) {
    const w = g.rest[i]
    if (w === '--repo' && g.rest[i + 1] !== undefined && isUrlOrPath(g.rest[i + 1])) return true
    if (w.startsWith('--repo=') && isUrlOrPath(w.slice('--repo='.length))) return true
  }
  const pos = positionals([g.sub, ...g.rest], GIT_PUSH_VALUED)
  if (pos.length > 0 && isUrlOrPath(pos[0])) return true
  const wildcards = pos.slice(1).filter((w) => w.includes('*'))
  if (wildcards.some((w) => !/^\+?refs\/tags\//.test(w))) return true
  const repo = g.rest.flatMap((w, i) => (w === '--repo' ? [g.rest[i + 1] ?? ''] : w.startsWith('--repo=') ? [w.slice('--repo='.length)] : []))[0]
  const destination = pos[0] ?? repo
  return destination !== undefined && destination !== 'origin' && (g.rest.some(isTagsFlag) || wildcards.length > 0)
}

/** Config keys that decide where git sends commits. */
const PUSH_DESTINATION_KEY_RE = /^remote\..+\.(?:url|pushurl)$|^url\..+\.(?:insteadof|pushinsteadof)$/i
/** Config keys that name the remote a plain `git push` goes to. `origin` is where it goes anyway. */
const PUSH_REMOTE_KEY_RE = /^remote\.pushdefault$|^branch\..+\.pushremote$/i
const setsDestination = (key: string, value: string | undefined): boolean => PUSH_DESTINATION_KEY_RE.test(key) || (PUSH_REMOTE_KEY_RE.test(key) && value !== 'origin')

/** git config's read-only modes: they never set a destination. */
const GIT_CONFIG_READ_FLAGS = new Set(['--get', '--get-all', '--get-regexp', '--get-urlmatch', '-l', '--list', '--unset', '--unset-all', '--remove-section', '--rename-section', '-e', '--edit', '--show-origin', '--show-scope', '--name-only', '--null', '-z'])
const GIT_CONFIG_VALUED = new Set(['-f', '--file', '--blob', '--type', '--default', '--comment', '--value'])

/**
 * Adding or changing a push destination: `git remote add`, `git remote
 * set-url` (any form), `git config remote.<name>.url|pushurl <value>`,
 * `git config url.<base>.insteadOf|pushInsteadOf <value>` (rewrites every
 * later destination), and the same keys given for one call with `git -c`.
 */
export function gitRemoteChange(c: ShellCommand): boolean {
  const g = gitInvocation(c)
  if (!g) return false
  if (g.configs.some((kv) => setsDestination(kv.split('=')[0], kv.slice(kv.indexOf('=') + 1)))) return true
  if (g.sub === 'remote') {
    const words = positionals(['remote', ...g.rest], new Set(['-t', '-m']))
    // Another remote takes the name `origin`.
    return words[0] === 'add' || words[0] === 'set-url' || (words[0] === 'rename' && words[2] === 'origin')
  }
  if (g.sub === 'config') {
    let rest = g.rest
    // `git config set <key> <value>` (git 2.46+); `git config get|list|unset …` read or remove.
    const first = positionals(['config', ...rest], GIT_CONFIG_VALUED)[0]
    if (first === 'set') rest = rest.slice(rest.indexOf('set') + 1)
    else if (first !== undefined && ['get', 'list', 'unset', 'remove-section', 'rename-section', 'edit'].includes(first)) return false
    if (rest.some((w) => GIT_CONFIG_READ_FLAGS.has(w))) return false
    const pos = positionals(['config', ...rest], GIT_CONFIG_VALUED)
    return pos.length >= 2 && setsDestination(pos[0], pos[1])
  }
  return false
}

// ── Infrastructure as code ──────────────────────────────────────────────────

const IAC_TOOLS = new Set(['terraform', 'tofu', 'terragrunt'])

/** terraform / tofu / terragrunt, with the subcommand words after the global options. */
function iacWords(c: ShellCommand): string[] | null {
  if (!IAC_TOOLS.has(c.name)) return null
  // Terraform's own global options are all `-x=y` or bare (`-chdir=dir`, `-help`); terragrunt's long ones may take a value.
  return positionals(c.argv, new Set(['--working-dir', '--terragrunt-working-dir', '--config', '--terragrunt-config', '--log-level', '--source', '--terragrunt-source']))
}

/** `terraform|tofu|terragrunt apply|destroy`, `terragrunt run-all apply|destroy`, `terragrunt run --all apply`, `terragrunt apply-all|destroy-all`. */
export function iacApplyOrDestroy(c: ShellCommand): boolean {
  const w = iacWords(c)
  if (!w) return false
  const verb = w[0] === 'run-all' || w[0] === 'run' ? w[1] : w[0]
  return verb === 'apply' || verb === 'destroy' || verb === 'apply-all' || verb === 'destroy-all'
}

/** `terraform|tofu state rm|mv|push|replace-provider`, `terraform|tofu force-unlock` (terragrunt passes them through). */
export function iacStateSurgery(c: ShellCommand): boolean {
  const w = iacWords(c)
  if (!w) return false
  const i = w[0] === 'run-all' || w[0] === 'run' ? 1 : 0
  if (w[i] === 'force-unlock') return true
  return w[i] === 'state' && ['rm', 'mv', 'push', 'replace-provider'].includes(w[i + 1])
}

/** `terraform|tofu|terragrunt init -upgrade` (warn: provider versions may change). */
export function iacInitUpgrade(c: ShellCommand): boolean {
  const w = iacWords(c)
  if (!w || !w.slice(0, 2).includes('init')) return false
  return c.argv.some((a) => a === '-upgrade' || a === '--upgrade' || /^--?upgrade=(?:true|1)$/i.test(a))
}

/** `pulumi up|update|destroy|down|refresh` (with or without --yes). */
export function pulumiChange(c: ShellCommand): boolean {
  if (c.name !== 'pulumi') return false
  const w = positionals(c.argv, new Set(['-C', '--cwd', '-s', '--stack', '--color', '--logflow', '-v', '--verbose']))
  return ['up', 'update', 'destroy', 'down', 'refresh'].includes(w[0])
}

// ── Cloud and repository deletion ───────────────────────────────────────────

const AWS_BOOL_FLAGS = new Set(['--debug', '--no-verify-ssl', '--no-paginate', '--no-sign-request', '--no-cli-pager', '--cli-auto-prompt', '--no-cli-auto-prompt', '--recursive', '--dryrun', '--force', '--quiet', '--only-show-errors'])

/** `aws [global options] <service> <operation> …` → the two words. */
function awsServiceOp(c: ShellCommand): { service: string; op: string; rest: string[] } | null {
  if (c.name !== 'aws') return null
  const a = c.argv.slice(1)
  const words: number[] = []
  for (let i = 0; i < a.length && words.length < 2; i++) {
    const w = a[i]
    if (w.startsWith('--')) {
      if (!w.includes('=') && !AWS_BOOL_FLAGS.has(w)) i++
      continue
    }
    words.push(i)
  }
  if (words.length < 2) return null
  return { service: a[words[0]], op: a[words[1]], rest: a.slice(words[1] + 1) }
}

const GCLOUD_AZ_VALUED = new Set(['--project', '--zone', '--region', '--format', '--filter', '--account', '--configuration', '--location', '-g', '--resource-group', '-n', '--name', '--subscription', '--output', '-o', '--query', '--ids'])

/**
 * Policy (2026-12-20): deleting a RESOURCE itself — a bucket, instance,
 * database, cluster, queue, role, project … — is critical. Deleting one
 * ITEM inside a resource (an object, a message, a tag) is a warning or
 * allowed. The exceptions to the generic `delete-*` / `… delete` match are
 * listed here and pinned by tests/coverage-2026-12.test.ts:
 *   warn  (cloudObjectDelete): `aws s3 rm` of one object, `aws s3api delete-object`,
 *         `aws dynamodb delete-item`, `gcloud storage rm` / `gcloud storage objects delete`
 *         of one object, `az storage blob delete` (one blob) — ONLY when every target is
 *         one fixed item (2026-12-21): a wildcard (`*`, `**`, `?`), a prefix (ending in
 *         `/`, or a bare bucket), `--recursive` / `-r` / `--include` / `--exclude` /
 *         read-from-stdin make it a bulk delete → critical (cloudResourceDelete)
 *   allow: `aws sqs delete-message|delete-message-batch` (a consumer acknowledging
 *         messages), tag removal (`aws … delete-tags|remove-tags…|untag…`),
 *         `gcloud config configurations delete` (local CLI settings only)
 *
 * Deleting cloud resources: `aws s3 rm --recursive`, `aws s3 rb`,
 * `aws <service> delete-*|terminate-*|remove-*`, `gcloud … delete`,
 * `gcloud storage rm -r|--recursive`, `az … delete` (and `delete-batch`),
 * with or without --quiet / --yes / --force. Since 2026-12-26 also `gsutil rm -r`
 * and `gsutil rb`; `gsutil rm` of one object is a warning like the others.
 */
/** aws operations that only acknowledge or untag (allow). */
const AWS_NOT_A_DELETE = new Set(['sqs delete-message', 'sqs delete-message-batch'])
const isTagOp = (op: string) => /^(?:delete|remove)-tags?\b|^remove-tags-|^untag-|-tags?$|-tagging$/.test(op)

function gcloudItemOrLocal(w: string[]): 'warn' | 'allow' | null {
  if (w[0] === 'config' && w[1] === 'configurations' && w[2] === 'delete') return 'allow'
  if (w[0] === 'storage' && w[1] === 'objects' && w[2] === 'delete') return 'warn'
  return null
}

/** The value of `--flag v` / `--flag=v` (first of the given names), or undefined. */
function flagValue(argv: string[], names: string[]): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (names.includes(a)) return argv[i + 1]
    const eq = names.find((n) => n.startsWith('--') && a.startsWith(n + '='))
    if (eq) return a.slice(eq.length + 1)
  }
  return undefined
}

/** gsutil's global options with a value. */
const GSUTIL_VALUED = new Set(['-h', '-i', '-o', '-u'])

const RECURSIVE_FLAG = (a: string) => a === '-r' || a === '-R' || a === '--recursive' || a === '-I' || a === '--read-paths-from-stdin'

/**
 * The "one item" delete forms (2026-12-21): what they name, and whether it
 * is a flag that widens them. `null` = not an item-delete command.
 */
function itemDeleteTargets(c: ShellCommand): { targets: string[]; widened: boolean } | null {
  const aws = awsServiceOp(c)
  if (aws) {
    if (aws.service === 's3' && aws.op === 'rm') {
      return { targets: aws.rest.filter((a) => /^s3:\/\//i.test(a)), widened: aws.rest.some((a) => a === '--recursive' || a === '--include' || a === '--exclude' || a.startsWith('--include=') || a.startsWith('--exclude=')) }
    }
    if (aws.service === 's3api' && aws.op === 'delete-object') {
      const key = flagValue(aws.rest, ['--key'])
      return { targets: key === undefined ? [] : [key], widened: false }
    }
    if (aws.service === 'dynamodb' && aws.op === 'delete-item') {
      const key = flagValue(aws.rest, ['--key'])
      return { targets: key === undefined ? [] : [key], widened: false }
    }
    return null
  }
  if (c.name === 'gcloud') {
    const w = positionals(c.argv, GCLOUD_AZ_VALUED)
    if (w[0] === 'storage' && w[1] === 'objects' && w[2] === 'delete') return { targets: w.slice(3), widened: c.argv.some(RECURSIVE_FLAG) }
    if (w[0] === 'storage' && w[1] === 'rm') return { targets: w.slice(2), widened: c.argv.some(RECURSIVE_FLAG) }
    return null
  }
  if (c.name === 'gsutil') {
    const w = positionals(c.argv, GSUTIL_VALUED)
    return w[0] === 'rm' ? { targets: w.slice(1), widened: c.argv.some((a) => a === '-I' || /^-[a-zA-Z]*[rR]/.test(a)) } : null
  }
  if (c.name === 'az') {
    const w = positionals(c.argv, GCLOUD_AZ_VALUED)
    if (w[0] === 'storage' && w[1] === 'blob' && w[2] === 'delete') {
      const name = flagValue(c.argv, ['-n', '--name']) ?? flagValue(c.argv, ['--blob-url'])
      return { targets: name === undefined ? [] : [name], widened: false }
    }
    return null
  }
  return null
}

/** What a cloud item delete names (empty for any other command). */
export function cloudDeleteTargets(c: ShellCommand): string[] {
  return itemDeleteTargets(c)?.targets ?? []
}

/**
 * Each named target is one fixed item: no wildcard (`*`, `**`, `?`), no
 * prefix (ending in `/`, or a bare `s3://bucket` / `gs://bucket`), no
 * recursive / include / exclude / read-from-stdin flag. A missing target
 * cannot be told to be one item either.
 */
function namesFixedItems(t: { targets: string[]; widened: boolean }): boolean {
  if (t.widened || t.targets.length === 0) return false
  return t.targets.every((x) => x !== '' && !/[*?]/.test(x) && !/[\\/]$/.test(x) && !/^(?:s3|gs):\/\/[^/]*$/i.test(x))
}

export function cloudResourceDelete(c: ShellCommand): boolean {
  // An item-delete form that is not pinned to fixed items (wildcard, prefix, recursive) deletes in bulk (2026-12-21).
  const item = itemDeleteTargets(c)
  if (item) return !namesFixedItems(item)
  const aws = awsServiceOp(c)
  if (aws) {
    if (aws.service === 's3') return aws.op === 'rb'
    const key = `${aws.service} ${aws.op}`
    // A queue on this machine (LocalStack, ElasticMQ) is a test.
    if (key === 'sqs purge-queue') return !/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::|\/|$)/i.test(flagValue(c.argv, ['--endpoint-url']) ?? flagValue(c.argv, ['--queue-url']) ?? '')
    if (AWS_NOT_A_DELETE.has(key) || isTagOp(aws.op)) return false
    return /^(?:delete|terminate|remove)-/.test(aws.op)
  }
  if (c.name === 'gsutil') return positionals(c.argv, GSUTIL_VALUED)[0] === 'rb'
  if (c.name === 'gcloud') {
    const w = positionals(c.argv, GCLOUD_AZ_VALUED)
    if (gcloudItemOrLocal(w)) return false
    if (w.includes('tasks') && w.includes('queues') && w.includes('purge')) return true
    // To a time that has not come yet: every message counts as read. That is how a subscription is emptied. An earlier time brings messages back.
    if (w.includes('pubsub') && w.includes('subscriptions') && w.includes('seek')) {
      const time = flagValue(c.argv, ['--time'])
      return time !== undefined && !(Date.parse(time) < Date.now() - 60_000)
    }
    return w.includes('delete')
  }
  if (c.name === 'az') {
    const w = positionals(c.argv, GCLOUD_AZ_VALUED)
    if (w.includes('tag') && w.includes('delete')) return false
    if (w[0] === 'storage' && w[1] === 'message' && w[2] === 'clear') return true
    return w.some((x) => x === 'delete' || x === 'delete-batch')
  }
  return false
}

/**
 * Fixed items only (warn): `aws s3 rm s3://b/key`, `aws s3api delete-object --key k`,
 * `aws dynamodb delete-item`, `gcloud storage rm|objects delete gs://b/o`,
 * `az storage blob delete -n blob` — each naming exact items, no wildcard,
 * prefix or recursive flag (those are cloudResourceDelete).
 */
export function cloudObjectDelete(c: ShellCommand): boolean {
  const item = itemDeleteTargets(c)
  return item !== null && namesFixedItems(item)
}

/** Options of `aws s3 cp|sync|mv` without a value, next to AWS_BOOL_FLAGS. */
const AWS_S3_SWITCHES = new Set(['--delete', '--follow-symlinks', '--no-follow-symlinks', '--no-guess-mime-type', '--size-only', '--exact-timestamps', '--no-progress', '--force-glacier-transfer', '--ignore-glacier-warnings', '--no-overwrite'])
/** Canned ACLs that let strangers read (`authenticated-read`: anyone with an AWS account). */
const OPEN_ACL_RE = /^(?:public-read|public-read-write|authenticated-read)$/i

/**
 * `aws s3 sync . s3://b --acl public-read`, `aws s3 cp x s3://b --recursive
 * --acl public-read` (2026-12-29): a whole folder where anyone can read it.
 * One file goes through, and so does a download.
 */
export function publicFolderUpload(c: ShellCommand): boolean {
  const aws = awsServiceOp(c)
  if (aws?.service !== 's3' || !['sync', 'cp', 'mv'].includes(aws.op)) return false
  if (aws.op !== 'sync' && !aws.rest.includes('--recursive')) return false
  const isSwitch = (w: string) => AWS_BOOL_FLAGS.has(w) || AWS_S3_SWITCHES.has(w)
  const places = aws.rest.filter((w, i) => !w.startsWith('--') && !(i > 0 && aws.rest[i - 1].startsWith('--') && !aws.rest[i - 1].includes('=') && !isSwitch(aws.rest[i - 1])))
  if (!/^s3:\/\//i.test(places[1] ?? '')) return false
  return OPEN_ACL_RE.test(flagValue(aws.rest, ['--acl']) ?? '') || aws.rest.some((w) => /\/groups\/global\/(?:AllUsers|AuthenticatedUsers)\b/i.test(w))
}

/** `helm uninstall|delete|del|un` (helm's own aliases). */
export function helmUninstall(c: ShellCommand): boolean {
  if (c.name !== 'helm') return false
  const w = positionals(c.argv, new Set(['-n', '--namespace', '--kube-context', '--kubeconfig']))
  return ['uninstall', 'delete', 'del', 'un'].includes(w[0])
}

/** `gh repo delete`, `glab repo delete`. */
export function hostedRepoDelete(c: ShellCommand): boolean {
  if (c.name !== 'gh' && c.name !== 'glab') return false
  const w = positionals(c.argv, new Set(['-R', '--repo']))
  return w[0] === 'repo' && w[1] === 'delete'
}

const KUBECTL_VALUED = new Set(['-n', '--namespace', '--context', '--cluster', '--user', '--kubeconfig', '-s', '--server', '--token', '--as', '-l', '--selector', '-f', '--filename', '-o', '--output', '--field-selector', '--grace-period', '--timeout', '-c', '--cascade', '-k', '--kustomize'])

/** A namespace with all that is in it; a volume, and the claim that keeps it: where the volume was made for the claim (the default), its data goes with it. */
const HOLDS_MORE_RE = /^(?:ns|namespaces?|projects?|pvc|persistentvolumeclaims?|pv|persistentvolumes?)(?:\.|$)/

/** `kubectl delete ns|namespace|pvc|pv …` (any cluster), `kubectl delete … --all` / `--all-namespaces`/`-A` with a resource type. */
export function kubectlDeleteBroad(c: ShellCommand): boolean {
  if (c.name !== 'kubectl' && c.name !== 'oc' && c.name !== 'k') return false
  const w = positionals(c.argv, KUBECTL_VALUED)
  if (w[0] !== 'delete') return false
  // `kubectl delete pod,pvc -l app=db`, `kubectl delete deploy/web pvc/data`
  const kinds = [...(w[1] ?? '').split(','), ...w.slice(2).filter((x) => x.includes('/'))].map((k) => k.split('/')[0].toLowerCase())
  if (kinds.some((k) => HOLDS_MORE_RE.test(k))) return true
  return c.argv.some((a) => a === '--all' || /^--all=(?:true|1)$/i.test(a))
}

// ── docker ──────────────────────────────────────────────────────────────────

const DOCKER_VALUED = new Set(['-H', '--host', '--context', '-c', '--connection', '--url', '--identity', '--root', '--runroot', '--storage-driver', '--storage-opt', '--config', '-l', '--log-level', '--filter', '-f', '--file', '-p', '--project-name', '--env-file', '--profile', '--project-directory', '--ansi', '--progress', '-t', '--timeout', '--rmi'])

/** docker / podman words; `docker-compose …` / `podman-compose …` are read as `compose …`. */
function dockerWords(c: ShellCommand): string[] | null {
  if (c.name === 'docker-compose' || c.name === 'podman-compose') return ['compose', ...positionals(c.argv, DOCKER_VALUED)]
  if (c.name !== 'docker' && c.name !== 'podman') return null
  return positionals(c.argv, DOCKER_VALUED)
}

/** `docker system prune --volumes`, `docker volume prune`, `docker volume rm|remove` (named volumes hold databases and caches). */
export function dockerVolumeDelete(c: ShellCommand): boolean {
  const w = dockerWords(c)
  if (!w) return false
  if (w[0] === 'volume' && ['prune', 'rm', 'remove'].includes(w[1])) return !isRehearsal(c)
  // `docker compose down -v` removes the project's named volumes (2026-12-20).
  if (w[0] === 'compose' && w[1] === 'down') return c.argv.some((a) => a === '--volumes' || /^--volumes=(?:true|1)$/i.test(a) || /^-[A-Za-z]*v[A-Za-z]*$/.test(a))
  return w[0] === 'system' && w[1] === 'prune' && c.argv.some((a) => a === '--volumes' || /^--volumes=(?:true|1)$/i.test(a))
}

/** `docker system prune` without --volumes (warn): stopped containers, unused networks and images, build cache. */
export function dockerSystemPrune(c: ShellCommand): boolean {
  const w = dockerWords(c)
  return !!w && w[0] === 'system' && w[1] === 'prune'
}
