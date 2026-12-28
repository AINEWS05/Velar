import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseFlag } from '../argv'
import { detectClaudeCodeVersion } from '../claude-code-version'
import { ownCliVersion } from '../cli-version'
import { detectCodexVersion } from '../codex-version'
import { chooseLanguage, type Language } from '../language'
import { codeOf, findCode, gatherReport, parseCode, type ReportAgent } from '../report'
import { reportBlocks, toHtml, toMarkdown } from '../report-text'
import { spawnCommandSync } from '../safe-spawn'

/**
 * `velar report` (0.7.0): one page for the people the work is done for, as
 * HTML and Markdown. Reads the records of this folder, writes two files and
 * sends nothing.
 */

export interface ReportCommandOptions {
  cwd?: string
  home?: string
  env?: NodeJS.ProcessEnv
  now?: number
  language?: Language
  versionOf?: (agent: ReportAgent) => string | null
  print?: (line: string) => void
  printError?: (line: string) => void
}

const DEFAULT_DAYS = 30
const MAX_DAYS = 3650

/** Midnight at the beginning of a day, on this computer's clock. `plus` days later, also over a change of the clock. */
function dayStart(y: number, m: number, d: number, plus = 0): number {
  return new Date(y, m - 1, d + plus).getTime()
}

function parseDay(text: string, plus = 0): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)
  if (!m) return null
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const at = new Date(y, mo - 1, d)
  return at.getFullYear() === y && at.getMonth() === mo - 1 && at.getDate() === d ? dayStart(y, mo, d, plus) : null
}

const two = (n: number): string => String(n).padStart(2, '0')
function dayName(at: number): string {
  const d = new Date(at)
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`
}

/** Whole days. null = not to be understood. */
export function periodOf(argv: string[], now: number): { since: number; until: number } | null {
  const [days, from, to] = ['days', 'from', 'to'].map((f) => (argv.some((a) => a === `--${f}` || a.startsWith(`--${f}=`)) ? (parseFlag(argv, f) ?? '') : undefined))
  if (days !== undefined && from !== undefined) return null
  const today = new Date(now)
  const until = to === undefined ? dayStart(today.getFullYear(), today.getMonth() + 1, today.getDate(), 1) : parseDay(to, 1)
  if (until === null) return null
  if (from !== undefined) {
    const since = parseDay(from)
    return since !== null && since < until ? { since, until } : null
  }
  const n = days === undefined ? DEFAULT_DAYS : Number(days)
  if (days === '' || !Number.isInteger(n) || n < 1 || n > MAX_DAYS) return null
  const end = new Date(until)
  return { since: dayStart(end.getFullYear(), end.getMonth() + 1, end.getDate(), -n), until }
}

function installedVersion(agent: ReportAgent): string | null {
  if (agent === 'claude-code') return detectClaudeCodeVersion()
  if (agent === 'codex') return detectCodexVersion()
  const command = agent === 'copilot-cli' ? 'copilot' : agent === 'grok-build' ? 'grok' : null
  if (command === null) return null
  try {
    const r = spawnCommandSync(command, ['--version'], { encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'pipe'] })
    return r.error || r.status !== 0 ? null : (/\b\d+\.\d+\.\d+\b/.exec(String(r.stdout ?? ''))?.[0] ?? null)
  } catch {
    return null
  }
}

function systemName(): string {
  const name = { linux: 'Linux', darwin: 'macOS', win32: 'Windows' }[process.platform as string] ?? process.platform
  return process.platform === 'linux' && /microsoft/i.test(os.release()) ? 'Linux (WSL2)' : name
}

/** An earlier report may already be in somebody's hands: it is never overwritten. */
function freeName(dir: string, name: string): string {
  for (let k = 1; ; k++) {
    const base = path.join(dir, k === 1 ? name : `${name}-${k}`)
    if (!fs.existsSync(`${base}.html`) && !fs.existsSync(`${base}.md`)) return base
  }
}

export function reportCommand(argv: string[], options: ReportCommandOptions = {}): number {
  const print = options.print ?? ((line: string) => console.log(line))
  const printError = options.printError ?? ((line: string) => console.error(line))
  const now = options.now ?? Date.now()
  const cwd = options.cwd ?? process.cwd()
  const asked = parseFlag(argv, 'lang')
  const wanted: Language | undefined = asked === 'ja' || asked === 'en' ? asked : undefined
  const language = wanted ?? options.language ?? chooseLanguage().language
  const ja = language === 'ja'
  const fail = (jaText: string, enText: string): number => {
    printError(`✖ ${ja ? jaText : enText}`)
    return 1
  }

  if (argv.some((a) => a === '--lang' || a.startsWith('--lang=')) && !wanted) return fail('--lang には ja か en を書いてください。', '--lang needs ja or en.')

  if (argv.some((a) => a === '--check' || a.startsWith('--check='))) {
    const code = parseCode(parseFlag(argv, 'check') ?? '')
    if (!code) return fail('--check には、報告にある確認番号を書いてください(例: 1284-3fa9c10b7d2e4a68)。', '--check needs a check number from a report (such as 1284-3fa9c10b7d2e4a68).')
    const found = findCode(cwd, code, options.home)
    if (found === 'fits') print(ja ? '✔ この確認番号の記録は、今もそのまま残っています。印の付いたほかの記録にも、書き換えの跡は見つかりませんでした。印の無い記録があるかどうかは、velar report で作るページの最後に出ます。' : '✔ The record with this check number is still there, and no trace of a change was found in the other marked records. Whether there are records without a mark stands at the end of the page that `velar report` makes.')
    else if (found === 'changed') print(ja ? '⚠ この確認番号の記録は残っていますが、同じ記録の別の所に、書き換えの跡か、足りない部分があります。' : '⚠ The record with this check number is there, but elsewhere in the same records something was changed or is missing.')
    else if (found === 'altered') print(ja ? '⚠ この確認番号の記録か、その1つ前の記録が、書き換えられているか、なくなっています。' : '⚠ The record with this check number, or the one right before it, was changed or is missing.')
    else if (found === 'not-found') print(ja ? '⚠ この確認番号の記録は見つかりません。記録が作り直されたか、別のフォルダか別のパソコンの番号です。' : '⚠ There is no record with this check number. The records were made anew, or the number is from another folder or computer.')
    else print(ja ? '⚠ 確かめられません。このフォルダに記録が無いか、別のパソコンで付けた印です。' : '⚠ This cannot be told: there are no records in this folder, or their marks were made on another computer.')
    return found === 'fits' ? 0 : 1
  }

  const period = periodOf(argv, now)
  if (!period) return fail('期間が読めません。--days 30 か、--from 2026-12-01 --to 2026-12-31 のように書いてください。', 'The period cannot be read. Write --days 30, or --from 2026-12-01 --to 2026-12-31.')
  const out = path.resolve(cwd, parseFlag(argv, 'out') ?? '.')

  const data = gatherReport({ cwd, ...period, now, home: options.home, env: options.env, versionOf: options.versionOf ?? installedVersion })
  const blocks = reportBlocks(data, language, { now, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, velarVersion: ownCliVersion(), system: systemName() })
  let base: string
  try {
    fs.mkdirSync(out, { recursive: true })
    base = freeName(out, `velar-report-${dayName(period.since)}_${dayName(period.until - 1)}-${language}`)
    fs.writeFileSync(`${base}.html`, toHtml(blocks, language), { encoding: 'utf8', flag: 'wx' })
    fs.writeFileSync(`${base}.md`, toMarkdown(blocks), { encoding: 'utf8', flag: 'wx' })
  } catch (err) {
    return fail(`報告を書けませんでした: ${(err as Error).message}`, `The report could not be written: ${(err as Error).message}`)
  }

  print(ja ? '✔ 報告を作りました。どこにも送っていません。' : '✔ The report is written. Nothing was sent anywhere.')
  print(`  ${base}.html`)
  print(`  ${base}.md`)
  print(ja ? `  見た操作 ${data.seen} 件 / 止めた操作 ${data.stopped} 件` : `  Seen ${data.seen} / stopped ${data.stopped}`)
  const codes = data.records.flatMap((r) => (r.last && r.state === 'checked' ? [codeOf(r.last)] : []))
  if (codes.length > 0) print(ja ? `  確認番号: ${codes.join(' / ')}(渡す相手にも残してもらってください)` : `  Check numbers: ${codes.join(' / ')} (ask whoever gets the report to keep them)`)
  if (data.records.some((r) => r.broken > 0 || r.endMissing)) print(ja ? '⚠ 記録に、書き換えの跡か、足りない部分があります。報告の7番にも書いてあります。' : '⚠ In the records something was changed or is missing. Part 7 of the report says so too.')
  if (data.seen === 0) print(ja ? '⚠ この期間の記録がありません。Velar を入れたフォルダの一番上で動かしてください。' : '⚠ There is no record of this period. Run it at the top of the folder in which Velar is installed.')
  print(ja ? '  渡す前に、ご自身で中身を読んでください。' : '  Read it yourself before you hand it over.')
  return 0
}
