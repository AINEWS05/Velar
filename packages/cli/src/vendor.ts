import { CLI_PACKAGE } from './package-name'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { createRequire } from 'node:module'

export interface VendorResult {
  /** Absolute path to the vendored dist/index.js entry point. */
  entryPath: string
  /** Root of this version's vendored install, e.g. ~/.velar/vendor/0.2.0 (or 0.2.0+<hash12> for a same-version build with different contents) */
  vendorRoot: string
  /** false when an up-to-date vendored copy already existed and nothing was copied. */
  copied: boolean
  /** sha256 of entryPath's current contents — recorded in the install receipt and
   *  re-checked before doctor/test ever executes this file (see hook-selftest.ts). */
  entryFingerprint: string
  /** sha256 over every vendored file (see hashVendoredTree). */
  contentHash: string
}

/** sha256 of a file's contents, hex-encoded. Used to detect a vendored entry
 *  point being tampered with or corrupted between install and execution. */
export function fingerprintFile(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')
}

export function defaultVendorBaseDir(): string {
  return path.join(os.homedir(), '.velar', 'vendor')
}

function readPackageJson(dir: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
}

/** Walks up from a resolved file to the directory whose package.json has the given name. */
function findPackageRootFromFile(filePath: string, expectedName: string): string {
  let dir = path.dirname(filePath)
  for (let i = 0; i < 20; i++) {
    const pkgJsonPath = path.join(dir, 'package.json')
    if (fs.existsSync(pkgJsonPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'))
      if (pkg.name === expectedName) return dir
    }
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  throw new Error(`Could not find the package root of "${expectedName}" above ${filePath}`)
}

function scopedDestDir(vendorRoot: string, pkgName: string): string {
  const scoped = pkgName.match(/^(@[^/]+)\/(.+)$/)
  return scoped
    ? path.join(vendorRoot, 'node_modules', scoped[1], scoped[2])
    : path.join(vendorRoot, 'node_modules', pkgName)
}

/** A package-root `.velar` directory (or anything under it). */
function isRuntimeStateDir(pkgRoot: string, p: string): boolean {
  const stateDir = path.join(pkgRoot, '.velar')
  return p === stateDir || p.startsWith(stateDir + path.sep)
}

/**
 * Copies an entire package directory (minus its own node_modules, which the
 * closure walk below handles separately, and a package-root .velar/ runtime
 * state dir). Deliberately doesn't special-case
 * a "dist/" convention: our own packages happen to follow it, but a
 * transitive third-party dependency (e.g. zod) can have any layout at all
 * (root-level .cjs/.js/.d.ts files, subpath exports like "./v4", etc.) — the
 * only shape guaranteed to satisfy whatever that package's own "exports"
 * map points at is the whole directory.
 */
function copyPackage(pkgRoot: string, destDir: string): void {
  fs.mkdirSync(destDir, { recursive: true })
  // Copy exactly the files the content hash was computed from (listPackageFiles:
  // no own node_modules, no .velar/ runtime state, links followed). This used to
  // be fs.cpSync with a `filter`, which on windows-latest CI (Node 20) still
  // copied the package's own node_modules (.bin, @types/…), so the copy never
  // matched its planned hash and a third vendoring failed (2026-12-03).
  for (const rel of listPackageFiles(pkgRoot)) {
    const parts = rel.split('/')
    const dest = path.join(destDir, ...parts)
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.copyFileSync(path.join(pkgRoot, ...parts), dest)
  }
}

/**
 * Copies the currently-running @usevelar/cli, plus its full runtime
 * dependency closure, into a stable, version-pinned directory under the
 * user's home dir (~/.velar/vendor/<version>/).
 *
 * Why this exists: `velar init` writes a PreToolUse hook command into
 * .claude/settings.json that Claude Code re-invokes on every tool call,
 * potentially long after `velar init` ran and in a shell that knows nothing
 * about how it was installed. A bare `velar` command depends on PATH still
 * containing it at that later time — true for a global install, but false
 * once an `npx @usevelar/cli init` invocation exits (npx does not add
 * anything to PATH) and unreliable for a project-local devDependency
 * install (node_modules/.bin is only on PATH inside npm scripts). Vendoring
 * a copy here and pointing the hook at its absolute path removes that
 * dependency entirely, uniformly across all three install methods.
 *
 * The dependency closure is discovered by walking each package's own
 * package.json "dependencies" field and re-resolving *from that package's
 * own directory* (not the CLI's) — this mirrors how Node/npm/pnpm actually
 * resolve a dependency's own dependencies (pnpm in particular does not
 * hoist transitive deps to a requesting package that didn't declare them),
 * so no hardcoded package list needs to be kept in sync by hand as
 * packages/{rules,shared}/package.json evolve.
 */
export function vendorCli(options: { vendorBaseDir?: string; cliRoot?: string } = {}): VendorResult {
  const cliRoot = options.cliRoot ?? findPackageRootFromFile(__filename, '@usevelar/cli')
  const cliPkg = readPackageJson(cliRoot)
  const version = cliPkg.version as string
  const vendorBaseDir = options.vendorBaseDir ?? defaultVendorBaseDir()

  const plan = planVendorCopies(cliRoot, cliPkg)
  const contentHash = hashPlannedCopies(plan)

  // Same version + same bytes → reuse. Same version but DIFFERENT bytes (a dev
  // build, or a re-released version) used to silently reuse the stale copy
  // because only the version was compared; now it goes to a sibling
  // `<version>+<hash12>` directory. An existing directory is never rewritten
  // in place: other projects' hooks may point at it, and their install
  // receipts pin its entry fingerprint.
  const candidates = [path.join(vendorBaseDir, version), path.join(vendorBaseDir, `${version}+${contentHash.slice(0, 12)}`)]
  for (const root of candidates) {
    const state = vendoredState(root, contentHash)
    if (state === 'match') {
      const entryPath = vendorEntryPath(root)
      return { entryPath, vendorRoot: root, copied: false, entryFingerprint: fingerprintFile(entryPath), contentHash }
    }
    if (state === 'absent') {
      copyPlanInto(root, plan, contentHash)
      const entryPath = vendorEntryPath(root)
      return { entryPath, vendorRoot: root, copied: true, entryFingerprint: fingerprintFile(entryPath), contentHash }
    }
  }
  // Both slots hold something else (e.g. the hashed slot was tampered with):
  // refuse rather than overwrite a directory something may be executing.
  throw new Error(`Cannot vendor Velar ${version}: ${candidates.join(' and ')} already exist with different contents. Remove them and run init again.`)
}

interface PlannedCopy {
  name: string
  pkgRoot: string
  /** Destination relative to vendorRoot, '/'-separated. */
  dest: string
}

export function vendorEntryPath(vendorRoot: string): string {
  return path.join(vendorRoot, 'node_modules', ...CLI_PACKAGE.split('/'), 'dist', 'index.js')
}

function destFor(pkgName: string): string {
  return path.relative('/', scopedDestDir('/', pkgName)).split(path.sep).join('/')
}

function planVendorCopies(cliRoot: string, cliPkg: Record<string, unknown>): PlannedCopy[] {
  const plan: PlannedCopy[] = [{ name: '@usevelar/cli', pkgRoot: cliRoot, dest: destFor('@usevelar/cli') }]
  const visited = new Set<string>(['@usevelar/cli'])
  const queue: Array<{ name: string; resolveFrom: string }> = Object.keys(
    (cliPkg.dependencies as Record<string, string> | undefined) ?? {},
  ).map((name) => ({ name, resolveFrom: cliRoot }))

  while (queue.length > 0) {
    const next = queue.shift()!
    if (visited.has(next.name)) continue
    visited.add(next.name)

    const depRequire = createRequire(path.join(next.resolveFrom, 'package.json'))
    const resolvedEntry = depRequire.resolve(next.name)
    const pkgRoot = findPackageRootFromFile(resolvedEntry, next.name)
    const pkg = readPackageJson(pkgRoot)
    plan.push({ name: next.name, pkgRoot, dest: destFor(next.name) })

    for (const depName of Object.keys((pkg.dependencies as Record<string, string> | undefined) ?? {})) {
      queue.push({ name: depName, resolveFrom: pkgRoot })
    }
  }
  return plan
}

/** Every file copyPackage would copy from pkgRoot, as '/'-separated paths relative to it. */
function listPackageFiles(pkgRoot: string): string[] {
  const out: string[] = []
  const nodeModulesDir = path.join(pkgRoot, 'node_modules')
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name)
      if (full === nodeModulesDir || isRuntimeStateDir(pkgRoot, full)) continue
      const st = fs.statSync(full) // dereference, like cpSync({ dereference: true })
      if (st.isDirectory()) walk(full)
      else if (st.isFile()) out.push(path.relative(pkgRoot, full).split(path.sep).join('/'))
    }
  }
  walk(pkgRoot)
  return out
}

/** sha256 over (destination path, file sha256) for everything the vendor copy will contain. */
function hashPlannedCopies(plan: PlannedCopy[]): string {
  const entries: string[] = []
  for (const c of plan) {
    for (const rel of listPackageFiles(c.pkgRoot)) entries.push(`${c.dest}/${rel}\0${fingerprintFile(path.join(c.pkgRoot, rel))}`)
  }
  return crypto.createHash('sha256').update(entries.sort().join('\n')).digest('hex')
}

/** Same hash, computed from an existing vendored tree (vendorRoot/node_modules/**). */
export function hashVendoredTree(vendorRoot: string): string | null {
  const nm = path.join(vendorRoot, 'node_modules')
  if (!fs.existsSync(nm)) return null
  const entries: string[] = []
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name)
      if (e.isDirectory()) walk(full)
      else if (e.isFile()) entries.push(`${path.relative(vendorRoot, full).split(path.sep).join('/')}\0${fingerprintFile(full)}`)
    }
  }
  walk(nm)
  return crypto.createHash('sha256').update(entries.sort().join('\n')).digest('hex')
}

/** Does a vendored copy hold exactly what was copied into it? false for one that does not say (made before 2026-11-29). */
export function copyIsWhole(vendorRoot: string): boolean {
  try {
    const { contentHash } = JSON.parse(fs.readFileSync(path.join(vendorRoot, '.velar-vendor-complete'), 'utf8')) as { contentHash?: unknown }
    return typeof contentHash === 'string' && contentHash === hashVendoredTree(vendorRoot)
  } catch {
    return false
  }
}

/** Content hash of the Velar CLI that is running right now (what `velar init` would vendor). */
export function currentCliContentHash(cliRoot?: string): string {
  const root = cliRoot ?? findPackageRootFromFile(__filename, '@usevelar/cli')
  return hashPlannedCopies(planVendorCopies(root, readPackageJson(root)))
}

type VendoredState = 'absent' | 'match' | 'different'

function vendoredState(vendorRoot: string, contentHash: string): VendoredState {
  const markerPath = path.join(vendorRoot, '.velar-vendor-complete')
  if (!fs.existsSync(vendorRoot)) return 'absent'
  if (!fs.existsSync(markerPath) || !fs.existsSync(vendorEntryPath(vendorRoot))) {
    // An interrupted earlier attempt: nothing complete was ever handed to a hook.
    fs.rmSync(vendorRoot, { recursive: true, force: true })
    return 'absent'
  }
  // Older markers hold only a timestamp, so compare the actual bytes.
  return hashVendoredTree(vendorRoot) === contentHash ? 'match' : 'different'
}

function copyPlanInto(vendorRoot: string, plan: PlannedCopy[], contentHash: string): void {
  fs.rmSync(vendorRoot, { recursive: true, force: true })
  for (const c of plan) copyPackage(c.pkgRoot, path.join(vendorRoot, ...c.dest.split('/')))
  fs.writeFileSync(path.join(vendorRoot, '.velar-vendor-complete'), JSON.stringify({ completedAt: new Date().toISOString(), contentHash }))
}

function shellQuote(value: string): string {
  return `"${value.replace(/"/g, '\\"')}"`
}

export interface HookInvocation {
  /** The exact node executable path, unquoted — for direct spawnSync(executable, args, {shell:false}). */
  executable: string
  /** Args, unquoted — for direct spawnSync(executable, args, {shell:false}). */
  args: string[]
  /**
   * The shell-quoted command string Claude Code invokes from settings.local.json.
   * Claude Code's own PreToolUse contract is a single shell command string —
   * this is the only place that string form is needed. Everything WE spawn
   * ourselves (doctor, `velar test`) uses `executable`/`args` directly with
   * shell:false instead of re-parsing this string through a shell.
   */
  command: string
}

/**
 * Builds the exact invocation an agent CLI should use for its PreToolUse
 * hook: the current Node executable running the vendored entry point
 * directly, by absolute path. No PATH lookup, no npx, no shell alias.
 *
 * `hookSubcommand` defaults to `pre-tool-use` (Claude Code). Codex's adapter
 * passes `codex-pre-tool-use` — a distinct entry point since the two
 * platforms' hook payload shapes and enforcement semantics differ (see
 * commands/hook-codex-pre-tool-use.ts).
 */
export function buildHookInvocation(entryPath: string, hookSubcommand: string = 'pre-tool-use'): HookInvocation {
  const executable = process.execPath
  const args = [entryPath, 'hook', hookSubcommand]
  const command = `${shellQuote(executable)} ${shellQuote(entryPath)} hook ${hookSubcommand}`
  return { executable, args, command }
}

/**
 * Cursor's hook command string. Cursor's docs state that on Windows the
 * desktop app runs hook commands through PowerShell — where a bare
 * `"C:\...\node.exe" "..." args` line is a parse error (verified
 * 2026-11-27 on Windows PowerShell 5.1 and pwsh 7: ParserError, exit 1, and
 * Cursor treats exit 1 as fail-OPEN). The call operator `&` makes the same
 * quoted line valid PowerShell. POSIX shells get the plain quoted form.
 */
export function buildCursorHookInvocation(
  entryPath: string,
  event: string,
  platform: NodeJS.Platform = process.platform,
  executable: string = process.execPath,
): HookInvocation {
  const args = [entryPath, 'hook', 'cursor', event]
  const quoted = `${shellQuote(executable)} ${shellQuote(entryPath)} hook cursor ${event}`
  // `; exit $LASTEXITCODE`: `powershell -Command` otherwise reports 1 for
  // any failing native command, turning Velar's deny (exit 2) into an
  // "other non-zero" exit that only failClosed would catch. Verified
  // 2026-11-27 (E2E: deny cases came back as exit 1 without it).
  return { executable, args, command: platform === 'win32' ? `& ${quoted}; exit $LASTEXITCODE` : quoted }
}
