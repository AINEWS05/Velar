import path from 'node:path'
import { CODEX_MEASURED } from '@usevelar/shared'
import { CODEX_HOOK_TIMEOUT, runCodexInit } from '../codex-hooks-merge'
import { CODEX_MIN_ON_FAILURE } from '../codex-version'
import { findLegacyHookFiles, legacyReplacedNotice } from '../legacy-package'
import { runHookSelfTest, type HookSelfTestTarget } from '../hook-selftest'
import { readInstallReceipt, CODEX_RECEIPT_FILE_NAME } from '../install-receipt'
import { loadConfig } from '../config'
import { setUpLanguage } from '../language'
import { recordLifecycleMilestone } from '../lifecycle'

/**
 * `velar codex-init` — installs the Velar PreToolUse hook into
 * `.codex/hooks.json` for Codex CLI. Kept as its own command (not folded
 * into `velar init`) because Codex support is Preview-status: whether Codex
 * honours a deny depends on its version and the OS, and only some of those
 * are measured (packages/shared/src/capability-manifest.ts,
 * docs/design/codex-hook-verification.md). This command's own output says
 * so explicitly rather than implying parity with the Claude Code adapter.
 *
 * Self-test scope is narrower than `velar init`'s: only the benign
 * allow-case self-test runs here (proves the hook process spawns and
 * exits 0 for the process). There is no Codex-shaped critical-block
 * self-test wired up yet — `velar test` remains Claude-only. `velar doctor`
 * reports the Codex version, onFailure and whether Codex trusts the hook.
 *
 * IMPORTANT: writing hooks.json alone does not make Codex trust and run
 * the hook. Codex skips a hook that is new or was changed in any way until a
 * person reviews it (`/hooks`) or passes `--dangerously-bypass-hook-trust` —
 * this command cannot grant that trust itself, and says so again on every
 * change.
 */
export async function codexInitCommand(cwd: string = process.cwd(), argv: string[] = []): Promise<number> {
  if (!setUpLanguage(argv)) return 1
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
    console.log('IMPORTANT — Codex support is Preview. Whether Codex honours a block depends on its version and your OS:')
    console.log(`  - Measured (${CODEX_MEASURED}): Bash commands, file writes and MCP calls are blocked.`)
    console.log('  - Codex 0.179.0 on Linux (WSL2) gave the same result, 2026-12-25.')
    console.log('  - Codex 0.144.6 on Windows ran Bash commands although the hook said no.')
    console.log('  - Every other version and OS, newer Codex on Windows included: not measured.')
    console.log('')
    console.log(
      result.alreadyInstalled
        ? 'Codex runs this hook only after you have reviewed it. `velar doctor` shows whether you have.'
        : `⚠ Codex SKIPS this hook until you review it${result.upgraded ? ' again, because it was changed' : ''}: start \`codex\` in this project, open /hooks and trust it.`,
    )
    console.log('  `codex exec` does not ask; without that review it runs commands unchecked. --dangerously-bypass-hook-trust')
    console.log('  runs hooks without the review, if you already vet hook sources in another way.')
    console.log('  In a folder that Codex does not trust, it loads no hook of the project: start `codex` here once and trust the folder.')

    if (selfTestOk) {
      const config = loadConfig()
      // Queued only: an init command uses no network. It goes out with the next reported operation.
      await recordLifecycleMilestone(result.velarDir, 'init_success', { tenantId: config?.orgId, projectName: path.basename(cwd) })
    }

    return selfTestOk ? 0 : 1
  } catch (err) {
    console.error(`✖ velar codex-init failed: ${err instanceof Error ? err.message : String(err)}`)
    return 1
  }
}
