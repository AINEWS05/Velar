import type * as AllParts from './all-parts'
import type * as PowerShellModule from './powershell-analysis'

/**
 * The PowerShell analyzer is loaded on first use only (2026-12-03): a hook
 * process judges one command, and most commands are bash — loading the
 * ~1,200-line analyzer up front cost every hook call its load time.
 * Called only when a command is judged as PowerShell (shellDialect
 * 'powershell' / 'auto', or a nested `pwsh -c` / `powershell` inside bash).
 */
let loaded: typeof PowerShellModule | undefined

export function powerShellModule(): typeof PowerShellModule {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  loaded ??= require('./powershell-analysis') as typeof PowerShellModule
  return loaded
}

/**
 * Tests only: vitest runs the TypeScript sources, where a plain `require`
 * cannot load a .ts file, so the test setup (tests/setup-powershell.ts)
 * hands the module over up front. The built package (dist) never calls this.
 */
export function providePowerShellModule(mod: typeof PowerShellModule): void {
  loaded = mod
  parts = mod.allParts
}

/** The parts of parts.ts, handed over with the analyzer. */
let parts: typeof AllParts | undefined
export const partsForTests = (): typeof AllParts | undefined => parts
