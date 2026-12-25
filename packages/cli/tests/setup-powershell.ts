// vitest setup: @usevelar/rules is aliased to its TypeScript sources here,
// where its lazy `require` of the PowerShell analyzer cannot load a .ts file.
// Import through the same alias the code under test uses, so it is the same
// module instance (see rules/src/powershell-lazy.ts).
import { providePowerShellModule } from '@usevelar/rules'
import * as powerShellAnalysis from '../../rules/src/powershell-analysis'

providePowerShellModule(powerShellAnalysis)
