import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * Where Velar looks for the programs of this computer that it starts by name:
 * claude, codex, copilot, grok, cursor-agent, git, the browser (0.8.1).
 *
 * `npx` and the scripts of npm put `node_modules/.bin` of the working folder, and
 * of every folder above it, at the front of PATH. Up to 0.8.0 a project that held
 * a program named `claude` there had it started by `npx @usevelar/cli doctor`.
 * So these folders are left out of PATH, and so is everything that leads through
 * the project. A program found elsewhere that is a link into the project is not
 * taken either.
 *
 * What Velar cannot help: with a `node` in that folder, `npx` starts every
 * package with it, before one line of Velar runs.
 */
export interface SearchPlace {
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  /** The folder the command works in; the one of this process always counts too. */
  cwd?: string
}

/** What a shell takes when there is no PATH at all. */
const DEFAULT_PATH = '/usr/bin:/bin'

const real = (file: string): string => {
  try {
    return fs.realpathSync.native(file)
  } catch {
    return file
  }
}

/** Folders of PATH are looked at once: with those of Windows in it, all of them took 0.3 s in WSL (2027-01-01). */
const realFolders = new Map<string, string | null>()
/** null = not there, or it cannot be told. */
const realFolder = (dir: string): string | null => {
  let known = realFolders.get(dir)
  if (known === undefined) {
    try {
      known = fs.realpathSync.native(dir)
    } catch {
      known = null
    }
    realFolders.set(dir, known)
  }
  return known
}

const ownFolder = (): string[] => {
  try {
    return [process.cwd()]
  } catch {
    // It has been removed.
    return []
  }
}

const isPathKey = (key: string, platform: NodeJS.Platform) => (platform === 'win32' ? key.toUpperCase() === 'PATH' : key === 'PATH')

/** PATH as it was given; undefined when there is none. */
function pathOf(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | undefined {
  const key = Object.keys(env).find((k) => isPathKey(k, platform))
  return key === undefined ? undefined : env[key]
}

/** Tells what belongs to the project that the command works in. */
export function surroundings({ env = process.env, platform = process.platform, cwd }: SearchPlace) {
  const p = platform === 'win32' ? path.win32 : path.posix
  const plain = (file: string) => {
    const text = platform === 'win32' ? p.normalize(file).replace(/\\/g, '/').toLowerCase() : p.normalize(file)
    return text.length > 1 ? text.replace(/\/$/, '') : text
  }
  const holds = (folder: string, file: string) => {
    const [a, b] = [plain(folder), plain(file)]
    return a === b || b.startsWith(a.endsWith('/') ? a : `${a}/`)
  }
  /** The folder itself and all above it. */
  const upwards = (from: string): string[] => {
    const all = [from]
    for (let at = from; p.dirname(at) !== at; at = p.dirname(at)) all.push(p.dirname(at))
    return all
  }

  const home = real((platform === 'win32' ? env.USERPROFILE : env.HOME) || os.homedir())
  const here = [...new Set([...(cwd === undefined ? [] : [path.resolve(cwd)]), ...ownFolder()].map(real))]
  // The home folder, what holds it and the root of a disk are no project that somebody else made.
  const canBeProject = (d: string) => !holds(d, home) && p.dirname(d) !== d
  // The outermost repository: this one may be a submodule of it.
  const projects = here.filter(canBeProject).map((at) => upwards(at).filter((d) => canBeProject(d) && fs.existsSync(path.join(d, '.git'))).at(-1) ?? at)
  const inProject = (file: string) => projects.some((root) => holds(root, file))

  /** `node_modules/.bin` of a working folder or of one above it. */
  const isBinAbove = (d: string) => {
    const folder = p.dirname(d)
    return p.basename(d).toLowerCase() === '.bin' && p.basename(folder).toLowerCase() === 'node_modules' && here.some((at) => holds(realFolder(p.dirname(folder)) ?? p.dirname(folder), at))
  }
  const leadsThrough = (dir: string) => {
    if (inProject(dir) || isBinAbove(dir)) return true
    const at = realFolder(dir)
    // Without a link on the way, every folder above it is what it says.
    if (at !== null && plain(at) === plain(dir)) return false
    return isBinAbove(at ?? dir) || upwards(dir).some((d) => inProject(realFolder(d) ?? d))
  }

  return {
    /** An entry of PATH to look in. One that is not a whole path means a folder in the working folder. */
    mayLookIn: (dir: string) => p.isAbsolute(dir) && !leadsThrough(dir),
    /** Does the file itself lie in the project, wherever the path to it begins? Then it is not started. */
    isOfProject: (file: string) => inProject(real(file)),
  }
}

/** The folders of PATH in which Velar looks for a program, in their order. */
export function searchFolders(place: SearchPlace = {}): string[] {
  const { env = process.env, platform = process.platform } = place
  const { mayLookIn } = surroundings(place)
  const text = pathOf(env, platform) ?? (platform === 'win32' ? '' : DEFAULT_PATH)
  const folders = platform === 'win32' ? text.split(';').map((d) => d.trim().replace(/^"|"$/g, '')) : text.split(':')
  return folders.filter((d) => d !== '' && mayLookIn(d))
}

/**
 * The environment for a program that Velar starts. Many of them are scripts that
 * begin with `#!/usr/bin/env node`, so they look a program up in PATH again.
 */
export function outsideEnv(place: SearchPlace = {}): NodeJS.ProcessEnv {
  const { env = process.env, platform = process.platform } = place
  // An empty PATH would mean the working folder.
  const folders = searchFolders(place).join(platform === 'win32' ? ';' : ':') || (platform === 'win32' ? '' : DEFAULT_PATH)
  return Object.fromEntries(Object.entries(env).map(([k, v]) => [k, isPathKey(k, platform) ? folders : v]))
}

/**
 * The environment for what judges operations: a hook that Velar tries out, and
 * this process. The rules look git up in PATH themselves (git-state.ts in
 * packages/rules) and leave out only the folder of the operation. `velar verify`
 * judges in a temporary folder and `velar replay` in those of the logs, so up to
 * here a git of the project was started there (found 2027-01-01).
 */
export function judgingEnv(place: SearchPlace = {}): NodeJS.ProcessEnv {
  const { platform = process.platform } = place
  const env = outsideEnv(place)
  const key = Object.keys(env).find((k) => isPathKey(k, platform))
  if (key === undefined) return env
  const [p, sep, git] = platform === 'win32' ? [path.win32, ';', 'git.exe'] : [path.posix, ':', 'git']
  const { isOfProject } = surroundings(place)
  const folders = (env[key] ?? '').split(sep)
  // The first git that is not a link into the project is the one that is taken.
  const first = folders.findIndex((d) => fs.existsSync(p.join(d, git)) && !isOfProject(p.join(d, git)))
  return { ...env, [key]: folders.filter((d, i) => (first !== -1 && i >= first) || !isOfProject(p.join(d, git))).join(sep) }
}

/** The same for this process, and so for all that it starts. */
export function leaveProjectOut(): void {
  for (const [k, v] of Object.entries(judgingEnv())) if (isPathKey(k, process.platform)) process.env[k] = v
}

/** For a hook, which has no time for more: no `node_modules/.bin`, wherever it lies. It needs only git, and git is in none of them. */
export function leaveBinsOut(): void {
  for (const k of Object.keys(process.env)) {
    if (isPathKey(k, process.platform)) process.env[k] = process.env[k]!.split(path.delimiter).filter((d) => !/(?:^|[\\/])node_modules[\\/]+\.bin[\\/]*"?$/i.test(d)).join(path.delimiter)
  }
}
