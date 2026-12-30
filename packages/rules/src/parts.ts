import type * as All from './all-parts'
import { partsForTests } from './powershell-lazy'

/**
 * Parts that few commands need, loaded on first use (2026-12-29), like
 * on-demand.ts: together they took longer to load than a command takes to
 * judge. Whoever asks for one first looks whether it can say anything at all.
 */
type Parts = typeof All
const loaded: Partial<Parts> = {}
const given = <K extends keyof Parts>(name: K): Parts[K] | undefined => partsForTests()?.[name]

/* eslint-disable @typescript-eslint/no-require-imports */
export const databaseTools = () => (loaded.databaseTools ??= given('databaseTools') ?? (require('./database-tools') as Parts['databaseTools']))
export const fixedStarts = () => (loaded.fixedStarts ??= given('fixedStarts') ?? (require('./fixed-starts') as Parts['fixedStarts']))
export const harmlessCalls = () => (loaded.harmlessCalls ??= given('harmlessCalls') ?? (require('./harmless-calls') as Parts['harmlessCalls']))
export const hostedApi = () => (loaded.hostedApi ??= given('hostedApi') ?? (require('./hosted-api') as Parts['hostedApi']))
export const lostWork = () => (loaded.lostWork ??= given('lostWork') ?? (require('./lost-work') as Parts['lostWork']))
export const nodeReach = () => (loaded.nodeReach ??= given('nodeReach') ?? (require('./node-reach') as Parts['nodeReach']))
export const onTheLine = () => (loaded.onTheLine ??= given('onTheLine') ?? (require('./on-the-line') as Parts['onTheLine']))
export const perlText = () => (loaded.perlText ??= given('perlText') ?? (require('./perl-text') as Parts['perlText']))
export const plainLine = () => (loaded.plainLine ??= given('plainLine') ?? (require('./plain-line') as Parts['plainLine']))
export const pythonReach = () => (loaded.pythonReach ??= given('pythonReach') ?? (require('./python-reach') as Parts['pythonReach']))
export const releaseTools = () => (loaded.releaseTools ??= given('releaseTools') ?? (require('./release-tools') as Parts['releaseTools']))
export const sentKeys = () => (loaded.sentKeys ??= given('sentKeys') ?? (require('./sent-keys') as Parts['sentKeys']))
export const shownSecrets = () => (loaded.shownSecrets ??= given('shownSecrets') ?? (require('./shown-secrets') as Parts['shownSecrets']))
export const spawnText = () => (loaded.spawnText ??= given('spawnText') ?? (require('./spawn-text') as Parts['spawnText']))
export const sqlText = () => (loaded.sqlText ??= given('sqlText') ?? (require('./sql-text') as Parts['sqlText']))
export const toolTable = () => (loaded.toolTable ??= given('toolTable') ?? (require('./tool-table') as Parts['toolTable']))
export const wrapped = () => (loaded.wrapped ??= given('wrapped') ?? (require('./wrapped') as Parts['wrapped']))
export const writtenScript = () => (loaded.writtenScript ??= given('writtenScript') ?? (require('./written-script') as Parts['writtenScript']))
