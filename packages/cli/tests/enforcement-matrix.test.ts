import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { renderEnforcementMatrix } from '../src/docs/enforcement-matrix'
import { CURSOR_ENFORCEMENT } from '../src/adapters/cursor-enforcement'
import { CURSOR_CONTRACT_CASES } from '../src/cursor-verify'
import { getAdapterCapability } from '@usevelar/shared'

const REPO_ROOT = path.resolve(__dirname, '../../..')
const MATRIX_PATH = path.join(REPO_ROOT, 'docs/ENFORCEMENT_MATRIX.md')

/**
 * The public mirror carries packages/ only, so it has no matrix file to
 * compare. Decided by what marks the monorepo, NOT by whether the matrix file
 * exists: if that file is deleted or moved in the monorepo, the test must fail.
 */
const IN_MONOREPO = ['apps/web', 'packages/PUBLISHING.md'].some((p) => fs.existsSync(path.join(REPO_ROOT, p)))

describe('docs/ENFORCEMENT_MATRIX.md', () => {
  it.runIf(IN_MONOREPO)('matches the generator output (run gen:enforcement-matrix after changing the sources)', () => {
    expect(fs.readFileSync(MATRIX_PATH, 'utf8').replace(/\r\n/g, '\n')).toBe(renderEnforcementMatrix())
  })

  it('says where the Codex denies were measured, consistent with the manifest', () => {
    const measured = getAdapterCapability('codex').measuredOn!
    expect(renderEnforcementMatrix()).toContain(`実測した環境は ${measured} だけ`)
    expect(renderEnforcementMatrix()).toMatch(/0\.144\.6（Windows.*未測定/)
    expect(getAdapterCapability('codex').hostEnforcement.bash).toBe('block')
    expect(getAdapterCapability('codex').hostEnforcement.file_write).toBe('block')
  })
})

describe('Cursor enforcement claims are backed by velar verify cases', () => {
  const denyCases = new Set(CURSOR_CONTRACT_CASES.filter((c) => c.expect === 'deny').map((c) => c.id))
  for (const [action, row] of Object.entries(CURSOR_ENFORCEMENT)) {
    for (const [surface, cell] of Object.entries(row)) {
      if (cell.level !== 'block') continue
      it(`${action} / ${surface} = 止められる cites existing deny cases`, () => {
        expect(cell.verifyCases.length).toBeGreaterThan(0)
        for (const id of cell.verifyCases) expect(denyCases.has(id)).toBe(true)
      })
    }
  }

  it('cloud and enterprise are never claimed as 止められる', () => {
    for (const row of Object.values(CURSOR_ENFORCEMENT)) {
      expect(row.cloud.level).toBe('unsupported')
      expect(row.enterprise.level).toBe('unsupported')
    }
  })

  it('the public manifest still lists Cursor as Planned (no public claim before a live verify)', () => {
    expect(getAdapterCapability('cursor').status).toBe('Planned')
  })
})
