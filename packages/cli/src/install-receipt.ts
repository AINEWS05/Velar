import fs from 'node:fs'
import path from 'node:path'
import { addMark, isLineOfVelar, proveLaunch, signLaunch, type LaunchClaim, type LaunchProof } from './hook-trust'

/**
 * A record of exactly what `velar init` did to this project, so `velar
 * doctor`, `velar test`, and `velar uninstall` never have to re-derive or
 * guess it by re-parsing settings.local.json. Written to
 * .velar/install-receipt.json.
 *
 * It lies in the project, where a repository can bring one along. So nothing is
 * started because a receipt names it: see hook-trust.ts, and proveReceipt below.
 */
export interface InstallReceipt {
  schemaVersion: 1
  cliVersion: string
  installedAt: string
  /** Root of the vendored copy this install points at, e.g. ~/.velar/vendor/0.2.0 */
  vendorRoot: string
  /** Absolute path to the vendored entry point the hook invokes. */
  vendorEntryPath: string
  /** sha256 of vendorEntryPath's contents at install time — re-checked before every execution. */
  vendorEntryFingerprint: string
  /** The node executable path used to build the hook command. */
  hookExecutable: string
  /** Args passed to hookExecutable for direct (shell:false) invocation. */
  hookArgs: string[]
  /** The shell-quoted command string written into settings.local.json. */
  hookCommand: string
  /** Absolute path to the settings file the hook was written into. */
  settingsPath: string
  /** Absolute path to the .claude/settings.json.velar-backup-<ts> file, if one was made. */
  backupPath?: string
  /** Since when the hooks installed here note which calls they judged (judged-log.ts, 0.5.1+). Kept when `velar init` runs again; absent = written by an older version. */
  judgedLogSince?: string
  /** Since when the hook has been as it is now (0.7.0). What was recorded before does not show that this one runs: Codex skips a changed hook until it is trusted again. */
  hookSince?: string
  /** Signature of what the hook starts, with a key of this computer (hook-trust.ts, 0.8.1+). */
  mark?: string
}

const CLAUDE_RECEIPT_FILE_NAME = 'install-receipt.json'

function receiptPath(velarDir: string, fileName: string = CLAUDE_RECEIPT_FILE_NAME): string {
  return path.join(velarDir, fileName)
}

const claimOf = (r: InstallReceipt): LaunchClaim => ({ executable: r.hookExecutable, entryPath: r.vendorEntryPath, fingerprint: r.vendorEntryFingerprint, commands: [r.hookCommand], mark: r.mark })

export function writeInstallReceipt(velarDir: string, receipt: InstallReceipt, fileName?: string): string {
  const filePath = receiptPath(velarDir, fileName)
  const before = readInstallReceipt(velarDir, fileName)
  const judgedLogSince = before?.judgedLogSince ?? receipt.installedAt
  const hookSince = receipt.hookSince ?? (before?.hookCommand === receipt.hookCommand ? before.hookSince ?? before.installedAt : receipt.installedAt)
  fs.mkdirSync(velarDir, { recursive: true })
  fs.writeFileSync(filePath, JSON.stringify({ ...receipt, judgedLogSince, hookSince, mark: signLaunch(path.basename(filePath), claimOf(receipt)) }, null, 2) + '\n', 'utf8')
  return filePath
}

/** Returns null if no receipt exists or it's unreadable/malformed — callers must fall back gracefully. */
export function readInstallReceipt(velarDir: string, fileName?: string): InstallReceipt | null {
  const filePath = receiptPath(velarDir, fileName)
  if (!fs.existsSync(filePath)) return null
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'))
    if (parsed && typeof parsed === 'object' && parsed.schemaVersion === 1 && typeof parsed.vendorEntryPath === 'string') {
      return parsed as InstallReceipt
    }
    return null
  } catch {
    return null
  }
}

export function removeInstallReceipt(velarDir: string, fileName?: string): void {
  const filePath = receiptPath(velarDir, fileName)
  if (fs.existsSync(filePath)) fs.rmSync(filePath)
}

/** Codex's install receipt — same shape, own file (.velar/codex-install-receipt.json) so it never collides with the Claude Code receipt when both adapters are installed in the same project. */
export const CODEX_RECEIPT_FILE_NAME = 'codex-install-receipt.json'

/**
 * Is this receipt one that `velar init` wrote on this computer? Then with what to
 * start to try its hook out. The arguments in the receipt are not used.
 */
export function proveReceipt(velarDir: string, receipt: InstallReceipt, fileName?: string): LaunchProof {
  const file = receiptPath(velarDir, fileName)
  const hook = fileName === CODEX_RECEIPT_FILE_NAME ? 'codex-pre-tool-use' : 'pre-tool-use'
  return proveLaunch(path.basename(file), claimOf(receipt), {
    project: path.dirname(path.resolve(velarDir)),
    hook: [hook],
    isOwnLine: (line, executable, entryPath) => isLineOfVelar(line, executable, entryPath, hook),
    sign: (mark) => addMark(file, mark),
  })
}
