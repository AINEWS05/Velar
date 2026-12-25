/**
 * Shell wildcards as a test on names (2026-12-25).
 *
 * The pattern comes from the command being judged, so it may be written to
 * be slow. A pattern with many `*` is walked position by position instead of
 * being handed to the regular expression engine, whose time would grow
 * exponentially with their number.
 */

export interface NameTest {
  test(name: string): boolean
}

interface Step {
  /** One character, as a regular expression. */
  one: string
  /** Any number of them. */
  many?: boolean
  /** `**` and a slash: any number of folders. `one` is not used. */
  folders?: boolean
}

const MAX_STARS_FOR_REGEX = 4

function stepsOf(glob: string, slashSensitive: boolean): Step[] {
  const any = slashSensitive ? '[^/]' : '.'
  const steps: Step[] = []
  const many = (one: string) => {
    const last = steps[steps.length - 1]
    if (!(last?.many && last.one === one)) steps.push({ one, many: true })
  }
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]
    if (c === '*' && glob[i + 1] === '*') {
      if (glob[i + 2] === '/') {
        steps.push({ one: '', folders: true })
        i += 2
      } else {
        many('.')
        i += 1
      }
    } else if (c === '*') many(any)
    else if (c === '?') steps.push({ one: any })
    else if (c === '[') {
      const end = glob.indexOf(']', i + 2)
      const cls = end < 0 ? null : readClass(glob.slice(i + 1, end))
      steps.push({ one: cls ?? '\\[' })
      if (cls !== null) i = end
    } else if (c === '\\' && i + 1 < glob.length) steps.push({ one: glob[++i].replace(/[.*+?^${}()|[\]\\/]/, '\\$&') })
    else steps.push({ one: c.replace(/[.+^${}()|\]\\/]/, '\\$&') })
  }
  return steps
}

/** `[abc]`, `[!a-z]`. null = not a character class (`[post-id]`, the folder of a Next.js route): the bracket stands for itself. */
function readClass(body: string): string | null {
  const src = '[' + (/^[!^]/.test(body) ? '^' + body.slice(1) : body).replace(/\\/g, '\\\\') + ']'
  try {
    new RegExp(src)
    return src
  } catch {
    return null
  }
}

function walk(steps: Array<{ one: RegExp; many?: boolean; folders?: boolean }>, name: string): boolean {
  let at = new Set([0])
  for (const s of steps) {
    const next = new Set<number>()
    for (const p of at) {
      if (s.folders) {
        next.add(p)
        for (let q = p; q < name.length; q++) if (name[q] === '/') next.add(q + 1)
      } else if (s.many) {
        // Where another start has already been, the rest has been walked too.
        for (let q = p; !next.has(q); q++) {
          next.add(q)
          if (q >= name.length || !s.one.test(name[q])) break
        }
      } else if (p < name.length && s.one.test(name[p])) next.add(p + 1)
    }
    if (next.size === 0) return false
    at = next
  }
  return at.has(name.length)
}

export function globMatcher(glob: string, opts: { slashSensitive: boolean; caseInsensitive?: boolean }): NameTest {
  const steps = stepsOf(glob, opts.slashSensitive)
  const flags = opts.caseInsensitive ? 'i' : ''
  if (steps.filter((s) => s.many || s.folders).length <= MAX_STARS_FOR_REGEX) {
    return new RegExp('^' + steps.map((s) => (s.folders ? '(?:.*/)?' : s.one + (s.many ? '*' : ''))).join('') + '$', flags)
  }
  const compiled = steps.map((s) => ({ ...s, one: new RegExp('^' + s.one + '$', flags) }))
  return { test: (name) => walk(compiled, name) }
}

const MAX_PATTERN_LENGTH = 500
const MAX_QUANTIFIERS = 5

/** A regular expression from the command that could take very long, even on a short name: a repeated group, or many quantifiers. */
export function isSlowPattern(src: string): boolean {
  if (src.length > MAX_PATTERN_LENGTH) return true
  const bare = src.replace(/\\[\s\S]/g, 'x').replace(/\[[^\]]*\]/g, 'x').replace(/\(\?/g, '(')
  return /\)[*+{]/.test(bare) || (bare.match(/[*+?]|\{\d*,/g)?.length ?? 0) > MAX_QUANTIFIERS
}
