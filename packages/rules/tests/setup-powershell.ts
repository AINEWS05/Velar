// vitest setup: see providePowerShellModule in src/powershell-lazy.ts.
import * as powerShellAnalysis from '../src/powershell-analysis'
import { providePowerShellModule } from '../src/powershell-lazy'

providePowerShellModule(powerShellAnalysis)
