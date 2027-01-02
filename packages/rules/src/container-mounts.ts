import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { HOME_FOLDER_RE } from './listing'
import { analyzeShellCommandWith, dirOfWord, type FileWrite, type ShellCommand } from './shell-analysis'

/**
 * Commands a container runs on folders of this machine (2026-12-25).
 *
 * `docker run -v /:/h alpine rm -rf /h` deletes this machine's files, not
 * the container's. The inner command is rewritten with the paths it has out
 * here (`/h` → `/`) and handed to the same rules as any other command. A
 * path that is only inside the container is moved under CONTAINER_ONLY, and a
 * command that touches nothing else is dropped.
 */

const CONTAINER_ONLY = '/tmp/__velar_container__'
const TOOLS = new Set(['docker', 'podman', 'nerdctl', 'docker-compose', 'podman-compose'])
/** Options of `run` / `create` without a value. Every other one takes the next word. */
export const BOOLEAN_LONG = new Set(['--rm', '--detach', '--init', '--interactive', '--tty', '--privileged', '--read-only', '--no-healthcheck', '--publish-all', '--sig-proxy', '--oom-kill-disable', '--quiet', '--disable-content-trust', '--no-deps', '--service-ports', '--use-aliases', '--build', '--remove-orphans', '--no-TTY', '--replace', '--no-hosts', '--no-hostname', '--help', '--quiet-pull', '--quiet-build', '--rmi', '--rootfs', '--env-host', '--http-proxy', '--passwd', '--read-only-tmpfs', '--tls-verify', '--unsetenv-all'])
export const BOOLEAN_SHORT = /[diqtPT]/

interface Mount {
  source: string
  target: string
  readOnly: boolean
}

interface Run {
  mounts: Mount[]
  workdir?: string
  words: string[]
}

function readVolume(v: string): Mount | null {
  // `$env:USERPROFILE:/h` has one colon more.
  const m = /^([A-Za-z]:[\\/][^:]*|\$\{?env:[^:]+|[^:]+):([^:]+)(?::(.*))?$/i.exec(v)
  // A name without a slash is a volume that docker keeps, not a folder of this machine.
  if (!m || !/^(?:[\\/~.$%]|[A-Za-z]:|__VELAR_SUBST)/.test(m[1])) return null
  return { source: m[1], target: m[2], readOnly: /(?:^|,)(?:ro|readonly)(?:,|$)/.test(m[3] ?? '') }
}

function readMount(v: string): Mount | null {
  const parts = new Map(v.split(',').map((p): [string, string] => [p.split('=')[0].trim().toLowerCase(), p.split('=').slice(1).join('=')]))
  const source = parts.get('source') ?? parts.get('src')
  const target = parts.get('target') ?? parts.get('destination') ?? parts.get('dst')
  if (!source || !target || (parts.get('type') ?? 'volume') !== 'bind') return null
  return { source, target, readOnly: (parts.has('readonly') && parts.get('readonly') !== 'false') || (parts.has('ro') && parts.get('ro') !== 'false') }
}

function readRun(c: ShellCommand): Run | null {
  if (!TOOLS.has(c.name)) return null
  const a = c.argv
  let k = a.findIndex((w, n) => n > 0 && (w === 'run' || w === 'create'))
  if (k < 0) return null
  const out: Run = { mounts: [], words: [] }
  let entrypoint: string | undefined
  const take = (flag: string, value: string | undefined) => {
    if (value === undefined) return
    const mount = flag === 'v' || flag === '--volume' ? readVolume(value) : flag === '--mount' ? readMount(value) : null
    if (mount) out.mounts.push(mount)
    if (flag === 'w' || flag === '--workdir') out.workdir = value
    if (flag === '--entrypoint') entrypoint = value
  }
  for (k++; k < a.length; k++) {
    const w = a[k]
    if (!w.startsWith('-') || w === '-') break
    if (w === '--') {
      k++
      break
    }
    if (w.startsWith('--')) {
      const eq = w.indexOf('=')
      if (eq > 0) take(w.slice(0, eq), w.slice(eq + 1))
      // `--new-option -v /:/h`: an option is not the value of an option (`--memory-swap -1` is).
      else if (!BOOLEAN_LONG.has(w) && !/^-[^\d]/.test(a[k + 1] ?? '')) take(w, a[++k])
      continue
    }
    for (let j = 1; j < w.length; j++) {
      if (BOOLEAN_SHORT.test(w[j])) continue
      take(w[j], w.slice(j + 1).replace(/^=/, '') || a[++k])
      break
    }
  }
  const rest = a.slice(k + 1) // a[k] is the image (or the compose service)
  out.words = entrypoint === undefined ? rest : [entrypoint, ...rest]
  return out
}

const quote = (w: string) => `'${w.replace(/'/g, `'\\''`)}'`

/** Rewrites every absolute path in a word (or in a script passed as one word) to the path it has on this machine. */
function toHost(word: string, mounts: Mount[]): string {
  return word.replace(/(^|[\s"'=:(,;|&<>])(\/(?!\/)[^\s"';|&<>()]*)/g, (_all, before: string, p: string) => {
    const mount = mounts.find((m) => p === m.target || p.startsWith(m.target === '/' ? '/' : m.target + '/'))
    if (!mount) return before + (/^\/\*?$/.test(p) ? p : CONTAINER_ONLY + p)
    const rest = p.slice(mount.target.length).replace(/^\/+/, '')
    return before + mount.source.replace(/(.)[\\/]+$/, '$1') + (rest ? (/[\\/]$/.test(mount.source) ? '' : '/') + rest : '')
  })
}

interface OnHost {
  writes: ShellCommand[]
  reads: ShellCommand[]
  /** Files that `>` in there writes on this machine. */
  files: FileWrite[]
}
/** `docker`, `podman` …: only these need a second look. */
export const startsContainer = (c: ShellCommand): boolean => TOOLS.has(c.name)
const NOTHING: OnHost = { writes: [], reads: [], files: [] }
const CACHE = new WeakMap<ShellCommand, Map<string, OnHost>>()

/** `$PWD`, `.` and `./x` as the folder they are out here. */
function fromHere(source: string, dir: string | null | undefined, cwd: string | undefined): string {
  const relative = /^(?:\$PWD(?=[\\/]|$)|\.(?=[\\/]|$))(.*)$/.exec(source)
  if (!relative && !source.startsWith('..')) return source
  const base = dir === undefined ? cwd ?? '$PWD' : dir === null ? '$UNKNOWN' : /^(?:[\\/~$]|[A-Za-z]:)/.test(dir) ? dir : (cwd ?? '$PWD') + '/' + dir
  return base + (relative ? relative[1] : '/' + source)
}

/**
 * The commands that `docker run` starts on mounted folders, with the paths
 * of this machine. `writes` leaves out read-only mounts.
 */
export function commandsOnHost(c: ShellCommand, cwd: string | undefined): OnHost {
  if (!startsContainer(c)) return NOTHING
  const hits = CACHE.get(c) ?? new Map<string, OnHost>()
  const hit = hits.get(cwd ?? '')
  if (hit) return hit
  const run = readRun(c)
  const judge = (mounts: Mount[]): { commands: ShellCommand[]; files: FileWrite[] } => {
    if (!run || run.words.length === 0 || mounts.length === 0) return { commands: [], files: [] }
    // The longest target first: `-v /:/h -v ./x:/h/x`.
    const sorted = mounts.map((m) => ({ ...m, target: m.target.replace(/(.)\/+$/, '$1') })).sort((x, y) => y.target.length - x.target.length)
    const dir = toHost(run.workdir ?? '/__workdir__', sorted)
    const text = `cd ${quote(dir)} && ${run.words.map((w) => quote(toHost(w, sorted))).join(' ')}`
    const inside = analyzeShellCommandWith(text, {})
    const onHost = (path: string, d: string | null | undefined) => (/^(?:[\\/~$]|[A-Za-z]:)/.test(path) ? !path.startsWith(CONTAINER_ONLY) : typeof d === 'string' && !d.startsWith(CONTAINER_ONLY))
    return {
      commands: inside.commands.filter((ic) => ic.name !== 'cd' && ic.argv.some((w, k) => k > 0 && !w.startsWith('-') && onHost(w, ic.dir))),
      files: (inside.fileWrites ?? []).filter((f) => onHost(f.path, f.dir)),
    }
  }
  const all = (run?.mounts ?? []).map((m) => ({ ...m, source: fromHere(m.source, dirOfWord(c, m.source), cwd) }))
  const writable = judge(all.filter((m) => !m.readOnly))
  const result = { writes: writable.commands, reads: judge(all).commands, files: writable.files }
  hits.set(cwd ?? '', result)
  CACHE.set(c, hits)
  return result
}

/** Stands for the home folder while a path is put in order. */
const SOMEONES_HOME = '/home/__velar__'
const HOME_WORD_RE = /^(?:~[\w.-]*|\$HOME\b|\$\{HOME\}|\$\{?env:(?:USERPROFILE|HOME)\}?|%USERPROFILE%)(?=\/|$)/i
/** `/`, a drive, or the folder that all home folders lie in. */
const ABOVE_HOME_RE = /^(?:\/|\/(?:home|Users)|[A-Za-z]:(?:\/(?:Users)?)?)$/i

/** `H=$HOME; docker run -v $H:/h alpine`: `$H` is the home folder, or `/`, where a container is started. */
function isSetToHome(name: string, line: string): boolean {
  const set = [...line.matchAll(/(?:^|[\s;&|(])([A-Za-z_]\w*)=([^\s;&|)]*)/g)].filter((m) => m[1] === name)
  return set.some((m, k) => /^["']?(?:~|\$HOME|\$\{HOME\}|\/)\/?["']?$/.test(m[2]) && /\b(?:docker|podman|nerdctl)/.test(line.slice(m.index, set[k + 1]?.index)))
}
/** `/c/Users/me` (Git Bash) and `/mnt/c/Users/me` (WSL) are `C:/Users/me`. */
const withDrive = (p: string) => p.replace(/^\/{1,2}(?:mnt\/([A-Za-z])(?=\/|$)|([A-Za-z])(?=\/))/, (_m, wsl?: string, bash?: string) => `${wsl ?? bash}:`)
/**
 * Is `/c` a whole drive? In Git Bash on Windows, and any folder elsewhere. Git
 * Bash reads `/a` as `A:\` also on a computer that has no such drive (cygpath,
 * 2027-01-01), and then there is nothing in it. Only "not there" counts as that:
 * a drive that gives another error is one, and so is one that the line makes
 * (`subst a: C:\Users && docker run -v /a:/h alpine`).
 */
function isDrive(letter: string, cwd: string | undefined, line: string): boolean {
  if (process.platform !== 'win32') return /^(?:[A-Za-z]:|\/[A-Za-z]\/)/.test(cwd ?? '')
  try {
    fs.statSync(letter + ':/')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return new RegExp(`(?:^|[^\\w/\\\\])${letter}:|(?:^|[\\s;&|(])mount\\s|-PSDrive\\b`, 'i').test(line)
  }
  return true
}

/**
 * `docker run -v ~:/h alpine`, `docker run -v /:/host alpine` (2026-12-26):
 * the whole home folder, or everything, is given to a container. Whatever
 * runs in it can then read every login file, also when the line names no
 * command and when the mount is read-only. A folder under the home folder
 * (`~/.aws`, `~/projects/app`) is not this.
 */
export function mountsWholeHome(c: ShellCommand, cwd: string | undefined, line: string): boolean {
  // Each letter once: a line can name the same one thousands of times.
  const drives = new Map<string, boolean>()
  const wholeDrive = (folder: string) => {
    const letter = /^\/{1,2}([A-Za-z])$/.exec(folder)?.[1].toLowerCase()
    if (letter === undefined) return false
    if (!drives.has(letter)) drives.set(letter, isDrive(letter, cwd, line))
    return drives.get(letter)!
  }
  return (readRun(c)?.mounts ?? []).some(({ source }) => {
    let p = fromHere(source, dirOfWord(c, source), cwd).replace(/\\/g, '/')
    const variable = /^\$\{?([A-Za-z_]\w*)\}?(?=\/|$)/.exec(p)
    if (variable && variable[1] !== 'HOME' && isSetToHome(variable[1], line)) p = '~' + p.slice(variable[0].length)
    const folder = path.posix.normalize(p.replace(HOME_WORD_RE, SOMEONES_HOME)).replace(/^\/\/+/, '/').replace(/(.)\/+$/, '$1')
    return [folder, withDrive(folder)].some((f) => ABOVE_HOME_RE.test(f) || HOME_FOLDER_RE.test(f)) || wholeDrive(folder) || folder === path.posix.normalize(os.homedir().replace(/\\/g, '/'))
  })
}
