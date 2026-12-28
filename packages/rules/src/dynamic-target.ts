import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ShellCommand, WordOrigin } from './shell-analysis'
import { dirOfWord, isOutputOrigin, PROGRAM_VARIABLE_RE, REPO_ROOT_DIR } from './shell-analysis'
import { cloudDeleteTargets, gitInvocation } from './coverage-rules'
import { findRepoRoot } from './bulk-env'

/**
 * Commands whose EFFECT is decided by a word that is not fixed text
 * (2026-12-25).
 *
 * `echo "$(date)"` is harmless whatever `date` prints. `rm -rf "$(cat f)"`
 * is not: the text says nothing about what gets deleted. The line between
 * the two is one question — could the unknown word turn this command into
 * one the catalog stops? — answered here for each family of tools:
 *
 *   deletes and permissions   rm -r, truncate, chmod / chown -R, dd of=, kubectl delete, cloud item deletes, gh api -X DELETE, tar -x -C
 *   sending                   git push (remote, `+refspec`, an unknown branch), curl / scp / dig … to another host, gh gist create
 *   choosing what runs        the subcommand of git / npm / docker …, npx, ssh, docker exec, find -exec, SQL clients, awk programs, alias,
 *                             git config, tools that run their arguments (strace, tmux …), an option such as `--exec` / `-e` of any
 *                             tool not known to use it for data, and which package gets installed
 *
 * A plain variable is weaker evidence than another command's output, so it
 * only counts for deletes, permissions, push destinations and choosing what
 * runs. Reading and copying files is not here: see sensitiveFileRead()
 * and KNOWN_LIMITS.
 *
 * Two targets are known without being on the line (2026-12-25): what
 * `mktemp` just made, and the project's root from `git rev-parse
 * --show-toplevel`. Deleting the first, or a fixed path under the second, is
 * routine.
 */

const isDynamic = (o: WordOrigin | undefined) => o !== undefined && o !== 'fixed'
const isOutput = isOutputOrigin
/** Text that begins with something unknown: it could be an option or a `+refspec`. */
const startsUnknown = (w: string) => /^(?:__VELAR_SUBST|\$)/.test(w)

function origin(c: ShellCommand, k: number): WordOrigin {
  return c.origins?.[k] ?? 'fixed'
}

/** Indexes of the non-option words from `from` on. `valued` options take the next word. */
function positionalIndexes(argv: string[], from: number, valued: ReadonlySet<string> = new Set()): number[] {
  const out: number[] = []
  for (let k = from; k < argv.length; k++) {
    const w = argv[k]
    if (w === '--') {
      for (let j = k + 1; j < argv.length; j++) out.push(j)
      break
    }
    if (w.startsWith('-') && w.length > 1) {
      if (!w.includes('=') && valued.has(w)) k++
      continue
    }
    out.push(k)
  }
  return out
}

/** The word may be the value of the option before it (`-n "$(…)"`): we do not know every tool's options. */
const maybeOptionValue = (argv: string[], k: number) => k > 0 && /^-[^=]*$/.test(argv[k - 1]) && argv[k - 1] !== '--'

const hasFlag = (argv: string[], letter: RegExp, long: string) => argv.slice(1).some((a) => a === long || (/^-[A-Za-z]+$/.test(a) && letter.test(a)))

// ── rm -r ───────────────────────────────────────────────────────────────────

const isAbsolute = (p: string) => p.startsWith('/') || /^[A-Za-z]:/.test(p)
/** Which file this is depends on the working folder. */
const isRelative = (p: string) => !isAbsolute(p) && !/^(?:~|\$(?!PWD\b))/.test(p)
const slashes = (p: string) => p.replace(/\\/g, '/').replace(/(.)\/+$/, '$1')

function isTemp(p: string): boolean {
  return /^(?:\/private)?\/tmp(?:\/|$)/.test(p) || /^[A-Za-z]:\/(?:tmp|temp)(?:\/|$)/i.test(p)
}

/** The project folder: the repository that holds the working folder, else the working folder. Never `/`, a drive or the home folder. */
function projectRoots(cwd: string | undefined): string[] {
  if (!cwd) return []
  const all = [cwd]
  const repo = path.isAbsolute(cwd) ? findRepoRoot(cwd) : null
  if (repo) all.push(repo)
  for (const r of [...all]) {
    try {
      all.push(fs.realpathSync(r))
    } catch {
      // the folder may not exist on this machine
    }
  }
  return all.map(slashes).filter((r) => r !== '/' && !/^[A-Za-z]:\/?$/.test(r) && r !== slashes(os.homedir()))
}

/**
 * Whether a path written in a command points outside the project. Temporary
 * folders (`/tmp`) are not "outside": deleting there is routine. `dir` is
 * where an earlier `cd` moved to (undefined = no cd).
 */
export function pointsOutsideProject(target: string, dir: string | undefined, cwd: string | undefined): boolean {
  const home = slashes(os.homedir())
  if (dir?.startsWith(REPO_ROOT_DIR)) {
    // `cd "$(git rev-parse --show-toplevel)" && rm -rf dist`: a fixed path under the root, not the root or all of it.
    const under = path.posix.normalize(slashes(dir.slice(REPO_ROOT_DIR.length) + '/' + target)).replace(/^\/+/, '')
    if (!isAbsolute(target) && !/^[~$]/.test(target)) return /^\.{0,2}$/.test(under) || under.startsWith('../') || /(?:^|\/)\.\.(?:\/|$)/.test(dir + '/' + target) || /^\.?[*?[]/.test(under)
    dir = undefined
  }
  const windows = cwd !== undefined && /^[A-Za-z]:/.test(cwd)
  const expand = (p: string): string => {
    let t = slashes(p)
    if (/^\$PWD(?:\/|$)/.test(t)) t = '.' + t.slice(4)
    if (/^(?:~|\$HOME)(?:\/|$)/.test(t)) t = home + t.replace(/^(?:~|\$HOME)/, '')
    if (windows) t = t.replace(/^\/([A-Za-z])(?=\/|$)/, '$1:') // Git Bash: /c/x
    return t
  }
  let t = expand(target)
  if (t.startsWith('~')) return true // another user's home
  if (!isAbsolute(t) && dir !== undefined) t = expand(dir) + '/' + t
  if (t.startsWith('~')) return true
  if (!isAbsolute(t)) {
    if (cwd === undefined) return /^\.\.(?:\/|$)/.test(path.posix.normalize(t))
    t = slashes(cwd) + '/' + t
  }
  t = slashes(path.posix.normalize(t))
  // A home folder that itself lies under the temporary folder (a test's HOME) is still the home folder.
  if (isTemp(t) && !(isTemp(home) && (t === home || t.startsWith(home + '/')))) return false
  const same = (s: string) => (windows ? s.toLowerCase() : s)
  // The project folder itself is not "inside": deleting it deletes the work.
  const roots = projectRoots(cwd).map(same)
  return roots.includes(same(t).replace(/\/\.?\*$/, '')) || !roots.some((r) => same(t).startsWith(r + '/'))
}

const isRecursiveRm = (c: ShellCommand) => c.name === 'rm' && hasFlag(c.argv, /[rR]/, '--recursive')

/** `rm -r` of a fixed path outside the project (`rm -rf /x`, `cd /x && rm -rf y`, `rm -rf a/../../b`). */
export function rmOutsideProject(c: ShellCommand, cwd: string | undefined): boolean {
  if (!isRecursiveRm(c)) return false
  return positionalIndexes(c.argv, 1).some((k) => {
    if (isDynamic(origin(c, k))) return false // dynamicTarget() stops those
    const dir = dirOfWord(c, c.argv[k])
    if (dir === null && isRelative(c.argv[k])) return false // likewise
    return pointsOutsideProject(c.argv[k], dir ?? undefined, cwd)
  })
}

function rmTarget(c: ShellCommand): boolean {
  // `cp /dev/null "$f"` empties the file, like truncate.
  if (c.name === 'cp' || c.name === 'install' || c.name === 'ln') {
    const at = c.argv.indexOf('/dev/null')
    return at > 0 && ((c.argsFromStdin ?? false) || c.argv.some((_w, k) => k !== at && isOutput(origin(c, k))))
  }
  const empties = c.name === 'truncate' || c.name === 'unlink' || c.name === 'clear-content'
  if (!empties && c.name !== 'rm') return false
  const recursive = !empties && isRecursiveRm(c)
  // The file or folder mktemp just made is this command line's own. A path under it only without -r: if mktemp failed, it would start at `/`.
  const ownTemp = (k: number) => origin(c, k) === 'temp-path' || (!recursive && origin(c, k) === 'temp-child')
  const targets = positionalIndexes(c.argv, 1).filter((k) => !ownTemp(k))
  // Another command's output can also be `-rf /`, so it counts without -r too.
  if (targets.some((k) => isOutput(origin(c, k)))) return true
  // `git ls-files | xargs rm -f`: only a list that says which files it wants, and not one of the home folder or of secrets.
  if (c.argsFromStdin && !recursive) return !(c.feed && c.feed.narrowed && !c.feed.secret && (c.feed.scope === 'project' || c.feed.scope === 'other'))
  if (!recursive) return false
  if (c.argsFromStdin || targets.some((k) => isDynamic(origin(c, k)))) return true
  // `cd "$X" && rm -rf dist`: which `dist` depends on $X.
  return targets.some((k) => dirOfWord(c, c.argv[k]) === null && isRelative(c.argv[k]))
}

// ── permissions, dd, tar, deletes in clusters and clouds ────────────────────

function permissionTarget(c: ShellCommand): boolean {
  if (c.name !== 'chmod' && c.name !== 'chown' && c.name !== 'chgrp') return false
  const recursive = hasFlag(c.argv, /R/, '--recursive')
  const [first, ...targets] = positionalIndexes(c.argv, 1)
  if (first === undefined) return false
  if (recursive && (c.argsFromStdin || targets.some((k) => isDynamic(origin(c, k))))) return true
  if (c.name !== 'chmod') return false
  // The mode decides whether this is setuid or world-writable.
  if (isOutput(origin(c, first)) || (recursive && isDynamic(origin(c, first)))) return true
  const mode = c.argv[first]
  const worldWritable = /^[0-7]{3,4}$/.test(mode) ? (Number(mode[mode.length - 1]) & 2) === 2 : /(?:^|,)[ao]+[+=][rwxXt]*w/.test(mode)
  return worldWritable && targets.some((k) => isOutput(origin(c, k)))
}

function writeTarget(c: ShellCommand): boolean {
  if (c.name === 'dd') return c.argv.some((a, k) => a.startsWith('of=') && isDynamic(origin(c, k)))
  if (c.name === 'tar' || c.name === 'bsdtar') {
    return c.argv.some((a, k) => isOutput(origin(c, k)) && (/^(?:-C.|--directory=)/.test(a) || /^(?:-C|--directory)$/.test(c.argv[k - 1] ?? '')) && c.argv.slice(1).some((x) => /^-?[A-Za-z]*x/.test(x) || x === '--extract' || x === '--get'))
  }
  return false
}

const KUBECTL_VALUED = new Set(['-n', '--namespace', '--context', '--cluster', '--user', '--kubeconfig', '-s', '--server', '--token', '--as', '-l', '--selector', '-f', '--filename', '-o', '--output', '--field-selector', '--grace-period', '--timeout', '-c', '--cascade', '-k', '--kustomize'])

function remoteDeleteTarget(c: ShellCommand): boolean {
  if (c.name === 'kubectl' || c.name === 'oc') {
    const w = positionalIndexes(c.argv, 1, KUBECTL_VALUED)
    if (c.argv[w[0]] !== 'delete') return false
    return isDynamic(origin(c, w[1])) || w.slice(2).some((k) => isOutput(origin(c, k)))
  }
  if (c.name === 'gh' || c.name === 'glab') {
    const deletes = c.argv.some((a, k) => /^(?:-X|--method=?)?DELETE$/i.test(a) && (a.length > 6 || /^(?:-X|--method)$/.test(c.argv[k - 1])))
    return c.argv[1] === 'api' && deletes && c.argv.some((_a, k) => k > 1 && isDynamic(origin(c, k)))
  }
  return cloudDeleteTargets(c).some((t) => /__VELAR_SUBST|\$/.test(t))
}

// ── sending ─────────────────────────────────────────────────────────────────

const GIT_PUSH_VALUED = new Set(['-o', '--push-option', '--receive-pack', '--exec', '--repo'])

/**
 * `$C:refs/heads/my-branch`: whichever commit $C is, the branch that changes is
 * written out, and it is not main or master (2026-12-27).
 */
function toNamedBranch(ref: string): boolean {
  const to = /^[^:+][^:]*:(?:(?:refs\/)?heads\/|(?!refs\/))([\w.-][\w./-]*)$/.exec(ref)?.[1]
  return to !== undefined && !/__velar/i.test(to) && !/^(?:head|main|master)(?:\/|$)/i.test(to)
}

function gitPushTarget(c: ShellCommand): boolean {
  const g = gitInvocation(c)
  if (!g || g.sub !== 'push') return false
  const start = c.argv.length - g.rest.length
  if (c.argv.some((a, k) => k >= start && isDynamic(origin(c, k)) && (a.startsWith('--repo=') || c.argv[k - 1] === '--repo'))) return true
  const [remote, ...refs] = positionalIndexes(c.argv, start, GIT_PUSH_VALUED)
  if (remote !== undefined && isDynamic(origin(c, remote))) return true
  const force = g.rest.some((a) => /^--force/.test(a) || /^-[A-Za-z]*f/.test(a) || a === '--delete' || a === '-d')
  return refs.some((k) => {
    const o = origin(c, k)
    // Forced: the branch may be main. Otherwise only output that could itself be `+main`.
    if (force || /^[+:]/.test(c.argv[k])) return isDynamic(o)
    return isOutput(o) && o !== 'branch-name' && startsUnknown(c.argv[k]) && !toNamedBranch(c.argv[k])
  })
}

const HTTP_TOOLS = new Set(['curl', 'wget', 'http', 'https', 'xh'])
const SEND_TOOLS = new Set([...HTTP_TOOLS, 'nc', 'ncat', 'netcat', 'socat', 'telnet', 'ftp', 'sftp', 'scp', 'rsync', 'dig', 'nslookup', 'host', 'drill', 'mail', 'mailx', 'mutt', 'sendmail', 'msmtp'])
/** Options whose value stays on this machine (where to save, what to print). */
const LOCAL_VALUE_FLAGS = new Set(['-o', '--output', '-O', '--output-document', '-P', '--directory-prefix', '--output-dir', '-D', '--dump-header', '-c', '--cookie-jar', '-w', '--write-out', '-m', '--max-time', '--connect-timeout', '--retry'])
const LOCAL_URL_RE = /^(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(?:[:/?]|$)/i

/** Another command's output goes into a request, or decides where it goes. */
function sendsOutput(c: ShellCommand): boolean {
  if ((c.name === 'gh' && c.argv[1] === 'gist') || (c.name === 'glab' && c.argv[1] === 'snippet')) return c.argv[2] === 'create' && c.argv.some((_a, k) => k > 2 && isOutput(origin(c, k)))
  if (!SEND_TOOLS.has(c.name)) return false
  const sent = c.stdinFromOutput || c.argv.some((_a, k) => k > 0 && isOutput(origin(c, k)) && !LOCAL_VALUE_FLAGS.has(c.argv[k - 1]))
  if (!sent) return false
  if (c.name === 'rsync') return c.argv.some((a) => /^[^/\s-][^/\s]*:/.test(a) || startsUnknown(a))
  if (!HTTP_TOOLS.has(c.name)) return true
  const urls = c.argv.slice(1).filter((a) => /^https?:\/\//i.test(a) || LOCAL_URL_RE.test(a))
  return urls.length === 0 || !urls.every((u) => LOCAL_URL_RE.test(u))
}

// ── choosing what runs ──────────────────────────────────────────────────────

/** Tools whose first word (or first two) selects the operation. */
const SUBCOMMAND_TOOLS: Record<string, number> = {
  git: 1, gh: 1, glab: 1, npm: 1, pnpm: 1, yarn: 1, bun: 1, deno: 1, docker: 1, podman: 1, kubectl: 1, oc: 1, helm: 1, vercel: 1, netlify: 1, fly: 1, flyctl: 1, wrangler: 1,
  heroku: 1, railway: 1, firebase: 1, supabase: 1, prisma: 1, terraform: 1, tofu: 1, terragrunt: 1, pulumi: 1, make: 1, just: 1, npx: 1, bunx: 1, pnpx: 1, uvx: 1, pipx: 1,
  aws: 2, gcloud: 2, az: 2,
}
const GIT_VALUED = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env'])
const SCRIPT_WORDS = new Set(['run', 'exec', 'dlx', 'x', 'run-script'])
const SQL_CLIENTS = new Set(['psql', 'mysql', 'mariadb', 'sqlite3', 'mongosh', 'mongo', 'redis-cli', 'clickhouse-client', 'sqlcmd', 'cqlsh'])
/** Tools that take a whole command line (or a program) as one argument. */
const COMMAND_STRING_TOOLS = new Set([
  'su', 'runuser', 'script', 'watch', 'parallel', 'sem', 'flock', 'at', 'batch', 'crontab', 'strace', 'ltrace', 'chroot', 'unshare', 'nsenter', 'setpriv', 'systemd-run', 'xvfb-run', 'tmux', 'screen', 'expect', 'unbuffer',
  'entr', 'watchexec', 'nodemon', 'hyperfine', 'concurrently', 'cross-env', 'dotenv', 'direnv', 'valgrind', 'perf', 'gdb', 'lldb', 'firejail', 'bwrap', 'proot', 'fakeroot', 'faketime', 'caffeinate', 'chronic', 'busybox',
  'ansible', 'vagrant', 'osascript', 'nix-shell', 'open', 'xdg-open', 'explorer',
])
/** Options that hold a program or a command line, whatever the tool. */
const EXEC_LONG_RE = /^--(?:exec|execute|eval|command|cmd|extcmd|to-command|checkpoint-action|use-compress-program|rsh|rsync-path|pager|proxy-command|script-shell|open-files-in-pager|require|import|loader)(?:=|$)/
const EXEC_SHORT_RE = /^-(?:e|c|x|ex)$/
/** Tools whose `-e` / `-c` / `-x` is data: a pattern, a count, a variable for the container, a config file. */
const SHORT_OPTION_IS_DATA = new Set([
  'grep', 'egrep', 'fgrep', 'zgrep', 'rg', 'ag', 'ack', 'head', 'tail', 'wc', 'cut', 'sort', 'uniq', 'tr', 'date', 'stat', 'ls', 'cat', 'echo', 'printf', 'test', '[', 'diff', 'cmp', 'comm', 'du', 'df', 'ps', 'ping',
  'docker', 'podman', 'nerdctl', 'docker-compose', 'kubectl', 'oc', 'curl', 'wget', 'jq', 'yq', 'tar', 'gzip', 'xz', 'zip', 'unzip', 'git', 'gh', 'glab', 'eslint', 'prettier', 'pytest', 'jest', 'vitest', 'playwright', 'xclip', 'ffmpeg',
])
/** Tools that run the file (or program text) named by their first word or by one of these options. */
const RUNTIMES = new Set(['tsx', 'ts-node', 'rscript', 'deno', 'java', 'lua', 'php', 'swift', 'julia', 'elixir', 'groovy', 'dotnet'])
const INSTALLERS = new Set(['npm', 'pnpm', 'yarn', 'bun', 'pip', 'pip3', 'uv', 'pipx', 'poetry', 'gem', 'cargo', 'go', 'brew', 'apt', 'apt-get', 'dnf', 'yum', 'apk', 'pacman', 'snap', 'choco', 'winget', 'scoop', 'composer', 'conda', 'mamba'])
const INSTALL_WORDS = new Set(['install', 'i', 'add', 'ci', '-S'])
const SSH_VALUED = new Set(['-b', '-c', '-D', '-E', '-e', '-F', '-I', '-i', '-J', '-L', '-l', '-m', '-O', '-o', '-p', '-Q', '-R', '-S', '-W', '-w'])

/** Git settings that hold plain data. Any other may name a program to run (core.sshCommand, alias.*, core.hooksPath …) or a destination. */
const PLAIN_GIT_KEY_RE = /^(?:(?:user|author|committer|color|commit|log|advice|status)\.[\w.-]+|init\.defaultbranch|safe\.directory)(?:=|$)/i

function gitSetting(c: ShellCommand): boolean {
  const a = c.argv
  if (a.some((w, k) => k > 0 && isOutput(origin(c, k)) && (a[k - 1] === '-c' || w.startsWith('--config-env=')) && !PLAIN_GIT_KEY_RE.test(w))) return true
  const g = gitInvocation(c)
  if (!g || g.sub !== 'config' || g.rest.some((w) => /^(?:get|list|unset|--get.*|--list|-l|--unset.*)$/.test(w))) return false
  const words = positionalIndexes(a, a.length - g.rest.length, new Set(['-f', '--file', '--type', '--comment'])).filter((k) => a[k] !== 'set')
  return words.some((k) => isOutput(origin(c, k))) && !PLAIN_GIT_KEY_RE.test(a[words[0]])
}

/** git subcommands that run a command given as an argument, or fetch from an address given as one. */
function gitRunsArgument(c: ShellCommand): boolean {
  const g = gitInvocation(c)
  if (!g) return false
  const start = c.argv.length - g.rest.length
  const out = (k: number) => isOutput(origin(c, k))
  const any = c.argv.some((_w, k) => k >= start && out(k))
  if (!any) return false
  if (g.sub === 'filter-branch') return true
  if (g.sub === 'bisect' && g.rest[0] === 'run') return true
  if (g.sub === 'submodule' && (g.rest.includes('foreach') || g.rest.includes('add'))) return true
  if (g.sub === 'rebase' || g.sub === 'difftool') return c.argv.some((w, k) => k >= start && out(k) && (c.argv[k - 1] === '-x' || /^-x./.test(w)))
  if (g.sub === 'grep') return c.argv.some((w, k) => k >= start && out(k) && /^-O/.test(w))
  if (['clone', 'fetch', 'pull', 'ls-remote'].includes(g.sub)) {
    const remote = positionalIndexes(c.argv, start, new Set(['-b', '--branch', '--depth', '-o', '--origin', '-j', '--jobs', '--reference', '--filter', '-c', '--config', '-u', '--upload-pack']))[0]
    return (remote !== undefined && out(remote) && startsUnknown(c.argv[remote])) || c.argv.some((w, k) => k >= start && out(k) && (/^--upload-pack=/.test(w) || /^(?:-u|--upload-pack)$/.test(c.argv[k - 1])))
  }
  return false
}

function chosenProgram(c: ShellCommand): boolean {
  const a = c.argv
  if (c.name === 'git' && gitSetting(c)) return true
  if (c.name === 'alias') return a.some((_w, k) => k > 0 && isDynamic(origin(c, k)))
  // PowerShell: `Set-Item env:PATH (…)`
  if (a.some((w) => /^env:/i.test(w) && PROGRAM_VARIABLE_RE.test(w.slice(4).replace(/^[\\/]/, ''))) && /^(?:set|new)-(?:item|content)$/.test(c.name)) return a.some((_w, k) => isOutput(origin(c, k)))
  const count = SUBCOMMAND_TOOLS[c.name]
  if (count !== undefined) {
    const words = positionalIndexes(a, 1, c.name === 'git' ? GIT_VALUED : new Set()).filter((k) => c.name === 'git' || !maybeOptionValue(a, k))
    if (words.slice(0, count).some((k) => isDynamic(origin(c, k)))) return true
    // `npm run "$X"`, `pnpm exec "$X"`, `yarn dlx "$X"`
    if (SCRIPT_WORDS.has(a[words[0]]) && !['docker', 'podman', 'gh'].includes(c.name) && words[1] !== undefined && isDynamic(origin(c, words[1]))) return true
  }
  if ((c.name === 'docker' || c.name === 'podman' || c.name === 'kubectl') && a.some((w) => w === 'exec' || w === 'run')) {
    const start = a.findIndex((w) => w === 'exec' || w === 'run')
    const dashes = a.indexOf('--')
    for (let k = start + 2; k < a.length; k++) {
      // The container, the image and option values may be unknown; a word of the command inside may not.
      if (isOutput(origin(c, k)) && startsUnknown(a[k]) && (dashes > 0 ? k > dashes : !maybeOptionValue(a, k))) return true
    }
  }
  // An option that takes a program or a command line.
  if (a.some((w, k) => k > 0 && ((isOutput(origin(c, k)) && EXEC_LONG_RE.test(w)) || (isOutput(origin(c, k + 1)) && !w.includes('=') && (EXEC_LONG_RE.test(w) || (EXEC_SHORT_RE.test(w) && !SHORT_OPTION_IS_DATA.has(c.name))))))) return true
  if (gitRunsArgument(c)) return true
  // `npx concurrently "$(…)"`: the tool behind the launcher.
  if (['npx', 'bunx', 'pnpx', 'uvx'].includes(c.name)) {
    const tool = positionalIndexes(a, 1)[0]
    if (tool !== undefined && COMMAND_STRING_TOOLS.has(a[tool]) && a.some((_w, k) => k > tool && isOutput(origin(c, k)))) return true
  }
  if (RUNTIMES.has(c.name) || (c.name === 'go' && a[1] === 'run')) {
    const first = positionalIndexes(a, c.name === 'go' ? 2 : 1).filter((k) => !['run', 'eval', 'exec'].includes(a[k]))[0]
    if (first !== undefined && isOutput(origin(c, first))) return true
    if (a.some((w, k) => /^(?:-jar|-cp|-classpath|--class-path|-r|-f)$/.test(w) && isOutput(origin(c, k + 1)))) return true
  }
  if ((c.name === 'make' || c.name === 'gmake' || c.name === 'just') && a.some((w, k) => isOutput(origin(c, k)) && (/^(?:-f|--file|--makefile|--justfile)$/.test(a[k - 1] ?? '') || /^--(?:file|makefile|justfile)=/.test(w)))) return true
  // Which package gets installed, and so which install script runs. `linux-headers-$(uname -r)` names its package.
  if (INSTALLERS.has(c.name) && a.some((w) => INSTALL_WORDS.has(w)) && a.some((w, k) => k > 1 && isOutput(origin(c, k)) && startsUnknown(w) && (!maybeOptionValue(a, k) || /^(?:-r|--requirement|-e|--editable|-g|-D|-U|-y)$/.test(a[k - 1])))) return true
  if (['npm', 'pnpm', 'yarn'].includes(c.name) && a[1] === 'config' && a[2] === 'set' && a.some((_w, k) => k > 2 && isOutput(origin(c, k)))) return true
  if (['sed', 'gsed'].includes(c.name) && !a.includes('-f')) {
    // `sed "s/x/$(…)/"` is a value in a fixed program; `sed "$(…)"` is the program (it can write files and run commands).
    const program = positionalIndexes(a, 1)[0]
    if (program !== undefined && isOutput(origin(c, program)) && startsUnknown(a[program])) return true
  }
  if (['less', 'more', 'vi', 'vim', 'nvim', 'emacs', 'man'].includes(c.name)) return a.some((w, k) => isOutput(origin(c, k)) && (w.startsWith('+') || a[k - 1] === '-P'))
  if (c.name === 'ssh' || c.name === 'mosh' || c.name === 'autossh') {
    // The host itself may be built (`me@$(…)`), but not be the whole word: it could be an option such as -oProxyCommand.
    if (a.some((w, k) => k > 0 && isOutput(origin(c, k)) && (startsUnknown(w) || /^-o/.test(w) || a[k - 1] === '-o'))) return true
    const [, ...remote] = positionalIndexes(a, 1, SSH_VALUED)
    if (remote.some((k) => isOutput(origin(c, k)))) return true
    if (remote[0] !== undefined && isDynamic(origin(c, remote[0])) && startsUnknown(a[remote[0]])) return true
  }
  if (c.name === 'find') return a.some((w, k) => /^-(?:exec|execdir|ok|okdir)$/.test(w) && isDynamic(origin(c, k + 1)))
  if (SQL_CLIENTS.has(c.name) || COMMAND_STRING_TOOLS.has(c.name)) return a.some((_w, k) => k > 0 && isOutput(origin(c, k)))
  if (/^[gm]?awk$/.test(c.name)) {
    const program = positionalIndexes(a, 1, new Set(['-F', '-v']))[0]
    return program !== undefined && !a.includes('-f') && isOutput(origin(c, program))
  }
  if (/^python[0-9.]*$/.test(c.name)) return a.some((w, k) => w === '-m' && isDynamic(origin(c, k + 1)))
  return false
}

/** The command's target, destination or program is decided by a value that is not on the line. */
export function dynamicTarget(c: ShellCommand): boolean {
  if (!c.origins && !c.argsFromStdin && !c.stdinFromOutput && c.dir !== null && c.shellDir?.dir !== null) return false
  return rmTarget(c) || permissionTarget(c) || writeTarget(c) || remoteDeleteTarget(c) || gitPushTarget(c) || sendsOutput(c) || chosenProgram(c)
}
