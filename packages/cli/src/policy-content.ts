import { RULES } from '@usevelar/rules'
import { ADDED_ID_RE, LOCKED_RULES, POLICY_TOOLS, toolsOf, type AddedRule, type PolicyTool } from '@usevelar/rules/dist/user-rules'
import { readYaml, YamlMistake, type Mistake, type YamlMap, type YamlNode } from './policy-yaml'

/**
 * What velar.yaml says (0.8.0). One mistake, and nothing of the file is used:
 * half of it could be weaker than what was meant.
 */

export interface RuleException {
  rule: string
  /** What it is for: exactly one of the three. */
  command?: string[]
  path?: string[]
  mcpTool?: string[]
  reason: string
  /** The last day on which it holds, `2027-01-31`, by the clock of this computer. */
  until: string
}
export interface PolicyContent {
  rules: AddedRule[]
  exceptions: RuleException[]
}
/** With the line on which each begins. */
export interface WrittenPolicy extends PolicyContent {
  lines: { rules: number[]; exceptions: number[] }
}

/** The longest an exception can hold, counted from the day on which a person confirms it. */
export const MAX_DAYS = 90
export const MAX_POLICY_BYTES = 64 * 1024
const MAX_ENTRIES = 100
const MAX_VALUES = 50
export const MAX_REASON = 200
const MAX_VALUE = 2000

/** Whole days since 1970 of a day as people write it; null = there is no such day. */
export function dayNumber(day: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  if (!m) return null
  const at = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return new Date(at).toISOString().slice(0, 10) === day ? at / 86_400_000 : null
}
const two = (n: number): string => String(n).padStart(2, '0')
/** The day on this computer's clock. */
export function dayOf(at: number): string {
  const d = new Date(at)
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`
}
export const dayAfter = (day: string, days: number): string => new Date((dayNumber(day)! + days) * 86_400_000).toISOString().slice(0, 10)

class Reader {
  readonly mistakes: Mistake[] = []
  say(line: number | null, ja: string, en: string): void {
    this.mistakes.push({ line, ja, en })
  }

  map(node: YamlNode, what: string, known: readonly string[]): YamlMap | null {
    if (node.kind !== 'map') {
      this.say(node.line, `${what} は「名前: 値」の形で書いてください。`, `Write ${what} as "name: value".`)
      return null
    }
    for (const [key, { line }] of node.entries) if (!known.includes(key)) this.say(line, `${key} という項目はありません。書けるのは ${known.join('、')} です。`, `There is no entry ${key}. Possible are ${known.join(', ')}.`)
    return node
  }

  list(node: YamlNode | undefined, what: string): YamlNode[] {
    if (!node) return []
    if (node.kind !== 'list') this.say(node.line, `${what} は「- 」で始まる行を並べて書いてください。`, `Write ${what} as lines that begin with "- ".`)
    else if (node.items.length > MAX_ENTRIES) this.say(node.line, `${what} は ${MAX_ENTRIES} 件までです。`, `${what} can hold ${MAX_ENTRIES} entries.`)
    else return node.items
    return []
  }

  text(map: YamlMap, key: string, max = MAX_VALUE): string | null {
    const entry = map.entries.get(key)
    if (!entry) this.say(map.line, `${key} がありません。`, `${key} is missing.`)
    else if (entry.value.kind !== 'text') this.say(entry.line, `${key} は1つの文で書いてください。`, `Write ${key} as one text.`)
    else if (entry.value.text.trim() === '') this.say(entry.line, `${key} が空です。`, `${key} is empty.`)
    else if (entry.value.text.length > max) this.say(entry.line, `${key} は ${max} 文字までです。`, `${key} can be ${max} characters long.`)
    else return entry.value.text.trim()
    return null
  }

  /** A text, or a list of them. undefined = it is not there, or a mistake was noted. */
  texts(map: YamlMap, key: string): string[] | undefined {
    const entry = map.entries.get(key)
    if (!entry) return undefined
    const nodes = entry.value.kind === 'list' ? entry.value.items : [entry.value]
    const out: string[] = []
    for (const n of nodes) {
      if (n.kind !== 'text' || n.text.trim() === '' || n.text.length > MAX_VALUE) this.say(n.line, `${key} には、空でない文を書いてください(${MAX_VALUE} 文字まで)。`, `${key} needs texts that are not empty (up to ${MAX_VALUE} characters).`)
      else out.push(n.text.trim())
    }
    if (nodes.length === 0 || nodes.length > MAX_VALUES) this.say(entry.line, `${key} には、1〜${MAX_VALUES} 個書いてください。`, `${key} needs 1 to ${MAX_VALUES} values.`)
    return out
  }
}

/** Nothing in it but wildcards: it would mean every file. */
const meansAll = (glob: string): boolean => /^[*?./\\[\]!^-]*$/.test(glob)

function readRule(r: Reader, node: YamlNode): AddedRule | null {
  const before = r.mistakes.length
  const map = r.map(node, 'rules の1件', ['id', 'risk', 'reason', 'match'])
  if (!map) return null
  const id = r.text(map, 'id')
  if (id !== null && !ADDED_ID_RE.test(id)) r.say(map.entries.get('id')!.line, `id は user- で始めて、小文字、数字、- だけで書いてください(例: user-prod-bucket)。`, 'An id begins with user- and has only small letters, digits and - (such as user-prod-bucket).')
  const risk = r.text(map, 'risk')
  if (risk !== null && risk !== 'critical' && risk !== 'warn') r.say(map.entries.get('risk')!.line, 'risk は critical(止める)か warn(記録だけ)です。', 'risk is critical (stop it) or warn (only note it).')
  const reason = r.text(map, 'reason', MAX_REASON)
  const matchEntry = map.entries.get('match')
  if (!matchEntry) r.say(map.line, 'match がありません。', 'match is missing.')
  const match = matchEntry && r.map(matchEntry.value, 'match', ['tool', 'path_glob', 'command_contains', 'mcp_tool'])
  if (!match) return null
  const at = matchEntry!.line
  const tool = r.texts(match, 'tool')
  for (const t of tool ?? []) if (!(POLICY_TOOLS as readonly string[]).includes(t)) r.say(match.entries.get('tool')!.line, `tool に書けるのは ${POLICY_TOOLS.join('、')} です。`, `tool can be ${POLICY_TOOLS.join(', ')}.`)
  const out = {
    ...(tool ? { tool: tool as PolicyTool[] } : {}),
    ...(match.entries.has('path_glob') ? { pathGlob: r.texts(match, 'path_glob')! } : {}),
    ...(match.entries.has('command_contains') ? { commandContains: r.texts(match, 'command_contains')! } : {}),
    ...(match.entries.has('mcp_tool') ? { mcpTool: r.texts(match, 'mcp_tool')! } : {}),
  }
  const { pathGlob, commandContains, mcpTool } = out
  if (!pathGlob && !commandContains && !mcpTool) r.say(at, 'match には、path_glob、command_contains、mcp_tool のどれかが要ります。', 'match needs path_glob, command_contains or mcp_tool.')
  else if (mcpTool && (pathGlob || commandContains)) r.say(at, 'mcp_tool は、path_glob や command_contains と一緒には使えません。', 'mcp_tool cannot be used together with path_glob or command_contains.')
  else if (tool) {
    // A tool that none of the conditions can fit: the rule would look as if it covered it.
    const possible: PolicyTool[] = mcpTool ? ['mcp'] : commandContains ? ['bash'] : ['bash', 'file_read', 'file_write']
    const never = tool.filter((t) => (POLICY_TOOLS as readonly string[]).includes(t) && !possible.includes(t as PolicyTool))
    if (never.length > 0) r.say(match.entries.get('tool')!.line, `tool の ${never.join('、')} には、この条件は当たりません。`, `These conditions never fit the tool ${never.join(', ')}.`)
  }
  return r.mistakes.length > before ? null : { id: id!, risk: risk as AddedRule['risk'], reason: reason!, ...out }
}

function readException(r: Reader, node: YamlNode, added: ReadonlySet<string>): RuleException | null {
  const before = r.mistakes.length
  const map = r.map(node, 'exceptions の1件', ['rule', 'command', 'path', 'mcp_tool', 'reason', 'until'])
  if (!map) return null
  const rule = r.text(map, 'rule')
  const line = map.entries.get('rule')?.line ?? map.line
  const known = RULES.find((x) => x.id === rule)
  if (rule !== null) {
    if (LOCKED_RULES.has(rule)) r.say(line, `${rule} は外せないルールなので、例外にできません。`, `${rule} cannot be weakened, so there is no exception to it.`)
    else if (known?.riskLevel === 'allow') r.say(line, `${rule} は止めるルールではないので、例外は要りません。`, `${rule} stops nothing, so it needs no exception.`)
    else if (!known && !added.has(rule)) r.say(line, `${rule} というルールはありません。名前は、止めた時の文と velar explain に出ます。`, `There is no rule ${rule}. Its name is in the message of a stop and in velar explain.`)
  }
  const reason = r.text(map, 'reason', MAX_REASON)
  const until = r.text(map, 'until')
  if (until !== null && dayNumber(until) === null) r.say(map.entries.get('until')!.line, 'until は 2027-01-31 のように、年-月-日で書いてください。', 'Write until as year-month-day, such as 2027-01-31.')
  const targets = ['command', 'path', 'mcp_tool'].filter((k) => map.entries.has(k))
  if (targets.length !== 1) r.say(targets.length === 0 ? map.line : map.entries.get(targets[1])!.line, '対象は、command、path、mcp_tool のどれか1つで書いてください。', 'Say what it is for with one of command, path and mcp_tool.')
  const [target] = targets
  const values = target === undefined ? undefined : r.texts(map, target)
  if (target === 'path')
    for (const v of values ?? []) {
      if (/^(?:[\\/~]|[A-Za-z]:|\.\.(?:[\\/]|$))/.test(v) || /[\\/]\.\.(?:[\\/]|$)/.test(v)) r.say(map.entries.get('path')!.line, '例外の path は、velar.yaml のあるフォルダの中だけです。そこからの道筋で書いてください。', 'An exception for a path holds only inside the folder of velar.yaml. Write the path from there.')
      else if (meansAll(v)) r.say(map.entries.get('path')!.line, 'この path は、どのファイルにも当たります。もっと絞ってください。', 'This path fits every file. Make it narrower.')
    }
  if (target === 'mcp_tool' && values?.some((v) => /[*?[]/.test(v))) r.say(map.entries.get('mcp_tool')!.line, '例外の mcp_tool には、* などを使わず、道具の名前をそのまま書いてください。', 'For an exception write the whole name of the tool in mcp_tool, without wildcards.')
  if (r.mistakes.length > before) return null
  return { rule: rule!, ...(target === 'command' ? { command: values } : target === 'path' ? { path: values } : { mcpTool: values }), reason: reason!, until: until! }
}

/** The content, or every mistake in it. */
export function readPolicy(source: string): { written: WrittenPolicy } | { mistakes: Mistake[] } {
  let top: YamlNode
  try {
    top = readYaml(source)
  } catch (err) {
    if (err instanceof YamlMistake) return { mistakes: [err.mistake] }
    throw err
  }
  const r = new Reader()
  const map = r.map(top, 'velar.yaml', ['version', 'rules', 'exceptions'])
  if (!map) return { mistakes: r.mistakes }
  const version = map.entries.get('version')
  if (!version) r.say(null, 'version: 1 がありません。', 'version: 1 is missing.')
  else if (version.value.kind !== 'text' || version.value.text !== '1') r.say(version.line, 'この版の Velar が読めるのは version: 1 だけです。', 'This version of Velar reads only version: 1.')

  const written: WrittenPolicy = { rules: [], exceptions: [], lines: { rules: [], exceptions: [] } }
  // The ids first, also of a rule with a mistake in it: its exception is not to blame.
  const nodes = r.list(map.entries.get('rules')?.value, 'rules')
  const ids = new Set<string>()
  for (const n of nodes) {
    const id = n.kind === 'map' ? n.entries.get('id') : undefined
    if (id?.value.kind !== 'text') continue
    if (ids.has(id.value.text)) r.say(id.line, `${id.value.text} という id が2つあります。`, `There are two rules with the id ${id.value.text}.`)
    ids.add(id.value.text)
  }
  for (const n of nodes) {
    const rule = readRule(r, n)
    if (!rule) continue
    written.rules.push(rule)
    written.lines.rules.push(n.line)
  }
  for (const n of r.list(map.entries.get('exceptions')?.value, 'exceptions')) {
    const exception = readException(r, n, ids)
    if (!exception) continue
    written.exceptions.push(exception)
    written.lines.exceptions.push(n.line)
  }
  return r.mistakes.length > 0 ? { mistakes: r.mistakes.sort((a, b) => (a.line ?? 0) - (b.line ?? 0)) } : { written }
}

/** What a rule catches, without its reason: other words weaken nothing. */
export const coreOf = (rule: AddedRule): string => JSON.stringify([rule.id, rule.risk, [...toolsOf(rule)].sort(), rule.pathGlob ?? null, rule.commandContains ?? null, rule.mcpTool ?? null])
