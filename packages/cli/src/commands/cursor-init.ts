import { runCursorInit, runCursorUninstall, type CursorScope, type CursorInitOptions } from '../cursor-hooks-merge'
import { runCursorVerify, formatVerifyReport } from '../cursor-verify'
import fs from 'node:fs'
import { cursorHooksPath } from '../cursor-hooks-merge'
import { LEGACY_VENDORED_CLI_ENTRY_RE, CLI_PACKAGE, LEGACY_CLI_PACKAGE } from '../package-name'

import path from 'node:path'
import { parseFlag } from '../argv'
import { keepOutOfGit, settleGitExclude } from '../git-exclude'
import { chooseLanguage, setUpLanguage } from '../language'
export { parseFlag }

export function parseCursorScope(argv: string[]): CursorScope | null {
  const scope = parseFlag(argv, 'scope') ?? 'project'
  return scope === 'project' || scope === 'user' ? scope : null
}

/**
 * `velar init --target cursor [--scope project|user]`
 *
 * project → <cwd>/.cursor/hooks.json, user → ~/.cursor/hooks.json.
 * Runs the contract half of `velar verify --target cursor` right after
 * writing, so a hook that is registered but does not actually deny is
 * reported immediately instead of discovered later.
 */
export async function cursorInitCommand(argv: string[], options: CursorInitOptions = {}): Promise<number> {
  const scope = parseCursorScope(argv)
  if (!scope) {
    console.error('✖ --scope must be "project" or "user".')
    return 1
  }
  if (!setUpLanguage(argv, options.homeDir === undefined ? undefined : path.join(options.homeDir, '.velar'))) return 1
  try {
    const readHooks = (): string => {
      try {
        return fs.readFileSync(cursorHooksPath(scope, options), 'utf8')
      } catch {
        return ''
      }
    }
    const hadLegacy = LEGACY_VENDORED_CLI_ENTRY_RE.test(readHooks())
    const result = runCursorInit(scope, options)
    if (hadLegacy && !LEGACY_VENDORED_CLI_ENTRY_RE.test(readHooks())) {
      console.log(`✔ Replaced the hooks from the old package ${LEGACY_CLI_PACKAGE} with ${CLI_PACKAGE} in ${result.hooksPath} (Velar was renamed; ${LEGACY_CLI_PACKAGE} gets no more updates).`)
    }
    if (result.alreadyInstalled) console.log(`✔ Velar's Cursor hooks are already installed in ${result.hooksPath}`)
    else if (result.upgraded) console.log(`✔ Velar's Cursor hooks upgraded in ${result.hooksPath}`)
    else console.log(`✔ Velar's Cursor hooks installed in ${result.hooksPath}`)
    if (result.originalBackupPath) console.log(`  Pre-Velar hooks.json backed up to ${result.originalBackupPath} (restored by \`velar uninstall\`)`)
    console.log(`✔ Install receipt written to ${result.receiptPath}`)
    console.log('  Events: beforeShellExecution, beforeMCPExecution, beforeReadFile, preToolUse, subagentStart')
    console.log('  Every entry is failClosed: if Velar crashes or times out, Cursor DENIES the action.')
    if (scope === 'project') {
      keepOutOfGit(options.cwd ?? process.cwd(), chooseLanguage().language)
      console.log('')
      console.log('⚠ This hooks.json contains an absolute path to Velar on THIS machine. Do not commit it:')
      console.log('  Cursor cloud agents load the repository\'s .cursor/hooks.json, cannot find Velar there, and —')
      console.log('  because the entries are failClosed — would deny every gated action. See docs/adapters/cursor.md.')
    }

    console.log('\nRunning `velar verify --target cursor` (contract checks; no agent is started — run `velar verify --target cursor` yourself to add the GuardFall corpus)...\n')
    const report = runCursorVerify({ scope, cwd: options.cwd, homeDir: options.homeDir, platform: options.platform, guardfall: false })
    console.log(formatVerifyReport(report))
    return report.ok ? 0 : 1
  } catch (err) {
    console.error(`✖ velar init --target cursor failed: ${err instanceof Error ? err.message : String(err)}`)
    return 1
  }
}

/** `velar uninstall --target cursor [--scope project|user]` */
export function cursorUninstallCommand(argv: string[], options: { cwd?: string; homeDir?: string } = {}): number {
  const scope = parseCursorScope(argv)
  if (!scope) {
    console.error('✖ --scope must be "project" or "user".')
    return 1
  }
  const result = runCursorUninstall(scope, options)
  if (result.refusedReason) {
    console.error(`✖ ${result.refusedReason}`)
    return 1
  }
  if (scope === 'project') settleGitExclude(options.cwd ?? process.cwd())
  if (!result.removed) console.log('✔ Nothing to remove — no Velar entries in Cursor hooks.json.')
  if (result.restoredOriginal) console.log('✔ Restored the pre-Velar hooks.json byte-for-byte.')
  if (result.deletedHooksFile) console.log('✔ Deleted hooks.json (Velar had created it and nothing else was added).')
  if (result.rewrittenPath)
    console.log(`✔ Removed Velar's entries from ${result.rewrittenPath} (it was changed after install, so it was not replaced wholesale).`)
  if (result.removedCursorDir) console.log('✔ Removed the empty .cursor/ directory Velar had created.')
  return 0
}
