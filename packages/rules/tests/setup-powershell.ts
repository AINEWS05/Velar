// vitest setup: see providePowerShellModule in src/powershell-lazy.ts.
import * as powerShellAnalysis from '../src/powershell-analysis'
import { providePowerShellModule } from '../src/powershell-lazy'

providePowerShellModule(powerShellAnalysis)

// The same for the parts in src/on-demand.ts.
import * as envWildcard from '../src/env-wildcard'
import * as hooksOff from '../src/hooks-off'
import * as policyFile from '../src/policy-file'
import { provideOnDemandModules } from '../src/on-demand'

provideOnDemandModules({ hooksOff, envWildcard, policyFile })
