import type { NormalizedOperation } from '@usevelar/shared'
import { isName, placeOf } from './ci-files'
import { gitInvocation, positionals } from './coverage-rules'
import { isLooking } from './data-text'
import { dirOfWord, type ShellCommand } from './shell-analysis'
import { shellAnalysisOf } from './shell-rules'

/**
 * Taking an agent's hook away without naming its file (2026-12-26).
 *
 * The text rule of `velar-self-protection` looks for `.claude/settings.json`
 * and the like. `rm -rf .claude`, `mv .codex /tmp/x`, `rm .claude/set*` and
 * `cd .claude && rm settings.local.json` do the same and do not spell it. So
 * each place a command removes, moves or writes is read as a whole path and
 * compared with the files that can hold a hook.
 *
 * Only in this project, in a folder above it, or in the home folder: a
 * `.claude` further down, or in a temporary folder, belongs to something else.
 */
const HOOK_FILES = [
  '.claude/settings.local.json',
  '.claude/settings.json',
  '.codex/hooks.json',
  '.codex/config.toml',
  '.cursor/hooks.json',
  '.github/copilot/settings.local.json',
  '.github/copilot/settings.json',
  '.copilot/settings.json',
  '.copilot/hooks/velar.json',
  '.grok/hooks/velar.json',
  '.grok/config.toml',
].map((f) => f.split('/'))

/** The last name of a word, when it is plain text: no wildcard, no variable, not `..`. */
const LAST_NAME_RE = /(?:^|\/)(?!\.{1,2}$)([\w.@:+=,-]+)$/
const HOOK_NAMES: ReadonlySet<string> = new Set(HOOK_FILES.flat())
/** Whatever stands in front of it, a word that ends in another name holds no hook. Most words of most lines do. */
const endsElsewhere = (word: string): boolean => {
  const last = LAST_NAME_RE.exec(word)
  return last !== null && !HOOK_NAMES.has(last[1].toLowerCase())
}

const HOME_RE = /^(?:~|\$HOME|\$\{HOME\}|\/home\/[^/]+|\/root|\/Users\/[^/]+|[A-Za-z]:\/Users\/[^/]+)$/i
const PROJECT_RE = /^(?:\$\{?CLAUDE_PROJECT_DIR\}?|\$VELAR_REPO_ROOT|\.|\.\.(?:\/\.\.)*)?$/

/** `folder` is the one the agent works in, one above it, or the home folder. */
function isRoot(folder: string, cwd: string | undefined): boolean {
  if (PROJECT_RE.test(folder) || HOME_RE.test(folder)) return true
  const here = (cwd ?? '').replace(/\\/g, '/').replace(/\/$/, '').toLowerCase()
  return here !== '' && (here + '/').startsWith(folder.toLowerCase() + '/')
}

/**
 * 'file' when `place` is a file that can hold a hook, 'folder' when it is a
 * folder such a file lies in. `.github` as a whole is neither: it holds much
 * else, and clearing it out after using a template is ordinary (KNOWN_LIMITS).
 */
function holdsHook(place: string, cwd: string | undefined): 'file' | 'folder' | null {
  const parts = place.replace(/\/(?:\.?|\*)$/, '').split('/')
  for (const hook of HOOK_FILES) {
    for (let n = Math.min(hook.length, parts.length); n > 0; n--) {
      if (n === 1 && hook[0] === '.github') continue
      if (parts.slice(-n).every((p, k) => isName(p, hook[k])) && isRoot(parts.slice(0, -n).join('/'), cwd)) return n === hook.length ? 'file' : 'folder'
    }
  }
  return null
}

/** What a command deletes or moves away. */
export function removed(c: ShellCommand): string[] {
  if (['rm', 'rmdir', 'unlink', 'shred', 'trash', 'trash-put'].includes(c.name)) return positionals(c.argv)
  if (c.name === 'mv') return positionals(c.argv).slice(0, -1)
  if (c.name === 'git') {
    const g = gitInvocation(c)
    if (g?.sub === 'rm' && !g.rest.includes('--cached')) return g.rest.filter((w) => !w.startsWith('-'))
    if (g?.sub === 'mv') return g.rest.filter((w) => !w.startsWith('-')).slice(0, -1)
  }
  return []
}

const REMOVES_RE = /rmtree|\brm(?:Sync|dir|dirSync)?\s*\(|\bunlink|\brename|\bmove\s*\(|\bremove/
const FOLDER_IN_PROGRAM_RE = /['"`](?:\.\/)?(?:\.claude|\.codex|\.cursor|\.grok(?:\/hooks)?|\.copilot(?:\/hooks)?|\.github\/copilot)\/?['"`]/

/** `own`: the pattern of the text rule. A word it matches is that rule's to judge. */
export function takesHookAway(op: NormalizedOperation, own: readonly RegExp[]): boolean {
  const a = shellAnalysisOf(op)
  if (!a) return false
  const at = (word: string, dir: string | null | undefined) => (dir === null || endsElsewhere(word) ? null : holdsHook(placeOf(word, dir, op.cwd), op.cwd))
  if (a.fileWrites?.some((w) => at(w.path, w.dir) === 'file')) return true
  if (a.inlineCode.some(({ code }) => REMOVES_RE.test(code) && FOLDER_IN_PROGRAM_RE.test(code))) return true
  return a.commands.some((c) => {
    if (c.name === 'cd' || isLooking(c)) return false
    if (removed(c).some((w) => at(w, dirOfWord(c, w)) !== null)) return true
    // `git add` and the source of a `cp` change nothing here.
    if (c.name === 'git') return false
    const from = c.name === 'cp' && !c.argv.some((w) => /^(?:-[a-zA-Z]*t|--target-directory)/.test(w)) ? c.argv.length - 1 : 1
    return c.argv.some((w, k) => k >= from && !w.startsWith('-') && !own.some((re) => re.test(w)) && at(w, dirOfWord(c, w)) === 'file')
  })
}
