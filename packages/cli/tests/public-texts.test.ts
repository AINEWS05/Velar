/**
 * The README and the other texts of the public repository state numbers (rules,
 * commands in the test list) and link into the packages. Their source lives
 * next to the packages in the development repository only; in the public
 * repository there is nothing to check here.
 */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, it, expect } from 'vitest'
import * as rules from '@usevelar/rules'

const CHECK = path.join(__dirname, '..', '..', '..', 'public-mirror', '_notes', 'check.mjs')

describe('texts of the public repository', () => {
  it.skipIf(!fs.existsSync(CHECK))('match the code', async () => {
    const { findProblems } = await import(/* @vite-ignore */ pathToFileURL(CHECK).href)
    expect(findProblems(rules)).toEqual([])
  })
})
