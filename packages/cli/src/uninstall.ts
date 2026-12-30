import fs from 'node:fs'
import path from 'node:path'
import { readJsonObjectIfValid, removeVelarHooks, VELAR_EVENTS } from './settings-merge'
import { removeVelarCodexHooks } from './codex-hooks-merge'
import { removeVelarStatusLine } from './statusline'
import { runCursorUninstall, type CursorUninstallResult } from './cursor-hooks-merge'
import { AGENT_FILES, agentFile, HOOK_AGENTS, runAgentUninstall } from './agent-hooks'
import { settleGitExclude, type Excluded } from './git-exclude'
import { HIDDEN_LOG } from './output-hiding'
import { forgetRecords } from './record-chain'
import { restoreOriginal, withoutEmptyHooks, type Clean } from './restore-file'

export interface UninstallResult {
  /** true if there was nothing to remove (idempotent no-op). */
  nothingToDo: boolean
  removedFromLocalSettings: boolean
  removedFromLegacySettings: boolean
  /** true when settings.local.json ended up empty and was deleted entirely, rather than left as `{}`. */
  deletedLocalSettingsFile: boolean
  /** true when .codex/hooks.json had a Velar entry removed (velar codex-init was used in this project). */
  removedFromCodexHooks: boolean
  /** true when a Velar-installed statusLine entry (from `velar statusline install`) was removed. A statusLine belonging to the user or another tool is never touched. */
  removedStatusLine: boolean
  removedVelarDir: boolean
  /** true when .claude/ ended up completely empty afterward and was removed too (never removed if anything else is in it). */
  removedEmptyClaudeDir: boolean
  /** true when .codex/ ended up completely empty afterward and was removed too (never removed if anything else is in it). */
  removedEmptyCodexDir: boolean
  /** Project-scope Cursor hooks (.cursor/hooks.json) — see cursor-hooks-merge.ts. User-scope (~/.cursor) is only touched by `velar uninstall --target cursor --scope user`. */
  cursor: CursorUninstallResult
  /** The files of Copilot CLI and Grok Build that Velar's hook was taken out of (agent-hooks.ts). */
  agentFiles: string[]
  /** Their files that are not plain JSON: left alone, as a settings file of Claude Code would be. A Velar hook in one of them would still run. */
  unreadableAgentFiles: string[]
  /** The lines of `velar init` in `.git/info/exclude`. They stay while another worktree of the repository needs them. */
  gitExclude: Excluded
  backupPaths: string[]
}

function timestampForFilename(): string {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

function stripVelarFromSettingsFile(
  filePath: string,
  backupPaths: string[],
  removeFn: (settings: Record<string, unknown>) => { settings: Record<string, unknown>; removed: boolean } = removeVelarHooks,
): { removed: boolean; deletedFile: boolean } {
  if (!fs.existsSync(filePath)) return { removed: false, deletedFile: false }

  const raw = fs.readFileSync(filePath, 'utf8')
  let parsed: unknown
  try {
    parsed = raw.trim() === '' ? {} : JSON.parse(raw)
  } catch {
    // Not valid JSON — same policy as runInit: never touch a file we can't
    // safely parse, rather than risk destroying whatever's actually there.
    return { removed: false, deletedFile: false }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { removed: false, deletedFile: false }
  }

  const { settings: cleaned, removed } = removeFn(parsed as Record<string, unknown>)
  if (!removed) return { removed: false, deletedFile: false }

  // Clean up the lists of these events, and hooks itself, entirely if they're
  // now empty, so we don't leave `{"hooks":{"PreToolUse":[]}}` litter behind.
  let finalSettings = cleaned
  const hooks = finalSettings.hooks as Record<string, unknown> | undefined
  if (hooks) {
    const nextHooks = { ...hooks }
    for (const ev of VELAR_EVENTS) {
      const list = hooks[ev]
      if (Array.isArray(list) && list.length === 0) delete nextHooks[ev]
    }
    if (Object.keys(nextHooks).length === 0) {
      const { hooks: _drop, ...rest } = finalSettings
      finalSettings = rest
    } else {
      finalSettings = { ...finalSettings, hooks: nextHooks }
    }
  }

  if (Object.keys(finalSettings).length === 0) {
    // The file had nothing in it besides what Velar itself put there —
    // delete it entirely rather than leave a `{}` husk. No backup needed:
    // there's nothing here beyond Velar's own hook entry, which is fully
    // described by the fact that it existed at all. Behaviorally identical
    // to Claude Code either way (an absent settings.local.json and an
    // empty one are equivalent), and this is what makes a fresh
    // init-then-uninstall round-trip leave truly zero residue.
    fs.rmSync(filePath)
    return { removed: true, deletedFile: true }
  }

  // Other content survives — back up first, as a safety net in case the
  // merge above ever has a bug that eats something it shouldn't have.
  const dir = path.dirname(filePath)
  const backupPath = path.join(dir, `${path.basename(filePath)}.velar-uninstall-backup-${timestampForFilename()}`)
  fs.writeFileSync(backupPath, raw, 'utf8')
  backupPaths.push(backupPath)

  fs.writeFileSync(filePath, JSON.stringify(finalSettings, null, 2) + '\n', 'utf8')
  return { removed: true, deletedFile: false }
}

/** Several removals as one, for restoreOriginal(). */
function cleanWith(...removals: Clean[]): Clean {
  return (settings) => {
    let now = { settings, removed: false }
    for (const remove of removals) {
      const next = remove(now.settings)
      now = { settings: next.settings, removed: now.removed || next.removed }
    }
    return { settings: withoutEmptyHooks(now.settings, VELAR_EVENTS), removed: now.removed }
  }
}

/**
 * Removes everything `velar init` added to a project: the Velar hook entry
 * from .claude/settings.local.json (and, if present, a stale entry left in
 * the legacy .claude/settings.json location), and the project-local
 * .velar/ directory (event log, install receipt, and the
 * temp-allow state an older version may have left).
 *
 * Deliberately does NOT touch ~/.velar/vendor/<version>/ — that's a
 * per-user cache shared across every project on this machine, not owned by
 * any single project's uninstall.
 *
 * Backs up every settings file it modifies before touching it, same as
 * runInit. Idempotent: uninstalling a project with no Velar install is a
 * safe no-op.
 */
export function runUninstall(cwd: string): UninstallResult {
  const claudeDir = path.join(cwd, '.claude')
  const localSettingsPath = path.join(claudeDir, 'settings.local.json')
  const legacySettingsPath = path.join(claudeDir, 'settings.json')
  const codexDir = path.join(cwd, '.codex')
  const codexHooksPath = path.join(codexDir, 'hooks.json')
  const velarDir = path.join(cwd, '.velar')

  const backupPaths: string[] = []
  const local = stripVelarFromSettingsFile(localSettingsPath, backupPaths)
  const legacy = stripVelarFromSettingsFile(legacySettingsPath, backupPaths)
  const codex = stripVelarFromSettingsFile(codexHooksPath, backupPaths, removeVelarCodexHooks)
  // Separate pass, same file (re-read from disk, reflecting whatever the
  // hook-removal pass above just wrote): a Velar-installed statusLine
  // (opt-in via `velar statusline install`) is unrelated to the hook entry
  // and removed independently, so uninstalling one never depends on
  // whether the other was ever added. If the hook pass already deleted the
  // file entirely, fs.existsSync below is false and this is a no-op.
  const statusLine = stripVelarFromSettingsFile(localSettingsPath, backupPaths, removeVelarStatusLine)
  // Before .velar/ is deleted below: the Cursor receipt (and the pre-Velar
  // hooks.json backup path it records) lives there.
  const cursor = runCursorUninstall('project', { cwd })
  if (cursor.refusedReason) throw new Error(cursor.refusedReason)
  const unreadableAgentFiles: string[] = []
  const agentFiles = HOOK_AGENTS.flatMap((agent) => {
    try {
      readJsonObjectIfValid(agentFile(cwd, agent))
    } catch {
      unreadableAgentFiles.push(AGENT_FILES[agent].file)
      return []
    }
    const r = runAgentUninstall(cwd, agent)
    if (r.backupPath) backupPaths.push(r.backupPath)
    return r.removed ? [AGENT_FILES[agent].file] : []
  })

  // Where nothing else has changed since `velar init`, the files get back what they held before, byte for byte.
  const giveBack = (file: string, removed: boolean, clean: Clean): boolean => {
    if (!removed) return false
    const own = backupPaths.filter((b) => b.startsWith(`${file}.velar-`))
    const { restored, copies } = restoreOriginal(file, clean, own)
    for (const b of own) if (!copies.includes(b)) backupPaths.splice(backupPaths.indexOf(b), 1)
    return restored
  }
  const localRestored = giveBack(localSettingsPath, local.removed || statusLine.removed, cleanWith(removeVelarHooks, removeVelarStatusLine))
  giveBack(legacySettingsPath, legacy.removed, cleanWith(removeVelarHooks))
  giveBack(codexHooksPath, codex.removed, cleanWith(removeVelarCodexHooks))

  let removedVelarDir = false
  if (fs.existsSync(velarDir)) {
    // With the records goes what the home folder knows of their end.
    for (const name of ['events.jsonl', HIDDEN_LOG]) forgetRecords(path.join(velarDir, name))
    fs.rmSync(velarDir, { recursive: true, force: true })
    removedVelarDir = true
  }

  // Only ever removes .claude/ or .codex/ when completely empty afterward —
  // never if it holds anything else (a real settings.json, other tools'
  // config, etc.). Safe in the general case; gives a truly clean
  // fresh-install -> uninstall round-trip when Velar was the only thing
  // that ever touched it.
  let removedEmptyClaudeDir = false
  if (fs.existsSync(claudeDir) && fs.readdirSync(claudeDir).length === 0) {
    fs.rmdirSync(claudeDir)
    removedEmptyClaudeDir = true
  }
  let removedEmptyCodexDir = false
  if (fs.existsSync(codexDir) && fs.readdirSync(codexDir).length === 0) {
    fs.rmdirSync(codexDir)
    removedEmptyCodexDir = true
  }

  // Last: it looks at what is left.
  const gitExclude = settleGitExclude(cwd)

  const nothingToDo =
    gitExclude.state !== 'taken-out' &&
    !local.removed &&
    !legacy.removed &&
    !codex.removed &&
    !statusLine.removed &&
    !removedVelarDir &&
    agentFiles.length === 0 &&
    !removedEmptyClaudeDir &&
    !removedEmptyCodexDir &&
    !cursor.removed &&
    !cursor.removedCursorDir

  return {
    nothingToDo,
    removedFromLocalSettings: local.removed,
    removedFromLegacySettings: legacy.removed,
    deletedLocalSettingsFile: !localRestored && (local.deletedFile || statusLine.deletedFile),
    removedFromCodexHooks: codex.removed,
    removedStatusLine: statusLine.removed,
    removedVelarDir,
    removedEmptyClaudeDir,
    removedEmptyCodexDir,
    cursor,
    agentFiles,
    unreadableAgentFiles,
    gitExclude,
    backupPaths,
  }
}
