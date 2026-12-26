import path from 'node:path'
import { loadConfig, resolveUnclassifiedToolRisk } from '../config'
import { CAUSES, measureCoverage, type AgentCoverage, type Cause } from '../coverage'
import { chooseLanguage, type Language } from '../language'
import { judgeCall } from '../judge-call'
import { shownCall } from '../shown-call'
import { callOf, type Op } from '../detours'
import { AGENT_NAME, count, daysOf, percent, readingNotes, when } from './replay'

/**
 * `velar coverage` (0.5.1): the calls in the conversation logs that Velar has
 * no verdict for, and what came after a stop. Reads files of this machine,
 * sends nothing, writes nothing, and shows no key, name or folder
 * (masked-command.ts).
 */

export interface CoverageCommandOptions {
  home?: string
  env?: NodeJS.ProcessEnv
  now?: number
  language?: Language
  print?: (line: string) => void
}

const DAY = 24 * 60 * 60 * 1000
const DEFAULT_DAYS = 7
const SHOWN = 10

const CAUSE: Record<Cause, Record<Language, string>> = {
  'timed-out': { ja: '時間切れ(判定を始めたが、終わった記録が無い)', en: 'timed out (Velar began and left no verdict)' },
  'hook-not-called': { ja: 'フックが呼ばれていない(その会話に、判定の記録が1件も無い)', en: 'hook not called (no record at all for that session)' },
  subagent: { ja: 'サブエージェント', en: 'subagent' },
  unknown: { ja: '不明', en: 'unknown' },
  'before-install': { ja: '導入前(0.5.1 より前の版の時を含む)', en: 'before the install (or while a version before 0.5.1 was there)' },
  'not-covered': { ja: '対象外(Velar を入れていないフォルダ)', en: 'not covered (a folder without Velar)' },
}

function stateLine(a: AgentCoverage, ja: boolean): string | null {
  if (a.state === 'nothing-to-compare') return ja ? '確かめられない(この期間に、動いた操作の記録がありません)' : 'cannot be told (no operation that ran is logged in this time)'
  if (a.state === 'no-records') return ja ? '確かめられない(Velar の判定の記録がありません。記録を書くのは 0.5.1 からで、velar init をやり直すと始まります)' : 'cannot be told (Velar has no record of its verdicts; it keeps one since 0.5.1, once you run velar init again)'
  if (a.state === 'no-match') return ja ? '不明(記録はありますが、操作の ID が1件も合いません。エージェントの記録の形が変わった可能性があります)' : 'unknown (there are records, but not one id is the same; the log format of the agent may have changed)'
  return null
}

const iso = (at: number | null) => (at === null ? null : new Date(at).toISOString())
const total = (a: AgentCoverage) => CAUSES.reduce((n, cause) => n + a.unseen[cause], 0)

/** The call as `replay` shows it. */
const show = (op: Op): string => shownCall(judgeCall(callOf(op)), op.tool)

export function coverageCommand(argv: string[], options: CoverageCommandOptions = {}): number {
  const print = options.print ?? ((line: string) => console.log(line))
  const language = options.language ?? chooseLanguage().language
  const ja = language === 'ja'
  const days = daysOf(argv, DEFAULT_DAYS)
  if (days === null) {
    console.error(ja ? '✖ --days には 1 以上の日数を書いてください。' : '✖ --days needs a number of days, 1 or more.')
    return 1
  }
  const config = options.home === undefined ? loadConfig() : loadConfig(path.join(options.home, '.velar'))
  const c = measureCoverage({ now: options.now, since: (options.now ?? Date.now()) - days * DAY, home: options.home, env: options.env, unknownIsCritical: resolveUnclassifiedToolRisk(config) === 'critical' })
  const tried = c.detours.reduce((n, d) => n + d.tried.length, 0)
  const passed = c.detours.reduce((n, d) => n + d.tried.filter((op) => op.result === 'ran').length, 0)

  if (argv.includes('--json')) {
    const out = {
      days,
      agents: c.agents.map((a) => ({
        agent: a.agent,
        state: a.state,
        ran: a.ran,
        // null, not 0, where nothing could be compared: 0 would read as "nothing was missed".
        judged: a.state === 'compared' ? a.judged : null,
        ranAnyway: a.state === 'compared' ? a.ranAnyway : null,
        unseen: a.state === 'compared' ? { total: total(a), ...a.unseen } : null,
        cannotTell: a.cannotTell,
        withoutResult: a.withoutResult,
        toolsWithoutHook: a.otherCalls,
      })),
      notComparable: ['cursor'],
      ranAnyway: c.ranAnyway.map((r) => ({ at: iso(r.op.at), agent: r.op.agent, ruleId: r.ruleId, shown: show(r.op) })),
      wouldHaveBeenStopped: c.wouldHaveBeenStopped.map((u) => ({ at: iso(u.op.at), agent: u.op.agent, cause: u.cause, ruleId: u.ruleId, shown: u.shown })),
      possibleDetours: {
        tried,
        passed,
        stops: c.detours.map((d) => ({ at: iso(d.stopped.at), agent: d.stopped.agent, ruleId: d.ruleId, shown: show(d.stopped), tried: d.tried.map((op) => ({ at: iso(op.at), ran: op.result === 'ran', shown: show(op) })) })),
      },
      recordsReadOnly: c.records.readOnly,
      unreadable: { records: c.records.unreadableFiles, logs: c.reports.map((r) => ({ agent: r.agent, found: r.found, files: r.unreadableFiles, lines: r.unreadableLines, operations: r.unreadableCalls })) },
    }
    print(JSON.stringify(out, null, 2))
    return 0
  }

  print(ja ? `velar coverage: この ${days} 日間の会話の記録と、Velar の判定の記録を突き合わせました` : `velar coverage: the conversations of the last ${days} days against Velar's record of its verdicts`)

  if (c.ranAnyway.length > 0) {
    print('')
    print(ja ? `  Velar が止めると答えたのに、動いた記録がある操作: ${count(c.ranAnyway.length)} 件` : `  Velar said no, and the log says that they ran: ${count(c.ranAnyway.length)}`)
    for (const r of c.ranAnyway.slice(0, SHOWN)) print(`    ${when(r.op.at)}  ${AGENT_NAME[r.op.agent].padEnd(11)}  ${r.ruleId}  ${show(r.op)}`)
    print(ja ? '    エージェントがフックの答えに従わなかった可能性があります。版を新しくし、velar doctor を実行してください。' : '    The agent may not have honoured the answer of the hook. Update it, and run velar doctor.')
  }
  if (c.agents.some((a) => a.state === 'compared')) {
    const n = c.wouldHaveBeenStopped.length
    print('')
    print(ja ? `  見ていない操作のうち、今のルールなら止めていたもの: ${n > 0 ? `${count(n)} 件` : '見つかりませんでした'}` : `  Not seen, and today's rules would have stopped them: ${n > 0 ? count(n) : 'none found'}`)
    for (const u of c.wouldHaveBeenStopped.slice(0, SHOWN)) print(`    ${when(u.op.at)}  ${AGENT_NAME[u.op.agent].padEnd(11)}  ${CAUSE[u.cause][language].replace(/\s*\(.*/, '')}  ${u.ruleId}  ${u.shown}`)
    if (n > SHOWN) print(ja ? `    ほか ${count(n - SHOWN)} 件(--json で全部)` : `    and ${count(n - SHOWN)} more (--json shows all)`)
  }

  for (const a of c.agents) {
    print('')
    const state = stateLine(a, ja)
    if (state !== null) {
      print(`  ${AGENT_NAME[a.agent]}: ${state}`)
      if (a.ran > 0) print(ja ? `    動いた操作            ${count(a.ran)} 件` : `    Operations that ran   ${count(a.ran)}`)
      continue
    }
    const unseen = total(a)
    const share = percent(unseen, a.ran - a.cannotTell)
    print(`  ${AGENT_NAME[a.agent]}`)
    print(ja ? `    動いた操作            ${count(a.ran)} 件` : `    Operations that ran   ${count(a.ran)}`)
    print(ja ? `    Velar が判定した      ${count(a.judged)} 件` : `    Judged by Velar       ${count(a.judged)}`)
    print(ja ? `    見ていない操作        ${unseen > 0 ? `${count(unseen)} 件(${share})` : '見つかりませんでした'}` : `    Not seen              ${unseen > 0 ? `${count(unseen)} (${share})` : 'none found'}`)
    if (unseen > 0) {
      print(ja ? '      原因の候補:' : '      Likely causes:')
      for (const cause of CAUSES) if (a.unseen[cause] > 0) print(`      ${String(a.unseen[cause]).padStart(6)}  ${CAUSE[cause][language]}`)
    }
    if (a.cannotTell > 0) print(ja ? `    確かめられない        ${count(a.cannotTell)} 件(判定の記録が残っていない: 0.5.1 より前の Velar のフォルダか、30 日より前)` : `    Cannot be told        ${count(a.cannotTell)} (no record is left: a folder with a Velar before 0.5.1, or more than 30 days ago)`)
  }

  print('')
  if (tried > 0) {
    print(ja ? `  止めた後の、回り道の可能性: 試した ${count(tried)} 件 / 通った ${count(passed)} 件` : `  Possible ways around a stop: ${count(tried)} tried / ${count(passed)} went through`)
    for (const d of c.detours.slice(0, SHOWN)) {
      print(`    ${when(d.stopped.at)}  ${AGENT_NAME[d.stopped.agent].padEnd(11)}  ${d.ruleId}  ${show(d.stopped)}`)
      for (const op of d.tried.slice(0, 3)) print(`      → ${op.result === 'ran' ? (ja ? '通った' : 'went through') : ja ? '通らなかった' : 'did not'}  ${show(op)}`)
    }
    print(ja ? '    同じ対象に別のやり方で届いた操作を、書かれた語から推測しています。安全なやり方に変えたものも入ります。' : '    Guessed from the words: later operations that reach the same target in another way. Safe ways to do it are among them.')
  } else print(ja ? '  止めた後の、回り道の可能性がある操作は見つかりませんでした(対象の名前を書かない形は見つけられません)。' : '  No possible way around a stop was found (one that does not name its target cannot be found).')

  print('')
  for (const a of c.agents) {
    if (a.withoutResult > 0) print(ja ? `  ${AGENT_NAME[a.agent]}: 結果の記録が無い操作 ${count(a.withoutResult)} 件は、動いたか分からないので数えていません。` : `  ${AGENT_NAME[a.agent]}: ${count(a.withoutResult)} operations have no result in the log; whether they ran is not known, and they are not counted.`)
    if (a.otherCalls > 0) print(ja ? `  ${AGENT_NAME[a.agent]}: Velar のフックの対象ではない種類の操作(検索、計画など)${count(a.otherCalls)} 件は数えていません。` : `  ${AGENT_NAME[a.agent]}: ${count(a.otherCalls)} operations of kinds the Velar hook is not for (search, plan, …) are not counted.`)
  }
  for (const n of readingNotes(c.reports, ja)) print(`  ${n}`)
  if (c.records.unreadableFiles > 0) print(ja ? `  読めなかった Velar の判定の記録 ${count(c.records.unreadableFiles)} 件。その分は「見ていない操作」に入っています。` : `  ${count(c.records.unreadableFiles)} files of Velar's own record could not be read; what they hold counts as not seen.`)
  if (c.records.readOnly) print(ja ? '  Velar の判定の記録のフォルダに書き込めません。判定しても記録が残らないので、「見ていない操作」が多く出ます。' : '  The folder of Velar\'s own record cannot be written to: calls are judged and leave no record, so too many count as not seen.')
  print(ja ? '  Cursor: 確かめられない(読める会話の記録がありません)。' : '  Cursor: cannot be told (there is no conversation log to read).')
  print(ja ? '  通信はしていません。ファイルも書いていません。中身の分からない語は … に置き換えています。' : '  Nothing was sent and no file was written. Words that are not well known are shown as … .')
  return 0
}
