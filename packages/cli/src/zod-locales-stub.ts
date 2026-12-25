import fs from 'node:fs'
import path from 'node:path'
import Module from 'node:module'

/**
 * Keep zod from loading its ~40 translated error-message bundles (2026-12-03).
 *
 * `require('zod')` evaluates `exports.locales = require('../locales/index.cjs')`
 * (zod 4, v4/classic/external.cjs), which loads every language — about 50ms
 * of a hook call measured on Windows. Velar never uses `z.locales`; zod's
 * default English messages come from `locales/en.cjs`, which is loaded
 * separately and is NOT affected.
 *
 * We register an empty module under that one file's path in the require
 * cache before zod is loaded. If zod moves the file (another version), the
 * path does not exist and nothing is registered: zod then just loads it as
 * before — slower, never different validation.
 */
export function stubZodLocales(): boolean {
  try {
    const req = Module.createRequire(__filename)
    const sharedEntry = req.resolve('@usevelar/shared')
    const zodPkg = Module.createRequire(sharedEntry).resolve('zod/package.json')
    const target = path.join(path.dirname(zodPkg), 'v4', 'locales', 'index.cjs')
    if (!fs.existsSync(target)) return false
    const real = fs.realpathSync(target)
    for (const file of new Set([target, real])) {
      if (req.cache[file]) continue
      const stub = new Module(file)
      stub.filename = file
      stub.loaded = true
      stub.exports = {}
      req.cache[file] = stub
    }
    return true
  } catch {
    return false
  }
}
