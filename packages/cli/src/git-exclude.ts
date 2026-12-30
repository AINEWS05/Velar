import fs from 'node:fs'
import path from 'node:path'
import { AGENT_FILES, findAgentHook, type HookAgent } from './agent-hooks'
import { removeVelarCodexHooks } from './codex-hooks-merge'
import { stripVelarCursorEntries } from './cursor-hooks-merge'
import type { DoctorCheck } from './doctor'
import type { Language } from './language'
import { spawnCommandSync } from './safe-spawn'
import { readJsonObjectIfValid, removeVelarHooks } from './settings-merge'
import { removeVelarStatusLine } from './statusline'

/**
 * Keeps what `velar init` writes out of git (0.8.0).
 *
 * These files hold paths of one computer. Up to 0.7.2 `git add .` took them
 * along: whoever pulled them had an agent that could do nothing, since the
 * hook could not start there. And `git stash -u` put them away with everything
 * else, and the project went on without Velar.
 *
 * The lines go into `info/exclude`, which belongs to this copy of the
 * repository, and not into `.gitignore`, which belongs to the team. They stand
 * between two marks and are written anew from what is in the folder now, so
 * the same function serves `init`, a second `init` and `uninstall`.
 */
type Json = Record<string, unknown>
const agentHas = (agent: HookAgent) => (_: Json, folder: string) => findAgentHook(folder, agent) !== null
/** The settings files of one computer, from the root of the project, and whether something of Velar's is in them. */
const OWN_FILES: Array<{ file: string; has: (settings: Json, folder: string) => boolean }> = [
  { file: '.claude/settings.local.json', has: (s) => removeVelarHooks(s).removed || removeVelarStatusLine(s).removed },
  { file: '.codex/hooks.json', has: (s) => removeVelarCodexHooks(s).removed },
  { file: AGENT_FILES.copilot.file, has: agentHas('copilot') },
  { file: AGENT_FILES.grok.file, has: agentHas('grok') },
  { file: '.cursor/hooks.json', has: (s) => stripVelarCursorEntries(s).removed },
]
const backupsOf = (file: string): string => `${file}.velar-backup-*`

function filesIn(folder: string): string[] {
  return OWN_FILES.filter(({ file, has }) => {
    try {
      const settings = readJsonObjectIfValid(path.join(folder, ...file.split('/')))?.parsed
      return !!settings && has(settings, folder)
    } catch {
      // Not plain JSON: Velar has written nothing into it.
      return false
    }
  }).map(({ file }) => file)
}

const EVERY_LINE = ['.velar/', ...OWN_FILES.flatMap(({ file }) => [file, backupsOf(file)])]
const linesFor = (folder: string): string[] => [...(fs.existsSync(path.join(folder, '.velar')) ? ['.velar/'] : []), ...filesIn(folder).flatMap((f) => [f, backupsOf(f)])]

/** Asks git about the folder itself, whatever GIT_DIR says. null: no git, no repository, or git refuses. */
function git(cwd: string, args: string[]): string | null {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' }
  for (const k of Object.keys(env)) if (/^GIT_(?:DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|NAMESPACE|PREFIX)$/.test(k)) delete env[k]
  const r = spawnCommandSync('git', ['-c', 'core.fsmonitor=false', ...args], { cwd, env, encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'] })
  return r.error || r.status !== 0 ? null : String(r.stdout)
}

interface Place {
  exclude: string
  /** From the root of the working tree to the project: `packages/web/`, or empty. */
  prefix: string
}

function placeOf(cwd: string): Place | null {
  const [inside, prefix, exclude, ...more] = (git(cwd, ['rev-parse', '--is-inside-work-tree', '--show-prefix', '--git-path', 'info/exclude']) ?? '').split(/\r?\n/)
  // A folder with a line break in its name cannot be written into the file.
  return inside === 'true' && exclude && more.every((l) => l === '') ? { exclude: path.resolve(cwd, exclude), prefix } : null
}

/** The other worktrees of the repository read the same file, so what they need stays in it. */
function foldersAt(cwd: string, prefix: string): string[] {
  const listed = (git(cwd, ['worktree', 'list', '--porcelain']) ?? '').split(/\r?\n/).filter((l) => l.startsWith('worktree '))
  return [cwd, ...listed.map((l) => path.join(l.slice('worktree '.length), prefix))]
}

const startOf = (prefix: string): string => `# >>> velar init${prefix && ` (${prefix})`}: files of this computer only. velar uninstall takes these lines out.`
const END = '# <<< velar init'
/** In front of a line: the project is a folder below the root of the repository. */
const inFolder = (prefix: string): string => prefix && `/${prefix.replace(/[\\*?[]/g, '\\$&')}`

/** `text` with these lines between the marks, in the place where they stood; without the marks when there are none. */
export function withLines(text: string, prefix: string, lines: readonly string[]): string {
  const before = text.split('\n')
  const block = lines.length === 0 ? [] : [startOf(prefix), ...lines.map((l) => inFolder(prefix) + l), END]
  const at = (k: number) => before[k]?.replace(/\r$/, '')
  const from = before.findIndex((_, k) => at(k) === startOf(prefix))
  if (from >= 0) {
    // Only what Velar writes: a line that someone has put between the marks stays, also when the second mark is gone.
    const own = new Set(EVERY_LINE.map((l) => inFolder(prefix) + l))
    let to = from + 1
    while (own.has(at(to) ?? '')) to++
    if (at(to) === END) to++
    return [...before.slice(0, from), ...block, ...before.slice(to)].join('\n')
  }
  return block.length === 0 ? text : `${text}${text === '' || text.endsWith('\n') ? '' : '\n'}${block.join('\n')}\n`
}

export type Excluded = { state: 'no-git' | 'same' } | { state: 'written' | 'taken-out'; file: string } | { state: 'failed'; file: string; error: string }

/** Brings the lines up to date with what is in the project now. Never throws: Velar works without them. */
export function settleGitExclude(cwd: string): Excluded {
  const place = placeOf(cwd)
  if (!place) return { state: 'no-git' }
  const { exclude: file, prefix } = place
  try {
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
    const lines = [...new Set(foldersAt(cwd, prefix).flatMap(linesFor))]
    const next = withLines(text, prefix, lines)
    if (next === text) return { state: 'same' }
    if (next === '') fs.rmSync(file)
    else {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, next, 'utf8')
    }
    return { state: lines.length > 0 ? 'written' : 'taken-out', file }
  } catch (err) {
    return { state: 'failed', file, error: err instanceof Error ? err.message : String(err) }
  }
}

/** What of it git has already. The lines above do nothing for those. */
export function inGitAlready(cwd: string): string[] {
  const own = filesIn(cwd)
  const tracked = (git(cwd, ['ls-files', '-z', '--', '.velar', ...own, ...own.map(backupsOf)]) ?? '').split('\0').filter(Boolean)
  return [...new Set(tracked.map((f) => (f.startsWith('.velar/') ? '.velar/' : f)))]
}

const TRACKED: Record<Language, (files: string[]) => string> = {
  ja: (files) =>
    `このパソコンだけの Velar のファイルが、git に入っています: ${files.join('、')}\n` +
    '  commit して渡すと、受け取った人のエージェントは、フックを起動できず、操作が全部止まります。git stash で Velar が外れることもあります。\n' +
    `  あなただけのファイルなら、\`git rm -r --cached ${files.join(' ')}\` で git から外せます(手元のファイルは残ります)。チームで使うファイルなら、Velar の行は commit しないでください。`,
  en: (files) =>
    `Velar's files of this computer are in git: ${files.join(', ')}\n` +
    '  Whoever gets them by a commit has an agent whose hook cannot start, and every operation is blocked there. git stash can also take Velar out of this project.\n' +
    `  If they are yours alone, \`git rm -r --cached ${files.join(' ')}\` takes them out of git (your copies stay). In a file the team shares, do not commit the lines of Velar.`,
}

/** For `velar doctor`: nothing is taken out of git by itself. */
export function gitChecks(cwd: string, language: Language): DoctorCheck[] {
  const files = inGitAlready(cwd)
  return files.length === 0 ? [] : [{ id: 'files-in-git', level: 'warn', message: TRACKED[language](files) }]
}

const WRITTEN: Record<Language, (file: string) => string> = {
  ja: (file) => `✔ 入れたファイルが git add . や git stash -u に入らないように、${file} に書きました(.gitignore は変えていません)`,
  en: (file) => `✔ Wrote the installed files into ${file}, so that git add . and git stash -u leave them alone (.gitignore is not changed)`,
}
const FAILED: Record<Language, (file: string, error: string) => string> = {
  ja: (file, error) => `⚠ ${file} に書けませんでした(${error})。git add . と git stash -u は、Velar のファイルも対象にします。`,
  en: (file, error) => `⚠ Could not write ${file} (${error}). git add . and git stash -u will take Velar's files along.`,
}

/** The step of every `velar init …`: writes the lines, and says so. */
export function keepOutOfGit(cwd: string, language: Language): void {
  const r = settleGitExclude(cwd)
  if (r.state === 'written') console.log(WRITTEN[language](r.file))
  if (r.state === 'failed') console.warn(FAILED[language](r.file, r.error))
  for (const c of r.state === 'no-git' ? [] : gitChecks(cwd, language)) console.warn(`⚠ ${c.message}`)
}
