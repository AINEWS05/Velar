import type { Language } from './language'
import { plainText } from './plain-text'

export type VersionCheckFetchFn = (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; json: () => Promise<unknown> }>

export interface NpmVersionInfo {
  version: string
  /**
   * Present only when the latest published version's package.json declares
   * a `velar.securityAdvisory` field — a human-written note that THIS
   * version fixes something security-relevant. Read directly from the npm
   * registry response, so an OLD installed CLI (which has no idea what a
   * future version might fix) can still surface a stronger warning about
   * a newer release without needing to embed that knowledge in advance.
   */
  securityAdvisory: string | null
  /** What is new, from `velar.changes` of the same package.json (0.8.0): at most three lines for each language. */
  changes: Record<Language, string[]>
}

const REGISTRY_TIMEOUT_MS = 3000
export const MAX_CHANGES = 3
/** Characters. */
export const MAX_CHANGE_LENGTH = 120
const MAX_ADVISORY_LENGTH = 300
const VERSION_RE = /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:[-+][0-9A-Za-z.+-]{1,40})?$/

type Json = Record<string, unknown>
const isRecord = (v: unknown): v is Json => v !== null && typeof v === 'object' && !Array.isArray(v)

const lines = (value: unknown): string[] =>
  (Array.isArray(value) ? value.slice(0, 20) : [])
    .map((line) => plainText(line, MAX_CHANGE_LENGTH))
    .filter((line) => line !== '')
    .slice(0, MAX_CHANGES)

/** `{ "ja": ["…"], "en": ["…"] }`. A language that is missing gets the lines of the other one. */
function changesOf(value: unknown): Record<Language, string[]> {
  const v = isRecord(value) ? value : {}
  const [ja, en] = [lines(v.ja), lines(v.en)]
  return { ja: ja.length > 0 ? ja : en, en: en.length > 0 ? en : ja }
}

/**
 * Fetches `@usevelar/cli`'s latest published version, what is new in it and its
 * security advisory note from the public npm registry (`GET /<pkg>/latest`, no
 * auth needed). One request, only from `velar doctor`, never from a hook.
 * Never throws: network failure, timeout, or a malformed response all
 * resolve to `null` — a doctor check building on this must degrade to "could
 * not check for updates" rather than fail outright, since this is reporting
 * on an OPTIONAL, best-effort signal, not the core hook-integrity checks.
 *
 * What comes back is only shown, and only as plain text (plain-text.ts).
 */
export async function fetchLatestPublishedVersion(
  fetchImpl: VersionCheckFetchFn = fetch,
  packageName = '@usevelar/cli',
  timeoutMs = REGISTRY_TIMEOUT_MS,
): Promise<NpmVersionInfo | null> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  // For all of it: the answer itself can stop halfway. Up to 0.7.0 the limit ended nothing.
  const tooLate = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      resolve(null)
      controller.abort()
    }, timeoutMs)
  })
  const ask = async (): Promise<NpmVersionInfo | null> => {
    const res = await fetchImpl(`https://registry.npmjs.org/${packageName}/latest`, { signal: controller.signal })
    const json = res.ok ? await res.json() : null
    if (!isRecord(json) || typeof json.version !== 'string' || !VERSION_RE.test(json.version)) return null
    const velar = isRecord(json.velar) ? json.velar : {}
    return { version: json.version, securityAdvisory: plainText(velar.securityAdvisory, MAX_ADVISORY_LENGTH) || null, changes: changesOf(velar.changes) }
  }
  try {
    return await Promise.race([ask().catch(() => null), tooLate])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Plain `x.y.z` semver-shaped compare — true iff `a` is strictly older than
 * `b`. Deliberately simple (no prerelease/build-metadata handling): this
 * package's own release scheme never uses those, and a false negative here
 * only means a slightly-stale "update available" check, never a false
 * security claim.
 */
export function isOlderVersion(a: string, b: string): boolean {
  const partsA = a.split('.').map((n) => parseInt(n, 10) || 0)
  const partsB = b.split('.').map((n) => parseInt(n, 10) || 0)
  const len = Math.max(partsA.length, partsB.length)
  for (let i = 0; i < len; i++) {
    const na = partsA[i] ?? 0
    const nb = partsB[i] ?? 0
    if (na !== nb) return na < nb
  }
  return false
}
