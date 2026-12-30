// vitest setup: @usevelar/rules is aliased to its TypeScript sources here,
// where its lazy `require` of the PowerShell analyzer cannot load a .ts file.
// Import through the same alias the code under test uses, so it is the same
// module instance (see rules/src/powershell-lazy.ts).
import { provideOnDemandModules, providePowerShellModule } from '@usevelar/rules'
import * as envWildcard from '../../rules/src/env-wildcard'
import * as hooksOff from '../../rules/src/hooks-off'
import * as policyFile from '../../rules/src/policy-file'
import * as powerShellAnalysis from '../../rules/src/powershell-analysis'

providePowerShellModule(powerShellAnalysis)
// The same for the parts in rules/src/on-demand.ts.
provideOnDemandModules({ hooksOff, envWildcard, policyFile })
