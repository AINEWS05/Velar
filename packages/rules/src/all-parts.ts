/**
 * Every part that parts.ts loads on first use, for the tests: they run these
 * sources, where a plain `require` cannot load a .ts file. They get this list
 * together with the PowerShell analyzer (tests/setup-powershell.ts, also the
 * one of the CLI). A judgement does not read it.
 */
export * as databaseTools from './database-tools'
export * as fixedStarts from './fixed-starts'
export * as harmlessCalls from './harmless-calls'
export * as hostedApi from './hosted-api'
export * as lostWork from './lost-work'
export * as nodeReach from './node-reach'
export * as onTheLine from './on-the-line'
export * as perlText from './perl-text'
export * as plainLine from './plain-line'
export * as pythonReach from './python-reach'
export * as releaseTools from './release-tools'
export * as sentKeys from './sent-keys'
export * as shownSecrets from './shown-secrets'
export * as spawnText from './spawn-text'
export * as sqlText from './sql-text'
export * as toolTable from './tool-table'
export * as wrapped from './wrapped'
export * as writtenScript from './written-script'
