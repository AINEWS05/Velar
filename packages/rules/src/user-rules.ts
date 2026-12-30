import os from 'node:os'
import type { NormalizedOperation } from '@usevelar/shared'
import { placeOf } from './ci-files'
import { globMatcher, type NameTest } from './glob-match'
import { RULES, type Rule } from './rules'
import { placesNamed, placesWritten } from './shell-places'

/**
 * Rules that a person adds in velar.yaml (2026-12-29). They become the same
 * `Rule` objects as those of Velar, so evaluate() treats them alike: a command is
 * judged as written and as the shell will see it (`"s3://prod-"b` is
 * `s3://prod-b`), on Windows as bash and as PowerShell, and without the texts
 * that are only data (a commit message, a search term).
 *
 * No regular expressions: one that is written badly can take minutes, and a hook
 * has seconds.
 *
 * Loaded only when a project has a velar.yaml. Reading that file, and who
 * confirmed what, is the business of packages/cli.
 */

/** An exception cannot name these: without them the others can be got around, or the plainest promise of Velar is gone. */
export const LOCKED_RULES: ReadonlySet<string> = new Set(['velar-self-protection', 'env-file-protection', 'shell-unresolvable', 'reverse-shell', 'env-dump-to-network', 'decode-and-execute'])

/** So that a rule of Velar can never be taken for one of these, nor the other way round. */
export const ADDED_ID_RE = /^user-[a-z0-9][a-z0-9-]{0,59}$/
export const isAddedRuleId = (id: unknown): boolean => typeof id === 'string' && id.startsWith('user-')

export const POLICY_TOOLS = ['bash', 'file_read', 'file_write', 'mcp'] as const
export type PolicyTool = (typeof POLICY_TOOLS)[number]

/** As it stands in velar.yaml. Of the conditions that are there each has to fit, and of the values of one condition any. */
export interface AddedRule {
  id: string
  risk: 'critical' | 'warn'
  reason: string
  /** Absent = every tool that the conditions can fit. */
  tool?: PolicyTool[]
  pathGlob?: string[]
  commandContains?: string[]
  mcpTool?: string[]
}

export function toolsOf(rule: Pick<AddedRule, 'tool' | 'pathGlob' | 'commandContains' | 'mcpTool'>): PolicyTool[] {
  if (rule.tool) return rule.tool
  if (rule.mcpTool) return ['mcp']
  return rule.commandContains ? ['bash'] : ['bash', 'file_read', 'file_write']
}

const slashes = (p: string) => p.replace(/\\/g, '/')
const literal = (p: string) => p.replace(/[*?[\]\\]/g, '\\$&')
const HOME_WORD_RE = /^(?:~|\$HOME|\$\{HOME\}|\$USERPROFILE|\$env:USERPROFILE)(?=\/|$)/i
/** `/etc/**`, `~/keys/**`, `C:/x`: also outside the project. */
const ABSOLUTE_RE = /^(?:\/|~(?:\/|$)|[A-Za-z]:\/)/

function pathTest(glob: string, root: string, home: string): NameTest {
  const g = slashes(glob).replace(/^\.\//, '')
  const absolute = ABSOLUTE_RE.test(g)
  const whole = absolute ? g.replace(/^~/, () => literal(home)) : g.replace(/\/$/, '')
  // A folder without a wildcard means what lies in it, too.
  const tests = [whole, ...(/[*?[]/.test(g) ? [] : [`${whole.replace(/\/$/, '')}/**`])].map((x) => globMatcher(x, { slashSensitive: true, caseInsensitive: true }))
  const under = root.toLowerCase().replace(/\/$/, '') + '/'
  return {
    test: (place) => {
      const p = place.replace(HOME_WORD_RE, () => home)
      if (!absolute && !p.toLowerCase().startsWith(under)) return false
      const name = absolute ? p : p.slice(under.length)
      // `rm -r infra` for `infra/**`: the folder itself.
      return name !== '' && tests.some((t) => t.test(name) || t.test(`${name}/`))
    },
  }
}

const squeezed = (s: string) => s.replace(/\s+/g, ' ').toLowerCase()

/** `root`: the folder of velar.yaml. `cwd`: the folder the agent works in, for an operation that does not say. */
export function addedRule(added: AddedRule, root: string, options: { cwd?: string; home?: string } = {}): Rule {
  const home = slashes(options.home ?? os.homedir())
  const tools = new Set(toolsOf(added))
  const paths = added.pathGlob?.map((g) => pathTest(g, slashes(root), home))
  const needles = added.commandContains?.map(squeezed)
  const names = added.mcpTool?.map((g) => globMatcher(g, { slashSensitive: false, caseInsensitive: true }))
  const at = (places: string[]) => !paths || places.some((p) => paths.some((t) => t.test(p)))

  const match = (given: NormalizedOperation): boolean => {
    const op = given.cwd ? given : { ...given, cwd: options.cwd ?? root }
    switch (op.operationType) {
      case 'mcp_tool_call':
        return tools.has('mcp') && !!names?.some((t) => t.test(op.mcpToolName ?? ''))
      case 'file_read':
      case 'file_write':
        return tools.has(op.operationType) && !!paths && !needles && !!op.path && at([placeOf(op.path, undefined, op.cwd)])
      case 'bash':
      case 'git':
      case 'deploy': {
        if (!op.command) return false
        const text = needles && squeezed(op.command)
        if (needles && !(tools.has('bash') && needles.some((n) => text!.includes(n)))) return false
        if (!paths) return !!needles
        // The shell reads and writes files as well as the tools for them do.
        if (tools.has('bash') || tools.has('file_read')) return at(placesNamed(op))
        return tools.has('file_write') && at(placesWritten(op))
      }
      default:
        return false
    }
  }
  return {
    id: added.id,
    category: 'destructive_command',
    name: added.id,
    pattern: 'velar.yaml',
    riskLevel: added.risk,
    reason: `このプロジェクトの velar.yaml にあるルールです。書かれている理由:「${added.reason}」`,
    reason_en: `This is a rule in velar.yaml of this project. The reason given there: "${added.reason}".`,
    match,
  }
}

const OWN = 'velar-self-protection'

/** The list to judge by: Velar's protection of itself, the added rules, then the others. Without those that an exception takes out; it does not reach `outer`. */
export function rulesWith(added: readonly Rule[], without: ReadonlySet<string> = new Set(), outer: readonly Rule[] = []): Rule[] {
  const stays = (r: Rule) => LOCKED_RULES.has(r.id) || !without.has(r.id)
  const own = RULES.filter((r) => r.id === OWN)
  return [...own, ...outer, ...added.filter(stays), ...RULES.filter((r) => r.id !== OWN && stays(r))]
}
