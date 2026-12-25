import fs from 'node:fs'
import path from 'node:path'
import { globMatcher } from './glob-match'

/**
 * Wildcard expansion inside the working folder, at hook time (2026-12-01).
 *
 * `cat .e*` names no file in its text; bash (and PowerShell's -Path)
 * expand it just before running. Velar does the same expansion — read-only
 * directory listings, never following the pattern outside `cwd` — so the
 * rules see `cat .env .env.example`. Bash rules: `*`/`?`/`[…]` within one
 * path segment; a segment pattern that does not start with `.` does not
 * match dot-files. Absolute paths, `~`, `..` and patterns with an unresolved
 * variable are not expanded (returns null; bash's own no-match behaviour
 * keeps the word as written). At most MAX_MATCHES results.
 */
const MAX_MATCHES = 200

export function makeGlobExpander(cwd: string | undefined): ((pattern: string) => string[] | null) | undefined {
  if (!cwd) return undefined
  let root: string
  try {
    root = fs.realpathSync(cwd)
  } catch {
    return undefined
  }
  return (pattern: string) => {
    const p = pattern.replace(/\\/g, '/')
    if (p.startsWith('/') || p.startsWith('~') || /^[A-Za-z]:/.test(p) || p.includes('\u0001') || p.includes('$')) return null
    const segs = p.split('/').filter((s) => s !== '')
    if (segs.some((s) => s === '..')) return null
    const lead = p.startsWith('./') ? './' : ''
    let current: string[] = ['']
    for (const seg of segs) {
      const next: string[] = []
      if (seg === '.') {
        current = current.map((c) => c)
        continue
      }
      const wild = /[*?[]/.test(seg)
      for (const base of current) {
        const dir = path.join(root, base)
        if (!wild) {
          if (fs.existsSync(path.join(dir, seg))) next.push(base ? base + '/' + seg : seg)
          continue
        }
        let names: string[]
        try {
          names = fs.readdirSync(dir)
        } catch {
          continue
        }
        const re = globMatcher(seg, { slashSensitive: true })
        for (const n of names.sort()) {
          if (n.startsWith('.') && !seg.startsWith('.')) continue
          if (re.test(n)) next.push(base ? base + '/' + n : n)
          if (next.length >= MAX_MATCHES) break
        }
      }
      current = next
      if (current.length === 0) return null
    }
    return current.slice(0, MAX_MATCHES).map((c) => lead + c)
  }
}
