import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fingerprintFile, hashVendoredTree } from '../../src/vendor'

/**
 * A copy of "Velar" in `~/.velar/vendor`, the only folder that a hook is started
 * from (hook-trust.ts). The home is the one that setup-home.ts gave this test
 * file. `script`: what its entry point does.
 */
export function standInCopy(script = '// test stand-in\n', name = '9.9.9'): { vendorRoot: string; vendorEntryPath: string; vendorEntryFingerprint: string } {
  const vendorRoot = path.join(os.homedir(), '.velar', 'vendor', name)
  const entry = path.join(vendorRoot, 'node_modules', '@usevelar', 'cli', 'dist', 'index.js')
  fs.rmSync(vendorRoot, { recursive: true, force: true })
  fs.mkdirSync(path.dirname(entry), { recursive: true })
  fs.writeFileSync(entry, script)
  fs.writeFileSync(path.join(vendorRoot, '.velar-vendor-complete'), JSON.stringify({ contentHash: hashVendoredTree(vendorRoot) }))
  return { vendorRoot, vendorEntryPath: entry, vendorEntryFingerprint: fingerprintFile(entry) }
}
