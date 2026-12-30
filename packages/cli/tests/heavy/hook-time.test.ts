import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { notInAnAgent } from '../fixtures/not-in-an-agent'

/**
 * What the person in front of the agent waits for (2026-12-29): the whole hook,
 * from the line that `velar init` writes to its end. An everyday operation may
 * take at most 10 ms more than with 0.7.2.
 *
 * rules/tests/latency.test.ts measures only the judging, as a ratio, and its
 * budgets were raised once for 0.8.0. This limit was set in exchange.
 *
 * A number of milliseconds alone would measure the machine. So 0.7.2 is built
 * from its commit, both are installed with their own `velar init`, and they
 * take turns, with the same operations in the same kind of project. Of each
 * operation the median of the differences counts. One that misses the limit is
 * measured again, 3 tries in all, and one try within the limit is enough: other
 * programs disturb a try, a slower hook misses every one. That is tested with a
 * hook that is made four times as slow on purpose. The limit stays.
 *
 * Operations for which the rules newly start `git` have no limit here: 0.7.2 let
 * them through without looking at what would be lost. They are measured too, and
 * so is a project with a velar.yaml, which 0.7.2 does not read.
 *
 * With VELAR_SHOW_SPEED=1 (or CI) the numbers are printed.
 *
 * Measured on 2026-12-29 (WSL2, 12 cores, Node.js 24.24.0), the joined branch
 * with the rules of 956c377, more than 0.7.2 in ms, before and since Node.js
 * keeps the compiled hook (src/compile-cache.ts):
 *   everyday (git status, pipes, a commit, reading, changing)   +3.7 to +6.8     -7.1 to -0.1
 *   a Python program of 1.5 KB                                  +12.9 to +14.1   +5.1
 *   asks git: git stash drop, nothing stashed                   +12.7, +12.8     +5.3
 *   asks git: rm -r, nothing to lose                            +13.7, +13.9     +3.5
 *   asks git: rm -r with a change, stopped                      +9.0, +10.1      +0.3
 *   git status, with a velar.yaml                               +10.3, +11.7     +1.2
 *   the first check of a new version: git status                                 +38.0
 * The Python program is like the logged ones: 46 of them gave +13.3 (median, before).
 */
const BASELINE = { version: '0.7.2', commit: 'fbd0e5c9fcf2017ace9c540d5beb9f194c31d647' }
const LIMIT_MS = 10
const ROUNDS = 25
const TRIES = 3
/** For the hook that is slow on purpose: it is far from the limit, and takes long. */
const ROUNDS_WHEN_SLOW = 3

const REPO = path.resolve(__dirname, '..', '..', '..', '..')
const PACKAGES = ['shared', 'rules', 'cli']
const inThisClone = spawnSync('git', ['cat-file', '-e', `${BASELINE.commit}^{commit}`], { cwd: REPO }).status === 0
/** `/bin/sh` and a history that reaches 0.7.2 are needed; a clone of CI has only the last commit. */
const canMeasure = process.platform !== 'win32' && inThisClone

/** 0.7.2, built from its commit with the tools of this repository. Kept between runs. */
function buildBaseline(): string {
  const root = path.join(REPO, 'node_modules', '.cache', 'velar-hook-time', BASELINE.commit)
  if (fs.existsSync(path.join(root, 'built'))) return root
  fs.rmSync(root, { recursive: true, force: true })
  fs.mkdirSync(root, { recursive: true })
  const tar = path.join(root, 'source.tar')
  execFileSync('git', ['archive', '-o', tar, BASELINE.commit, 'package.json', 'tsconfig.base.json', ...PACKAGES.map((p) => `packages/${p}`)], { cwd: REPO })
  execFileSync('tar', ['-xf', tar, '-C', root])
  fs.rmSync(tar)
  // The links between the packages are relative, so the copies point at the packages of 0.7.2.
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(root, 'node_modules'))
  for (const p of PACKAGES) fs.cpSync(path.join(REPO, 'packages', p, 'node_modules'), path.join(root, 'packages', p, 'node_modules'), { recursive: true, verbatimSymlinks: true })
  execFileSync(process.execPath, [path.join(REPO, 'packages', 'cli', 'node_modules', 'typescript', 'bin', 'tsc'), '--build'], { cwd: path.join(root, 'packages', 'cli') })
  fs.writeFileSync(path.join(root, 'built'), '')
  return root
}

interface Installed {
  env: NodeJS.ProcessEnv
  project: string
  /** The same project with a velar.yaml. */
  withPolicy: string
  /** The line in .claude/settings.json. */
  line: string
}

/**
 * The same hook, four times as slow: loaded before it, this waits at its end for
 * three times as long as its own code took. The start of Node.js is not counted,
 * so this is less than four times the whole.
 */
const FOUR_TIMES_AS_SLOW = `if (require('node:worker_threads').isMainThread) {
  const start = performance.now()
  process.on('exit', () => {
    const end = performance.now() + 3 * (performance.now() - start)
    while (performance.now() < end);
  })
}
`
function slowed(at: Installed, file: string): Installed {
  fs.writeFileSync(file, FOUR_TIMES_AS_SLOW)
  return { ...at, env: { ...at.env, NODE_OPTIONS: `--require ${file}` } }
}

const git = (cwd: string, env: NodeJS.ProcessEnv, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, env, stdio: 'pipe' })

function install(root: string, home: string): Installed {
  const env = { ...notInAnAgent(), HOME: home, USERPROFILE: home, VELAR_LANG: 'en' }
  const [project, withPolicy] = ['project', 'with-policy'].map((name) => {
    const dir = path.join(home, name)
    for (const [file, text] of [['src/a.ts', 'export const a = 1\n'], ['notes/a.md', 'one\n'], ['.gitignore', 'node_modules\n.claude\n.velar\n']]) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
      fs.writeFileSync(path.join(dir, file), text)
    }
    git(dir, env, 'init', '-q')
    git(dir, env, 'add', '.')
    git(dir, env, 'commit', '-q', '-m', 'first')
    // A change that only this folder has.
    fs.writeFileSync(path.join(dir, 'notes/a.md'), 'two\n')
    execFileSync(process.execPath, [path.join(root, 'packages', 'cli', 'dist', 'index.js'), 'init', '--target', 'claude-code'], { cwd: dir, env, stdio: 'pipe' })
    return dir
  })
  // Its rules count without `velar policy trust`; the test looks whether this one does.
  fs.writeFileSync(path.join(withPolicy, 'velar.yaml'), 'version: 1\nrules:\n  - id: user-prod-bucket\n    risk: critical\n    reason: production\n    match:\n      command_contains: s3://prod-\n')
  const settings = ['settings.json', 'settings.local.json'].map((f) => path.join(project, '.claude', f)).find((f) => fs.existsSync(f))
  if (!settings) throw new Error('velar init wrote no settings')
  return { env, project, withPolicy, line: JSON.parse(fs.readFileSync(settings, 'utf8')).hooks.PreToolUse[0].hooks[0].command }
}

interface Operation {
  tool: string
  input: (project: string) => Record<string, string>
  policy?: true
  /** How the hook of this version ends. 0.7.2 lets all of them through. */
  stopped?: true
}
const bash = (command: string): Operation => ({ tool: 'Bash', input: () => ({ command }) })

/** As agents write them to change a file: 1.5 KB, the median of 791 in our own logs. */
const PROGRAM = `import json, re
path = 'src/a.ts'
text = open(path, encoding='utf-8').read()
changes = [
    ('export const a = 1', 'export const a = 2'),
    ('export function first(rows) {', 'export function first(rows, limit = 20) {'),
    ('  return rows.map((r) => r.name)', '  return rows.slice(0, limit).map((r) => r.name)'),
    ('  // reads the list twice', '  // reads the list once'),
]
missing = []
for old, new in changes:
    n = text.count(old)
    if n != 1:
        missing.append((n, old[:60]))
        continue
    text = text.replace(old, new)
lines = text.split('\\n')
names = [m.group(1) for m in re.finditer(r'export (?:const|function) (\\w+)', text)]
long = [(i + 1, len(line)) for i, line in enumerate(lines) if len(line) > 120]
def section(title, rows):
    out = [title, '-' * len(title)]
    for row in rows:
        out.append('  ' + ' '.join(str(x) for x in row))
    return '\\n'.join(out)
report = {'names': names, 'long': long, 'missing': missing, 'lines': len(lines)}
if missing:
    print(section('not found', missing))
else:
    open(path, 'w', encoding='utf-8').write(text)
print(section('long lines', long[:10]))
print(json.dumps(report, indent=2, ensure_ascii=False))`
const MESSAGE = Array.from({ length: 45 }, (_, i) => `- the list of step ${i} is read once, and the test looks at every row of it`).join('\n')

const EVERYDAY: Record<string, Operation> = {
  'git status': bash('git status'),
  'four commands and a pipe': bash('cd src && ls -la && grep -rn "export" . | head -20 && npm test -- --run'),
  'a commit with a message of 3 KB': bash(`git add -A && git commit -m "feat: read the list once\n\n${MESSAGE}"`),
  'rm -rf node_modules': bash('rm -rf node_modules'),
  'reading a file': { tool: 'Read', input: (project) => ({ file_path: path.join(project, 'src/a.ts') }) },
  'changing a file': { tool: 'Edit', input: (project) => ({ file_path: path.join(project, 'src/a.ts'), old_string: 'a = 1', new_string: 'a = 2' }) },
}
/** 11% of the commands in our own logs. The rules follow what such a program does with each text (python-reach.ts). */
const PROGRAMS: Record<string, Operation> = {
  'a Python program of 1.5 KB': bash(`python3 - <<'EOF'\n${PROGRAM}\nEOF`),
}
const WITHOUT_LIMIT: Record<string, Operation> = {
  'asks git: git stash drop, nothing stashed': bash('git stash drop'),
  'asks git: rm -r, nothing to lose': bash('rm -r src'),
  'asks git: rm -r with a change, stopped': { ...bash('rm -r notes'), stopped: true },
  'git status, with a velar.yaml': { ...bash('git status'), policy: true },
}

/** One run of the hook, as the agent starts it. */
function once(at: Installed, op: Operation, exit: number): Promise<number> {
  const cwd = op.policy ? at.withPolicy : at.project
  const input = JSON.stringify({ session_id: 's', transcript_path: '/t', cwd, permission_mode: 'default', hook_event_name: 'PreToolUse', tool_name: op.tool, tool_input: op.input(cwd) })
  return new Promise((resolve, reject) => {
    const start = performance.now()
    const child = spawn('/bin/sh', ['-c', at.line], { cwd, env: at.env, stdio: ['pipe', 'ignore', 'pipe'] })
    let said = ''
    child.stderr.on('data', (d) => (said += d))
    child.stdin.on('error', () => {})
    child.stdin.end(input)
    child.on('close', (code) => (code === exit ? resolve(performance.now() - start) : reject(new Error(`exit ${code}, not ${exit}: ${said.slice(0, 300)}`))))
  })
}

const median = (all: number[]) => {
  const s = [...all].sort((a, b) => a - b)
  return (s[Math.floor((s.length - 1) / 2)] + s[Math.ceil((s.length - 1) / 2)]) / 2
}
interface Measured {
  more: number
  detail: string
}

let before: Installed
let now: Installed
/** The operations one after the other in every round, so that a busy moment meets all of them. */
async function measure(ops: Record<string, Operation>, own = now, rounds = ROUNDS): Promise<Record<string, Measured>> {
  const took = Object.fromEntries(Object.keys(ops).map((name) => [name, { before: [] as number[], now: [] as number[] }]))
  for (let round = -1; round < rounds; round++) {
    for (const [name, op] of Object.entries(ops)) {
      const pair = { before: 0, now: 0 }
      // Who is first changes from round to round.
      for (const side of round % 2 ? (['before', 'now'] as const) : (['now', 'before'] as const)) pair[side] = await once(side === 'now' ? own : before, op, side === 'now' && op.stopped ? 2 : 0)
      // The first round fills the caches of the disk.
      if (round < 0) continue
      took[name].before.push(pair.before)
      took[name].now.push(pair.now)
    }
  }
  return Object.fromEntries(
    Object.entries(took).map(([name, t]) => {
      const more = median(t.now.map((ms, i) => ms - t.before[i]))
      return [name, { more, detail: `${median(t.before).toFixed(1)} -> ${median(t.now).toFixed(1)} ms, ${more >= 0 ? '+' : ''}${more.toFixed(1)}` }]
    }),
  )
}
const show = (name: string, m: Measured) => {
  if (process.env.CI || process.env.VELAR_SHOW_SPEED) console.log(`hook time, ${name}: ${m.detail}`)
}
/** Measures again what missed the limit, up to TRIES times. Gives back what missed it every time, with the numbers of each try. */
async function missesEveryTry(ops: Record<string, Operation>, own = now, rounds = ROUNDS, as = ''): Promise<Record<string, string[]>> {
  const tries: Record<string, string[]> = {}
  let left = ops
  for (let t = 0; t < TRIES && Object.keys(left).length > 0; t++) {
    const measured = await measure(left, own, rounds)
    for (const [name, m] of Object.entries(measured)) {
      show(as + name, m)
      ;(tries[name] ??= []).push(m.detail)
    }
    left = Object.fromEntries(Object.entries(left).filter(([name]) => measured[name].more > LIMIT_MS))
  }
  return Object.fromEntries(Object.keys(left).map((name) => [name, tries[name]]))
}

describe.skipIf(!canMeasure)(`the whole hook next to that of ${BASELINE.version} (skipped on Windows, and in a clone without ${BASELINE.commit.slice(0, 7)})`, () => {
  let root = ''
  beforeAll(() => {
    if (!fs.existsSync(path.join(REPO, 'packages', 'cli', 'dist', 'index.js'))) throw new Error('build @usevelar/cli first')
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'velar-hook-time-')))
    const [old, own] = ['before', 'now'].map((name) => path.join(root, name))
    before = install(buildBaseline(), old)
    now = install(REPO, own)
  }, 180_000)
  afterAll(() => root && fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }))

  it.each([['an everyday operation', EVERYDAY], ['a program in the command', PROGRAMS]])(`%s takes at most ${LIMIT_MS} ms more`, async (_what, ops) => {
    const missed = await missesEveryTry(ops)
    expect(Object.entries(missed).map(([name, tries]) => `${name}: ${tries.join(' | ')}`)).toEqual([])
  }, 600_000)

  it(`a real slowdown fails: a hook four times as slow misses the limit in all ${TRIES} tries`, async () => {
    const ops = { ...EVERYDAY, ...PROGRAMS }
    const missed = await missesEveryTry(ops, slowed(now, path.join(root, 'slow.cjs')), ROUNDS_WHEN_SLOW, 'four times as slow, ')
    expect(Object.entries(missed).map(([name, tries]) => [name, tries.length])).toEqual(Object.keys(ops).map((name) => [name, TRIES]))
  }, 600_000)

  // Then Node.js compiles everything and writes it down (src/compile-cache.ts).
  it('the first check of a new version is measured without a limit', async () => {
    const took = { before: [] as number[], now: [] as number[] }
    for (let round = 0; round < 11; round++) {
      took.before.push(await once(before, bash('git status'), 0))
      fs.rmSync(path.join(root, 'now', '.velar', 'compile-cache'), { recursive: true, force: true })
      took.now.push(await once(now, bash('git status'), 0))
    }
    const more = median(took.now.map((ms, i) => ms - took.before[i]))
    show('the first check of a new version: git status', { more, detail: `${median(took.before).toFixed(1)} -> ${median(took.now).toFixed(1)} ms, ${more >= 0 ? '+' : ''}${more.toFixed(1)}` })
    expect(took.now).toHaveLength(11)
  }, 120_000)

  it('operations that ask git, and a project with a velar.yaml, are measured without a limit', async () => {
    await once(now, { ...bash('aws s3 ls s3://prod-logs'), policy: true }, 2)
    await once(now, bash('aws s3 ls s3://prod-logs'), 0)
    const measured = await measure(WITHOUT_LIMIT)
    for (const [name, m] of Object.entries(measured)) show(name, m)
    expect(Object.keys(measured)).toEqual(Object.keys(WITHOUT_LIMIT))
  }, 300_000)
})
