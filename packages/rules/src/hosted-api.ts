import path from 'node:path'
import type { NormalizedOperation } from '@usevelar/shared'
import { apiPath, HTTP_CLIENTS } from './code-upload'
import { positionals } from './coverage-rules'
import { git, placeAt } from './git-state'
import { givenOnLine, textOfFile, writtenHere, type WrittenHere } from './on-the-line'
import type { LineStep, ShellCommand } from './shell-analysis'

/**
 * GitHub (and GitLab) through their API and through a connector (2026-12-29):
 * `gh repo delete` was stopped, and `gh api -X DELETE repos/o/r` was not.
 *
 * What each address does is taken from GitHub's own description of its REST
 * API (github.com/github/rest-api-description), and what the arguments of the
 * connector mean from github.com/github/github-mcp-server, both read on
 * 2026-12-29.
 */

interface Call {
  /** `repos/o/r/git/refs/heads/x`: without the host, the query and slashes too many. */
  address: string
  /** Upper case. '' = the usual one of the tool. null = a word that is not fixed text. */
  method: string | null
  /** What the command says it sends, as far as it is on the line. */
  body: string
  /** Something is sent that is not on the line: a file, a variable, another command's output. */
  unseen: boolean
}

const GH_VALUED = new Set(['-R', '--repo', '--hostname', '-X', '--method', '-H', '--header', '-f', '-F', '--field', '--raw-field', '--form', '-q', '--jq', '-t', '--template', '--input', '--cache', '-p', '--preview'])
/** curl's short options with a value: in `-sXDELETE` the X counts, in `-HX-Y: 1` it does not. */
const CURL_SHORT_VALUED = 'AbcCdDeEFhHKmoPQrtTuUwxXyYz'

/** Stands for the address that `xargs` adds. */
const FROM_LIST = '$LIST'
const isUnknown = (w: string): boolean => /^(?:\$|__VELAR_SUBST|`)/.test(w)
const verb = (w: string | undefined): string | null => (w === undefined ? '' : isUnknown(w) ? null : w.toUpperCase())

/** `-X DELETE`, `-XDELETE`, `-X=DELETE`, `-iX DELETE`, `--method=DELETE`, `--request DELETE`. The last one counts. */
function methodOf(c: ShellCommand): string | undefined {
  const a = c.argv.slice(1)
  let method: string | undefined
  for (let i = 0; i < a.length; i++) {
    const long = /^--(?:method|request)(?:=(.*))?$/s.exec(a[i])
    if (long) method = long[1] ?? a[++i] ?? ''
    else if (/^-[A-Za-z]/.test(a[i])) {
      const at = [...a[i]].findIndex((x, k) => k > 0 && (c.name === 'curl' ? CURL_SHORT_VALUED.includes(x) : /[XHfFqtpR]/.test(x)))
      if (at > 0 && a[i][at] === 'X') method = a[i].slice(at + 1).replace(/^=/, '') || (a[++i] ?? '')
      else if (at === a[i].length - 1) i++
    }
  }
  // `http DELETE https://…`
  return method ?? (/^(?:https?|xhs?)$/.test(c.name) ? a.find((w) => /^(?:GET|HEAD|POST|PUT|PATCH|DELETE)$/i.test(w)) : undefined)
}

const plainAddress = (p: string): string =>
  p
    .replace(/[?#].*$/s, '')
    .replace(/%2f/gi, '/')
    .replace(/\/{2,}/g, '/')
    .replace(/^\/|\/$/g, '')

const NO_FILES: WrittenHere = new Map()
/** Three rules ask for the same command. */
const CALLS = new WeakMap<LineStep, Call[]>()

/** The calls a command makes to the API of GitHub or GitLab. `files`: what the line wrote before. */
function callsOf(step: LineStep, files: WrittenHere = NO_FILES): Call[] {
  if (files.size > 0) return readCalls(step, files)
  let calls = CALLS.get(step)
  if (calls === undefined) CALLS.set(step, (calls = readCalls(step, NO_FILES)))
  return calls
}

function readCalls(step: LineStep, files: WrittenHere): Call[] {
  const c = step.command
  const isCli = c.name === 'gh' || c.name === 'glab'
  if (!isCli && !HTTP_CLIENTS.has(c.name)) return []
  const a = c.argv.slice(1)
  let addresses: string[]
  if (isCli) {
    const words = positionals(c.argv, GH_VALUED)
    if (words[0] !== 'api' || a.includes('--help')) return []
    // `… | xargs gh api -X DELETE`: which address, the line does not say.
    addresses = words.length > 1 ? words.slice(1, 2) : c.argsFromStdin ? [FROM_LIST] : []
  } else addresses = a.filter((w) => apiPath(w) !== null)
  if (addresses.length === 0) return []
  const given = givenOnLine(step, files)
  const sent: string[] = []
  let unseen = false
  for (let i = 0; i < a.length; i++) {
    const w = a[i]
    const long = /^--(field|raw-field|form|input|data|data-raw|data-binary|data-ascii|json|post-data|body-data)(?:=(.*))?$/s.exec(w)
    const short = isCli ? /^-([fF])(.*)$/s.exec(w) : /^-[A-Za-z]*?([dT])(.*)$/s.exec(w)
    if (!long && !short) continue
    const value = long ? (long[2] ?? a[++i] ?? '') : short![2].replace(/^=/, '') || (a[++i] ?? '')
    const file = long?.[1] === 'input' || short?.[1] === 'T' ? value : /^(?:[^=]*=)?@(.+)$/s.exec(value)?.[1]
    if (file === undefined) {
      sent.push(value)
      if (isUnknown(value)) unseen = true
    } else if ((file === '-' || file === '/dev/stdin') && given !== '' && !/__VELAR_SUBST|\$/.test(given)) sent.push(given)
    else {
      // Written on the same line: what it holds counts too. What was in the file before is still not known.
      const text = textOfFile(files, file)
      if (text !== '') sent.push(text)
      unseen = true
    }
  }
  if (!isCli) sent.push(...a.filter((w) => /^[\w.[\]-]+:?=/.test(w)))
  return addresses.map((w) => ({ address: plainAddress(apiPath(w) ?? w), method: verb(methodOf(c)), body: sent.join('\n'), unseen }))
}

// ── deletions ───────────────────────────────────────────────────────────────

const REPOSITORY_RE = /^(?:repos\/[^/]+\/[^/]+|repositories\/[^/]+|projects\/(?!.*\/)[^/]+|groups\/[^/]+)$/i
const BRANCH_RE = /^(?:repos\/.+\/git\/refs\/heads(?:\/.+)?|repositories\/[^/]+\/git\/refs\/heads\/.+|projects\/.+\/repository\/branches\/.+)$/i
/** Rules that hold others back: branch protection and each part of it, rulesets, and the alerts about known holes. */
const PROTECTION_RE = /^(?:(?:repos|repositories)\/.+\/branches\/.+\/protection(?:\/.*)?|(?:repos\/.+|orgs\/[^/]+|enterprises\/[^/]+)\/rulesets\/[^/]+|repos\/.+\/(?:vulnerability-alerts|automated-security-fixes)|projects\/.+\/protected_(?:branches|tags)\/.+)$/i
/** GitLab names a project by its number or by its path in one piece (`group%2Fapp`). */
const GITLAB_PROJECT_RE = /^projects\/[^/]+\/[^/]+$/i

const deletes = (call: Call): boolean => call.method === 'DELETE' || call.method === null

/** `gh api -X DELETE repos/o/r`, `… repos/o/r/git/refs/heads/x`, the GraphQL calls that do the same (2026-12-29: `deleteRepository` too); also with curl. */
export function deletesHosted(step: LineStep, steps: LineStep[] = []): boolean {
  return callsOf(step, writtenHere(steps)).some((call) => {
    if (call.address === 'graphql') return /\b(?:deleteRef|deleteRepository)\b/.test(call.body)
    if (!deletes(call)) return false
    if (call.address === FROM_LIST) return call.method === 'DELETE'
    return REPOSITORY_RE.test(call.address) || BRANCH_RE.test(call.address) || (step.command.name === 'glab' && GITLAB_PROJECT_RE.test(call.address))
  })
}

// ── protection ──────────────────────────────────────────────────────────────

const IS = String.raw`(?:\[\w*\])*\\?["']?\s*[:=]\s*\\?["']?`
const field = (names: string, values: string) => new RegExp(String.raw`(?:^|[^\w])(?:${names})${IS}(?:${values})(?![\w.])`, 'im')
/** Values that take protection away. `restrictions: null` is not one: outside an organization no other value is allowed. */
const WEAKER_RES = [
  field('enforce_admins|required_pull_request_reviews|required_status_checks', 'null|false'),
  field('enforce_admins|required_pull_request_reviews|required_status_checks|required_status_checks\\[(?:contexts|checks)\\]\\[', '$'),
  field('allow_force_pushes|allow_deletions', 'true'),
  field('required_approving_review_count', '0'),
  field('dismiss_stale_reviews|require_code_owner_reviews|require_last_push_approval', 'false'),
  field('enforcement', 'disabled|evaluate'),
  /\bbypass_actors(?:\\?["']?\s*:\s*\[\s*[^\s\]]|\[)/i,
  /["']rules\\?["']\s*:\s*\[\s*\]/i,
]
const SWITCHED_OFF_RE = /\b(?:advanced_security|code_security|secret_scanning\w*|dependabot_security_updates)\b[^,\n]*?\bdisabled\b/i
const WEAKER_GRAPHQL_RE = /\b(?:allowsForcePushes|allowsDeletions)\s*:\s*true\b|\b(?:isAdminEnforced|requiresApprovingReviews|requiresStatusChecks|requiresCodeOwnerReviews|dismissesStaleReviews)\s*:\s*false\b|\brequiredApprovingReviewCount\s*:\s*0\b|\benforcement\s*:\s*(?:DISABLED|EVALUATE)\b|\bbypassActors\s*:\s*\[\s*[^\s\]]/

/** `gh pr merge --admin`: past the checks and reviews that the branch asks for. */
function mergesPastRules(c: ShellCommand): boolean {
  return isPrMerge(c) && c.argv.some((w) => /^--admin(?:=(?:true|1|t))?$/i.test(w))
}

/** `gh pr merge 12`, with or without `--admin`. */
export function isPrMerge(c: ShellCommand): boolean {
  if (c.name !== 'gh' || c.argv.includes('--help')) return false
  const words = positionals(c.argv, new Set(['-R', '--repo']))
  return words[0] === 'pr' && words[1] === 'merge'
}

/** `gh release create v1.0.0`: it can be read by others from then on, and a person mostly asked for it. */
export function isReleaseCreate(c: ShellCommand): boolean {
  if (c.name !== 'gh' || c.argv.includes('--help')) return false
  const words = positionals(c.argv, new Set(['-R', '--repo']))
  return words[0] === 'release' && (words[1] === 'create' || words[1] === 'new')
}

/** Branch protection or a ruleset taken away or made weaker, or gone past. */
export function weakensProtection(step: LineStep): boolean {
  if (mergesPastRules(step.command)) return true
  return callsOf(step).some((call) => {
    if (call.address === 'graphql') return /\bdelete(?:BranchProtectionRule|RepositoryRuleset)\b/.test(call.body) || (/\bupdate(?:BranchProtectionRule|RepositoryRuleset)\b/.test(call.body) && WEAKER_GRAPHQL_RE.test(call.body))
    const isProtection = PROTECTION_RE.test(call.address)
    if (isProtection && deletes(call)) return true
    const changes = /^(?:PUT|PATCH|POST)$/.test(call.method ?? '') || (call.method === '' && (call.body !== '' || call.unseen))
    if (!changes) return false
    // PUT replaces all of the rules: with a file, what will be left of them is not on the line.
    if (isProtection) return WEAKER_RES.some((re) => re.test(call.body)) || (call.unseen && call.method === 'PUT' && /\/(?:protection|rulesets\/[^/]+)$/i.test(call.address))
    return REPOSITORY_RE.test(call.address) && SWITCHED_OFF_RE.test(call.body)
  })
}

const SHARED_REF_RE = /^(?:repos\/[^/]+\/[^/]+|repositories\/[^/]+)\/git\/refs\/(?:heads\/(?:main|master)|tags\/.+)$/i
const WITH_FORCE_RE = field('force', 'true')

/** `gh api -X PATCH repos/o/r/git/refs/tags/v1 -F force=true` (also `heads/main`): what `git push --force` does. */
export function forcesSharedRef(step: LineStep, steps: LineStep[]): boolean {
  return callsOf(step, writtenHere(steps)).some((call) => (call.method === 'PATCH' || call.method === null) && SHARED_REF_RE.test(call.address) && WITH_FORCE_RE.test(call.body))
}

// ── the connector (MCP) ─────────────────────────────────────────────────────

/** `mcp__github__push_files`, `mcp__plugin_x_github__push_files` → `push_files`. */
const toolOf = (op: NormalizedOperation): string => (op.operationType === 'mcp_tool_call' ? (op.mcpToolName?.split('__').slice(2).join('__') ?? '') : '')

/** The arguments. A text that was cut (over 64 KB) is not whole JSON: then only the short values, which come first. */
function argumentOf(op: NormalizedOperation, name: string): unknown {
  const text = op.mcpToolInputText ?? ''
  try {
    return (JSON.parse(text) as Record<string, unknown>)[name]
  } catch {
    const m = new RegExp(String.raw`"${name}"\s*:\s*(?:"((?:[^"\\]|\\.)*)"|(true|false))`).exec(text)
    return m ? (m[1] ?? m[2] === 'true') : undefined
  }
}

/**
 * `create_repository` with `private: false`. Left out, the repository is
 * private: "Defaults to true (private) when omitted". (GitHub's REST API and
 * the older server @modelcontextprotocol/server-github say the opposite; see
 * KNOWN_LIMITS.)
 */
export function connectorMakesPublic(op: NormalizedOperation): boolean {
  if (toolOf(op) !== 'create_repository') return false
  const isPrivate = argumentOf(op, 'private')
  return isPrivate === false || /^false$/i.test(String(isPrivate)) || /^public$/i.test(String(argumentOf(op, 'visibility')))
}

/** The tools that put files into the repository of `owner`. */
const SENDS_FILES = new Set(['push_files', 'create_or_update_file'])

/** `https://github.com/acme/app.git`, `git@github.com:acme/app`, `ssh://git@host:22/acme/app` → `acme`. A folder of this machine has no owner. */
function ownerOf(url: string): string | null {
  const m = /^[a-z][a-z0-9+.-]*:\/\/[^/]*\/(.+)$/i.exec(url) ?? /^[^/\\:]{2,}:(?!\/\/)(.+)$/.exec(url)
  if (!m || /^file:/i.test(url)) return null
  const parts = m[1].replace(/\/+$/, '').split('/').filter(Boolean)
  return parts.length > 1 ? parts[parts.length - 2].toLowerCase() : null
}

/**
 * Files sent to a repository whose owner is none of those that the remotes of
 * this repository have. Without a repository or a remote here, there is
 * nothing to compare with.
 */
export function connectorSendsElsewhere(op: NormalizedOperation): boolean {
  if (!SENDS_FILES.has(toolOf(op))) return false
  const owner = argumentOf(op, 'owner')
  if (typeof owner !== 'string' || owner === '') return false
  // The agents start the hook in the folder they work in; the call itself does not name it.
  const cwd = op.cwd ?? process.cwd()
  const at = path.isAbsolute(cwd) ? placeAt(cwd, op) : null
  const listed = at === null ? null : git(at, ['config', '-z', '--get-regexp', '^remote\\..*\\.(push)?url$'])
  if (typeof listed !== 'string') return false
  const owners = listed.split('\0').flatMap((entry) => ownerOf(entry.slice(entry.indexOf('\n') + 1)) ?? [])
  return owners.length > 0 && !owners.includes(owner.toLowerCase())
}
