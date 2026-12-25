#!/usr/bin/env node
// Regenerates <repo>/docs/ENFORCEMENT_MATRIX.md from the capability manifest
// and the Cursor enforcement data. Run after `pnpm --filter @usevelar/cli build`.
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { renderEnforcementMatrix } from '../dist/docs/enforcement-matrix.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const target = path.join(__dirname, '..', '..', '..', 'docs', 'ENFORCEMENT_MATRIX.md')
const next = renderEnforcementMatrix()
const current = existsSync(target) ? readFileSync(target, 'utf8') : ''
writeFileSync(target, next)
console.log(next === current ? 'ENFORCEMENT_MATRIX.md already up to date.' : 'ENFORCEMENT_MATRIX.md regenerated.')
