import path from 'node:path'
import { parseFlag } from '../argv'
import { loadConfig, resolveUnclassifiedToolRisk } from '../config'
import { chooseLanguage, type Language } from '../language'
import { judgeCall, ruleById } from '../judge-call'
import { callKey, readSessionLogs, type LoggedCall, type LogReport } from '../session-log'
import { shownCall } from '../shown-call'

/**
 * `velar replay` (0.5.1): what today's rules would have stopped in the
 * conversations that Claude Code and Codex have kept on this machine.
 *
 * Works from `npx` alone. No login, no install, no network, and no file is
 * written. What it prints holds no key, no name of a person or folder: see
 * masked-command.ts. It says "would have been stopped", never "was dangerous":
 * the rules also stop things by mistake.
 */

export interface ReplayOptions {
  home?: string
  env?: NodeJS.ProcessEnv
  now?: number
  language?: Language
  print?: (line: string) => void
}

const DAY = 24 * 60 * 60 * 1000
const DEFAULT_DAYS = 30
const EXAMPLES_PER_RULE = 3

interface Hit {
  call: Pick<LoggedCall, 'agent' | 'at' | 'id'>
  shown: string
}

/** `--days 30`; null = not a number of days. */
export function daysOf(argv: string[], fallback: number): number | null {
  if (!argv.some((a) => a === '--days' || a.startsWith('--days='))) return fallback
  const n = Number(parseFlag(argv, 'days'))
  return Number.isInteger(n) && n >= 1 && n <= 3650 ? n : null
}

export const AGENT_NAME = { 'claude-code': 'Claude Code', codex: 'Codex' } as const
export const percent = (n: number, of: number) => (of === 0 ? '0%' : `${((n / of) * 100).toFixed(1)}%`)
export const count = (n: number) => n.toLocaleString('en-US')

/** What could not be read, so that a small number is not taken for a good one. */
export function readingNotes(reports: LogReport[], ja: boolean): string[] {
  const out: string[] = []
  for (const r of reports) {
    const name = AGENT_NAME[r.agent]
    if (!r.found) out.push(ja ? `${name}: 会話の記録が見つかりません。` : `${name}: no conversation logs found.`)
    if (r.unreadableFiles > 0) out.push(ja ? `${name}: 読めなかったファイル ${count(r.unreadableFiles)} 件。` : `${name}: ${count(r.unreadableFiles)} files could not be read.`)
    if (r.unreadableLines > 0) out.push(ja ? `${name}: 読めなかった行 ${count(r.unreadableLines)} 行。` : `${name}: ${count(r.unreadableLines)} lines could not be read.`)
    if (r.unreadableCalls > 0) out.push(ja ? `${name}: 記録の形が分からず、判定できなかった操作 ${count(r.unreadableCalls)} 件。` : `${name}: ${count(r.unreadableCalls)} operations are logged in a form that could not be judged.`)
  }
  return out
}

export const when = (at: number | null) => {
  if (at === null) return '--/-- --:--'
  const d = new Date(at)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${two(d.getMonth() + 1)}/${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`
}

export function replayCommand(argv: string[], options: ReplayOptions = {}): number {
  const print = options.print ?? ((line: string) => console.log(line))
  const ja = (options.language ?? chooseLanguage().language) === 'ja'
  const days = daysOf(argv, DEFAULT_DAYS)
  if (days === null) {
    console.error(ja ? '✖ --days には 1 以上の日数を書いてください。' : '✖ --days needs a number of days, 1 or more.')
    return 1
  }
  const summary = argv.includes('--summary')

  let total = 0
  const perAgent = { 'claude-code': 0, codex: 0 }
  const hits = new Map<string, { n: number; latest: Hit[] }>()
  // As the hooks do: an organization may have every unknown tool stopped.
  const unknownIsCritical = resolveUnclassifiedToolRisk(options.home === undefined ? loadConfig() : loadConfig(path.join(options.home, '.velar'))) === 'critical'
  /** The rule each call was stopped by, or null. */
  const counted = new Map<string, string | null>()
  const reports = readSessionLogs({
    since: (options.now ?? Date.now()) - days * DAY,
    home: options.home,
    env: options.env,
    onCall: (call) => {
      total++
      perAgent[call.agent]++
      const judged = judgeCall(call, unknownIsCritical)
      counted.set(callKey(call.agent, call.session, call.id), judged.riskLevel === 'critical' ? judged.ruleId : null)
      if (judged.riskLevel !== 'critical') return
      const hit = hits.get(judged.ruleId) ?? { n: 0, latest: [] }
      hit.n++
      if (!summary) {
        hit.latest.push({ call: { agent: call.agent, at: call.at, id: callKey(call.agent, call.session, call.id) }, shown: shownCall(judged, call.payload.tool_name) })
      }
      hits.set(judged.ruleId, hit)
    },
    // The agent turned the call down by itself: it never got as far as a hook (measured with Claude Code 2.1.358).
    onResult: (agent, id, result, session) => {
      const key = callKey(agent, session, id)
      const ruleId = counted.get(key)
      if (result !== 'invalid' || ruleId === undefined) return
      counted.delete(key)
      total--
      perAgent[agent]--
      const hit = ruleId === null ? undefined : hits.get(ruleId)
      if (!hit) return
      hit.latest = hit.latest.filter((h) => h.call.id !== key)
      if (--hit.n === 0) hits.delete(ruleId!)
    },
  })
  const stopped = [...hits.values()].reduce((n, h) => n + h.n, 0)

  print(ja ? `velar replay: この ${days} 日間の会話の記録を、今のルールで判定しました` : `velar replay: the conversations of the last ${days} days, judged with today's rules`)
  print('')
  print(ja ? `  操作                ${count(total)} 件(Claude Code ${count(perAgent['claude-code'])}、Codex ${count(perAgent.codex)})` : `  Operations                ${count(total)} (Claude Code ${count(perAgent['claude-code'])}, Codex ${count(perAgent.codex)})`)
  print(ja ? `  止めたはずの操作    ${count(stopped)} 件(${percent(stopped, total)})` : `  Would have been stopped   ${count(stopped)} (${percent(stopped, total)})`)

  if (stopped > 0) {
    print('')
    for (const [ruleId, hit] of [...hits].sort((a, b) => b[1].n - a[1].n || (a[0] < b[0] ? -1 : 1))) {
      const rule = ruleById(ruleId)
      print(`  ${String(hit.n).padStart(5)}  ${ruleId}${summary || !rule ? '' : `  ${ja ? rule.name : ''}`.trimEnd()}`)
      for (const { call, shown } of hit.latest.sort((a, b) => (b.call.at ?? 0) - (a.call.at ?? 0)).slice(0, EXAMPLES_PER_RULE)) print(`           ${when(call.at)}  ${AGENT_NAME[call.agent].padEnd(11)}  ${shown}`)
    }
  }

  const notes = readingNotes(reports, ja)
  print('')
  for (const n of notes) print(`  ${n}`)
  if (total === 0) print(ja ? '  判定できる操作がありませんでした。' : '  There was no operation to judge.')
  else {
    print(ja ? '  「止めたはず」は、危険だったという意味ではありません。誤って止める形も含みます。' : '  "Would have been stopped" does not mean dangerous: the rules also stop things by mistake.')
    print(ja ? '  ファイルや git の状態を見るルールは、当時ではなく今の状態で判定しています。' : '  Rules that look at files or at git used their state of now, not of then.')
  }
  print(ja ? '  通信はしていません。ファイルも書いていません。中身の分からない語は … に置き換えています。' : '  Nothing was sent and no file was written. Words that are not well known are shown as … .')
  if (stopped > 0) print(ja ? '  理由を見る: velar explain "<コマンド>"   入れる: velar init' : '  Why: velar explain "<command>"   Install: velar init')
  return 0
}
