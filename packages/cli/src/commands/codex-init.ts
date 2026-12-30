import path from 'node:path'
import { CODEX_MEASURED } from '@usevelar/shared'
import { statusOf } from '../agents'
import { CODEX_HOOK_TIMEOUT, runCodexInit } from '../codex-hooks-merge'
import { codexLeftToDo } from '../codex-next-step'
import { CODEX_MIN_ON_FAILURE } from '../codex-version'
import { findLegacyHookFiles, legacyReplacedNotice } from '../legacy-package'
import { runHookSelfTest, type HookSelfTestTarget } from '../hook-selftest'
import { readInstallReceipt, CODEX_RECEIPT_FILE_NAME } from '../install-receipt'
import { loadConfig } from '../config'
import { setUpLanguage } from '../language'
import { recordLifecycleMilestone } from '../lifecycle'
import { keepOutOfGit } from '../git-exclude'
import { summaryIsOn, setUpSummary } from '../turn-setting'

const CODEX_FILE = '.codex/hooks.json'

/**
 * `velar codex-init` — installs the Velar PreToolUse hook into
 * `.codex/hooks.json` for Codex CLI. Since 0.7.0 `velar init` does the same
 * for every agent of the machine; this is for Codex alone. Whether Codex
 * honours a deny depends on its version and the OS, and only some of those
 * are measured (packages/shared/src/capability-manifest.ts,
 * docs/design/codex-hook-verification.md).
 *
 * The self-test here only proves that the hook starts and lets an ordinary
 * read through; `velar test` sends the dangerous calls through it as well.
 * `velar doctor` reports the Codex version, onFailure, whether Codex trusts
 * the hook and when it last ran.
 *
 * IMPORTANT: writing hooks.json alone does not make Codex trust and run
 * the hook. Codex skips a hook that is new or was changed in any way until a
 * person reviews it (`/hooks`) or passes `--dangerously-bypass-hook-trust` —
 * this command cannot grant that trust itself, and says so again on every
 * change.
 */
export async function codexInitCommand(cwd: string = process.cwd(), argv: string[] = []): Promise<number> {
  const language = setUpLanguage(argv)
  if (!language || !setUpSummary(argv, cwd, language)) return 1
  try {
    const legacyBefore = findLegacyHookFiles(cwd)
    const result = runCodexInit(cwd)

    if (result.alreadyInstalled) {
      console.log(`✔ Velar hook is already installed in ${result.hooksPath}`)
    } else if (result.upgraded) {
      console.log(`✔ Velar hook upgraded in ${result.hooksPath}`)
    } else {
      console.log(`✔ Velar hook installed in ${result.hooksPath}`)
    }
    const legacyNotice = legacyReplacedNotice(legacyBefore, cwd)
    if (legacyNotice) console.log(legacyNotice)
    if (result.backupPath) {
      console.log(`  Existing hooks.json backed up to ${result.backupPath}`)
    }
    console.log(`✔ Local event log ready at ${path.join(result.velarDir, 'events.jsonl')}`)
    console.log(`✔ Install receipt written to ${result.receiptPath}`)
    keepOutOfGit(cwd, language)

    const receipt = readInstallReceipt(result.velarDir, CODEX_RECEIPT_FILE_NAME)
    const selfTestOk = (() => {
      if (!receipt) {
        console.error('⚠ WARNING: could not read back the install receipt just written — skipping self-test.')
        return false
      }
      const target: HookSelfTestTarget = {
        executable: receipt.hookExecutable,
        args: receipt.hookArgs,
        entryPath: receipt.vendorEntryPath,
        vendorRoot: receipt.vendorRoot,
        expectedFingerprint: receipt.vendorEntryFingerprint,
      }
      const selfTest = runHookSelfTest(target, cwd)
      if (selfTest.ok) {
        console.log(`✔ Hook self-test passed (${selfTest.elapsedMs}ms)`)
        return true
      }
      console.error('')
      console.error('⚠ WARNING: the installed hook command did not run successfully.')
      if (selfTest.trustError) console.error(`  ${selfTest.trustError}`)
      if (selfTest.spawnError) console.error(`  Spawn error: ${selfTest.spawnError}`)
      console.error('')
      return false
    })()

    console.log('')
    const codex = result.codexVersion ? `Codex ${result.codexVersion}` : 'Codex (its version could not be read, or it is a pre-release)'
    if (result.onFailure) {
      console.log(`✔ If the hook fails or takes longer than ${CODEX_HOOK_TIMEOUT} seconds, the operation is blocked (onFailure: "block", ${codex}).`)
    } else {
      console.log(`⚠ onFailure: "block" was not written for ${codex}: it needs Codex ${CODEX_MIN_ON_FAILURE} or later.`)
      console.log('  On macOS and Linux an operation is still blocked when the hook cannot start or crashes, but not when it takes too long.')
      console.log('  Update Codex, then run codex-init again.')
    }
    console.log('')
    if (statusOf('codex') !== 'GA') console.log('Codex support is Preview: whether Codex honours a block depends on its version and your OS.')
    console.log(`Measured with ${CODEX_MEASURED}: Bash commands, file writes and MCP calls are blocked. Codex 0.144.6 on Windows ran Bash commands although the hook said no. Other versions and systems are not measured.`)
    console.log(
      summaryIsOn(cwd)
        ? 'There are three hooks: one before an operation, one after a command, which hides keys and passwords in its output from the AI, and one at the end of a reply, which tells you what was stopped and hidden.'
        : 'There are two hooks: one before an operation, and one after a command, which hides keys and passwords in its output from the AI.',
    )
    console.log(`${CODEX_FILE} holds a path of THIS machine. Do not commit it.`)

    if (selfTestOk) {
      const config = loadConfig()
      // Queued only: an init command uses no network. It goes out with the next reported operation.
      await recordLifecycleMilestone(result.velarDir, 'init_success', { tenantId: config?.orgId, projectName: path.basename(cwd) })
    }

    // The last thing on the screen, and the only thing to do. Codex is asked only about a hook that has not just been written.
    const next = await codexLeftToDo(cwd, result, language)
    if (next) console.log(next)
    return selfTestOk ? 0 : 1
  } catch (err) {
    console.error(`✖ velar codex-init failed: ${err instanceof Error ? err.message : String(err)}`)
    return 1
  }
}
