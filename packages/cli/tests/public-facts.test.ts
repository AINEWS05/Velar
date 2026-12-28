/**
 * What the public texts say about support, the number of rules and the version
 * must be what the code says (2026-12-25). The support table of the CLI README
 * is generated (support-table.test.ts); everything else is prose that a person
 * wrote, in several places, and it has drifted before.
 *
 * The site (apps/web) and the source of the public README (public-mirror) are
 * only in the development repository. In the public one the README and docs/ of
 * the root are checked instead.
 */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, it, expect } from 'vitest'
import { CAPABILITY_MANIFEST, type AdapterCapability } from '@usevelar/shared'
import { RULES } from '@usevelar/rules'

const ROOT = path.join(__dirname, '..', '..', '..')
const PACKAGES = ['shared', 'rules', 'cli'] as const
const isMonorepo = fs.existsSync(path.join(ROOT, 'public-mirror'))
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
const json = (f: string) => JSON.parse(read(f)) as { version: string; description: string }

const PUBLIC = isMonorepo ? 'public-mirror/' : ''
const README = [`${PUBLIC}README.md`, `${PUBLIC}README.ja.md`]
/** What the README leaves out (2026-12-26). The numbers that were measured are in `measured`. */
const DOCS = ['what-it-stops', 'measured', 'data', 'limits', 'moving'].flatMap((d) => [`${PUBLIC}docs/${d}.md`, `${PUBLIC}docs/${d}.ja.md`])
const MEASURED = DOCS.filter((f) => f.includes('/measured.'))
const LIMITS = DOCS.filter((f) => f.includes('/limits.'))
const SITE = isMonorepo ? ['', 'en/', 'about/', 'beta/', 'pricing/', 'security/', 'trust/'].map((p) => `apps/web/app/${p}page.tsx`) : []
const TEXTS = [...PACKAGES.flatMap((p) => [`packages/${p}/README.md`, `packages/${p}/package.json`]), ...README, ...DOCS, ...SITE]

type Texts = Record<string, string>
const texts: Texts = Object.fromEntries(TEXTS.map((f) => [f, f.endsWith('package.json') ? json(f).description : read(f)]))
const pick = (fromSite: boolean): Texts => Object.fromEntries(Object.entries(texts).filter(([f]) => SITE.includes(f) === fromSite))

// ── support ─────────────────────────────────────────────────────────────────

const NAMES: Record<AdapterCapability['id'], RegExp> = {
  'claude-code': /Claude Code/,
  codex: /Codex/,
  copilot: /Copilot CLI/,
  // The terminal version. The window was called Cursor, and its row still says so.
  'grok-build': /Grok Build(?!\s?(?:Agents Window|の?画面版|[(（,] ?(?:formerly|旧|called)))/,
  cursor: /Agents Window|画面版|(?:formerly |called |旧 ?)Cursor/,
}
const STATED: Array<[AdapterCapability['status'], RegExp]> = [
  ['Preview', /\bpreview\b|プレビュー/i],
  ['Planned', /\bplanned\b|準備中|計画中/i],
  ['GA', /(?<!not |un)\bsupported\b(?! yet)|(?:に|を)対応(?:しています|済み)|\| 対応 \||対応ツールは/i],
]

/** The parts of a text that say one thing: a sentence, a row of a table, an item of a list. */
const statements = (text: string) => text.split(/\n|。|;|、(?=Codex|Copilot|Grok)|(?<=[a-z)*]{2})[.:] (?=[A-Z*])/)

/** `file: statement` for everything that says something else about an agent than the manifest. */
function wrongSupport(all: Texts, manifest: readonly AdapterCapability[]): string[] {
  const out: string[] = []
  for (const [file, text] of Object.entries(all)) {
    for (const s of statements(text)) {
      const about = manifest.filter((a) => NAMES[a.id].test(s))
      const said = STATED.filter(([, re]) => re.test(s)).map(([status]) => status)
      if (about.length !== 1 || said.length !== 1) continue
      if (said[0] !== about[0].status) out.push(`${file}: says ${said[0]}, the manifest says ${about[0].status}: ${s.trim().slice(0, 140)}`)
    }
  }
  return out
}

/** How many statements about an agent were understood: 0 would mean that the check looks at nothing. */
const understood = (text: string, a: AdapterCapability) => statements(text).filter((s) => NAMES[a.id].test(s) && STATED.some(([status, re]) => status === a.status && re.test(s))).length

/**
 * What the site says otherwise. The site belongs to another branch while 0.7.0
 * is made, and shows what is published, so its copy of the manifest was left
 * alone (docs/plan/vendors-progress.md). When the site has the new manifest,
 * the test below fails until this list is empty. Until then the pages of the
 * site are held against the copy of the site.
 */
const SITE_BEHIND: string[] = ['codex', 'copilot', 'grok-build']
const siteManifest = async () => ((await import(/* @vite-ignore */ pathToFileURL(path.join(ROOT, 'apps/web/lib/velar-api/capability-manifest.ts')).href)) as { CAPABILITY_MANIFEST: readonly AdapterCapability[] }).CAPABILITY_MANIFEST

describe('support', () => {
  it('is stated as in the capability manifest', () => {
    expect(wrongSupport(pick(false), CAPABILITY_MANIFEST)).toEqual([])
  })

  it.skipIf(!isMonorepo)('is stated on the pages of the site as in its copy of the manifest', async () => {
    expect(wrongSupport(pick(true), await siteManifest())).toEqual([])
  })

  it('is stated for every agent in the public README, the list of limits and the npm description', () => {
    for (const f of [...README, ...LIMITS, 'packages/cli/package.json']) {
      for (const a of CAPABILITY_MANIFEST) {
        if (f.endsWith('package.json') && a.status === 'GA') expect(texts[f], f).toMatch(NAMES[a.id])
        else expect(understood(texts[f], a), `${f}: ${a.displayName}`).toBeGreaterThan(0)
      }
    }
  })

  it.each(CAPABILITY_MANIFEST.map((a) => a.id))('a change of the manifest is noticed: %s', (id) => {
    const changed = CAPABILITY_MANIFEST.map((a) => (a.id === id ? { ...a, status: a.status === 'Planned' ? ('Preview' as const) : ('Planned' as const) } : a))
    const files = new Set(wrongSupport(texts, changed).map((x) => x.split(':')[0]))
    for (const f of [...README, ...LIMITS]) expect(files, f).toContain(f)
  })

  it.skipIf(!isMonorepo)('is the same on the site, but for what is known to be behind', async () => {
    const site = await siteManifest()
    const entry = (all: readonly AdapterCapability[], id: string) => JSON.stringify(all.find((a) => a.id === id))
    const ids = new Set([...CAPABILITY_MANIFEST, ...site].map((a) => a.id))
    expect([...ids].filter((id) => entry(site, id) !== entry(CAPABILITY_MANIFEST, id)).sort()).toEqual(SITE_BEHIND)
  })
})

// ── rules ───────────────────────────────────────────────────────────────────

const COUNT = RULES.filter((r) => r.id !== 'default-allow').length
/** `71 rules`, `71-rule catalog`, `Rules (71)`, `#rules-71`, `71 個のルール`. Smaller numbers are parts of the list. */
const COUNT_RES = [/\b(\d+)(?: detection)?[ -]rules?\b/gi, /\brules? \((\d+)\)/gi, /#rules-(\d+)/gi, /(\d+) ?(?:個|本|件|つ)?の?ルール/g]
const PART_OF_THE_LIST = 45

function wrongCount(all: Texts, count: number): string[] {
  return Object.entries(all).flatMap(([file, text]) =>
    COUNT_RES.flatMap((re) => [...text.matchAll(re)].filter((m) => (Number(m[1]) >= PART_OF_THE_LIST || m[0].startsWith('#')) && Number(m[1]) !== count).map((m) => `${file}: "${m[0]}", there are ${count}`)),
  )
}

describe('number of rules', () => {
  it('is the number in the code', () => {
    expect(wrongCount(texts, COUNT)).toEqual([])
  })

  it('a new rule is noticed in each README', () => {
    const files = new Set(wrongCount(texts, COUNT + 1).map((x) => x.split(':')[0]))
    for (const f of [...README, 'packages/cli/README.md', 'packages/rules/README.md']) expect(files, f).toContain(f)
  })

  it.skipIf(!isMonorepo)('is the same on the site, rule by rule', async () => {
    const site = (await import(/* @vite-ignore */ pathToFileURL(path.join(ROOT, 'apps/web/lib/rules-catalog-reference.ts')).href)) as { RULES_CATALOG_REFERENCE: Array<{ id: string; riskLevel: string }>; TOTAL_RULES_COUNT: number }
    const line = (r: { id: string; riskLevel: string }) => `${r.id} ${r.riskLevel}`
    expect(site.RULES_CATALOG_REFERENCE.map(line).sort()).toEqual(RULES.filter((r) => r.id !== 'default-allow').map(line).sort())
    expect(site.TOTAL_RULES_COUNT).toBe(COUNT)
  })
})

// ── version ─────────────────────────────────────────────────────────────────

const VERSION = json('packages/cli/package.json').version
const plain = (v: string) => v.split('-')[0]
/** Released versions of a CHANGELOG, newest first. `## Unreleased` may stand above them. */
const released = (p: string) => [...read(`packages/${p}/CHANGELOG.md`).matchAll(/^## (.+)$/gm)].map((m) => m[1].trim()).filter((v) => !/^\[?unreleased\]?$/i.test(v))
const older = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true }) < 0

describe('version', () => {
  it('is one version for the three packages, and the newest entry of each CHANGELOG', () => {
    for (const p of PACKAGES) {
      expect(json(`packages/${p}/package.json`).version, p).toBe(VERSION)
      expect(released(p)[0]?.match(/^\[?v?(\d+\.\d+\.\d+)/)?.[1], `packages/${p}/CHANGELOG.md`).toBe(plain(VERSION))
    }
  })

  it('is the version that the public numbers were measured with', () => {
    const measured = [/^Velar (\d+\.\d+\.\d+)[^.\n]*, \d{4}-\d{2}-\d{2}/m, /^(?:公開前の )?Velar (\d+\.\d+\.\d+)[^.\n]*\d{4}-\d{2}-\d{2}/m]
    for (const f of MEASURED) expect(measured.map((re) => re.exec(texts[f])?.[1]).find(Boolean), f).toBe(plain(VERSION))
  })

  it('no text names a version that does not exist yet', () => {
    const known = new Set([plain(VERSION), ...PACKAGES.flatMap(released).map((v) => /\d+\.\d+\.\d+/.exec(v)?.[0] ?? '')])
    const named = (f: string) => [...texts[f].matchAll(/(?:@usevelar\/\w+|Velar|(?<!Copilot |Codex )CLI)[ @]v?(\d+\.\d+\.\d+)/g)].map((m) => m[1])
    for (const f of TEXTS) expect(named(f).filter((v) => !known.has(v) && !older(v, '0.5.0')), f).toEqual([])
  })
})
