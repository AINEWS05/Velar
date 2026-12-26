import fs from 'node:fs'
import path from 'node:path'
import { CLI_PACKAGE, LEGACY_CLI_PACKAGE, LEGACY_VENDORED_CLI_ENTRY_RE, UPGRADE_COMMAND } from './package-name'

/**
 * Moving from the old package name (`@velar-dev/cli`, ≤ 0.4.7) to the new one
 * (`@usevelar/cli`, 0.5.0+). See package-name.ts.
 *
 * Every hook file Velar writes is read here as text, only to look for the old
 * vendored path. Nothing is changed: `init` / `codex-init` / `cursor-init`
 * already recognise and rewrite their own hook of either name, and
 * `uninstall` removes it.
 */

/** Project files that can hold a Velar hook command, relative to the project root. */
export const HOOK_FILES = ['.claude/settings.local.json', '.claude/settings.json', '.codex/hooks.json', '.cursor/hooks.json'] as const // .github/copilot and .grok came with 0.6.0

/** The project's hook files that still run the old package. */
export function findLegacyHookFiles(cwd: string): string[] {
  const out: string[] = []
  for (const rel of HOOK_FILES) {
    let text: string
    try {
      text = fs.readFileSync(path.join(cwd, ...rel.split('/')), 'utf8')
    } catch {
      continue
    }
    if (LEGACY_VENDORED_CLI_ENTRY_RE.test(text)) out.push(rel)
  }
  return out
}

/** Vendored copies of the old package under ~/.velar/vendor (left in place; other projects may still run them). */
export function findLegacyVendorDirs(vendorBaseDir: string): string[] {
  let names: string[]
  try {
    names = fs.readdirSync(vendorBaseDir)
  } catch {
    return []
  }
  return names
    .filter((n) => fs.existsSync(path.join(vendorBaseDir, n, 'node_modules', ...LEGACY_CLI_PACKAGE.split('/'), 'package.json')))
    .map((n) => path.join(vendorBaseDir, n))
}

export interface LegacyCheck {
  id: 'legacy-package'
  level: 'pass' | 'warn'
  message: string
}

/**
 * doctor: warn while any hook in this project still runs @velar-dev/cli —
 * that package will never get another update, security fixes included.
 * Old vendored copies alone are only mentioned (a pass): another project
 * may still use them, so Velar never deletes them.
 */
export function legacyPackageChecks(cwd: string, vendorBaseDir: string): LegacyCheck[] {
  const files = findLegacyHookFiles(cwd)
  const dirs = findLegacyVendorDirs(vendorBaseDir)
  const dirNote =
    dirs.length > 0
      ? ` Old copies of ${LEGACY_CLI_PACKAGE} remain in ${vendorBaseDir} (${dirs.map((d) => path.basename(d)).join(', ')}); once no project uses them, you can delete those folders.`
      : ''
  if (files.length > 0) {
    return [
      {
        id: 'legacy-package',
        level: 'warn',
        message:
          `This project's hook (${files.join(', ')}) still runs the old package ${LEGACY_CLI_PACKAGE}. ` +
          `Velar is now published as ${CLI_PACKAGE}; ${LEGACY_CLI_PACKAGE} will not get any more updates, including security fixes. ` +
          `Run \`${UPGRADE_COMMAND}\` in this project to switch (\`npx ${CLI_PACKAGE}@latest codex-init\` / \`cursor-init\` for Codex / Cursor).` +
          dirNote +
          ` / このプロジェクトのフックは旧パッケージ ${LEGACY_CLI_PACKAGE} を使っています。今後の更新（セキュリティ修正を含む）は ${CLI_PACKAGE} だけに出ます。このプロジェクトで \`${UPGRADE_COMMAND}\` を実行して切り替えてください。`,
      },
    ]
  }
  if (dirs.length > 0) {
    return [{ id: 'legacy-package', level: 'pass', message: `This project's hooks use ${CLI_PACKAGE}.` + dirNote }]
  }
  return []
}

/** init: one line when this run replaced a hook of the old package. */
export function legacyReplacedNotice(before: string[], cwd: string): string | null {
  if (before.length === 0) return null
  const still = new Set(findLegacyHookFiles(cwd))
  const replaced = before.filter((f) => !still.has(f))
  if (replaced.length === 0) return null
  return `✔ Replaced the hook from the old package ${LEGACY_CLI_PACKAGE} with ${CLI_PACKAGE} in ${replaced.join(', ')} (Velar was renamed; ${LEGACY_CLI_PACKAGE} gets no more updates).`
}
