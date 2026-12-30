import { CODEX_MEASURED, COPILOT_MEASURED, GROK_MEASURED } from '@usevelar/shared'
import type { Language } from './language'
import { codeOf, type AgentRow, type ExceptionRow, type Reason, type RecordRow, type ReportAgent, type ReportData } from './report'
import type { SecretKind } from './secret-output'

/**
 * The page of `velar report` in plain words (0.7.0), for somebody who ordered
 * the work and does not program. The same blocks become Markdown and HTML.
 * Only fixed sentences, numbers, dates and versions are put in here.
 */

export type Block =
  | { kind: 'title'; text: string }
  | { kind: 'heading'; text: string }
  | { kind: 'text'; text: string }
  | { kind: 'list'; items: string[] }
  /** Columns after the first hold numbers when `numbers` is set. */
  | { kind: 'table'; head: string[]; rows: string[][]; numbers: boolean }

export interface ReportFacts {
  now: number
  timeZone: string
  /** Of the Velar that writes this. */
  velarVersion: string
  /** "Linux (WSL2)" */
  system: string
}

type T = Record<Language, string>

export const AGENT: Record<ReportAgent, T> = {
  'claude-code': { ja: 'Claude Code', en: 'Claude Code' },
  codex: { ja: 'Codex', en: 'Codex' },
  'copilot-cli': { ja: 'GitHub Copilot CLI', en: 'GitHub Copilot CLI' },
  'grok-build': { ja: 'Grok Build', en: 'Grok Build' },
  cursor: { ja: 'Grok Build の画面版(旧 Cursor)', en: 'Grok Build Agents Window (formerly Cursor)' },
  other: { ja: '名前の分からないもの', en: 'Not known by name' },
}

const REASON: Record<Reason, T> = {
  secrets: { ja: 'パスワードや鍵の入ったファイル、または値そのものを扱う', en: 'Handling files with passwords or keys, or the values themselves' },
  exfiltration: { ja: 'データやプログラムを外部へ送る', en: 'Sending data or programs to the outside' },
  production_db: { ja: '本番のデータを消す、作り直す', en: 'Deleting or resetting production data' },
  deploy: { ja: '本番へ公開する、本番の構成を変える', en: 'Publishing to production, or changing how it is set up' },
  destructive: { ja: 'ファイル、サーバー、履歴などを、元に戻せない形で消す・書き換える', en: 'Deleting or overwriting files, servers or history for good' },
  package_ci_config: { ja: '自動処理の設定や、使う部品を変える', en: 'Changing automated jobs or the parts a program is built from' },
  velar: { ja: 'この見張りの仕組み(Velar)を変える、止める', en: 'Changing or switching off this guard (Velar)' },
  unclear: { ja: '実行する前に、何が起きるかを確かめられない', en: 'What would happen cannot be told beforehand' },
  own: { ja: 'このフォルダのために、自分たちで決めたこと', en: 'What was decided for this folder in particular' },
  other: { ja: 'その他(古い版のルール)', en: 'Other (rules of older versions)' },
}

const TARGET: Record<ExceptionRow['target'], T> = {
  command: { ja: '決めた命令だけ', en: 'fixed commands only' },
  path: { ja: '決めたファイルだけ', en: 'fixed files only' },
  'mcp-tool': { ja: '決めた接続の道具だけ', en: 'fixed connected tools only' },
}

const KIND: Record<SecretKind, T> = {
  'private-key': { ja: '秘密鍵', en: 'private keys' },
  'aws-key': { ja: 'AWS の鍵', en: 'AWS keys' },
  'github-token': { ja: 'GitHub の鍵', en: 'GitHub keys' },
  'gitlab-token': { ja: 'GitLab の鍵', en: 'GitLab keys' },
  'google-key': { ja: 'Google の鍵', en: 'Google keys' },
  'slack-token': { ja: 'Slack の鍵', en: 'Slack keys' },
  'stripe-key': { ja: 'Stripe の鍵', en: 'Stripe keys' },
  'ai-service-key': { ja: 'AI サービスの鍵', en: 'AI service keys' },
  'package-registry-token': { ja: '部品の配布サイトの鍵', en: 'package registry keys' },
  'other-service-token': { ja: 'そのほかのサービスの鍵', en: 'keys of other services' },
  jwt: { ja: 'ログイン済みの証明(JWT)', en: 'login proofs (JWT)' },
  'login-header': { ja: '通信に付けるログイン情報', en: 'login data of requests' },
  'password-in-address': { ja: '接続先に書かれたパスワード', en: 'passwords in addresses' },
  'named-secret': { ja: 'パスワードや鍵という名前の付いた値', en: 'values named as passwords or keys' },
}

/** Where it was tried with the real agent that a "no" of Velar is kept. */
const MEASURED: Partial<Record<ReportAgent, string>> = {
  'claude-code': 'Claude Code 2.1.358, Linux (WSL2), 2026-12-26',
  codex: CODEX_MEASURED,
  'copilot-cli': COPILOT_MEASURED,
  'grok-build': GROK_MEASURED,
}

const count = (n: number): string => n.toLocaleString('en-US')
const DAY = 24 * 60 * 60 * 1000

function dayText(at: number, language: Language, timeZone: string): string {
  return new Intl.DateTimeFormat(language === 'ja' ? 'ja-JP' : 'en-GB', { year: 'numeric', month: 'long', day: 'numeric', timeZone }).format(at)
}
function timeText(at: number, language: Language, timeZone: string): string {
  return new Intl.DateTimeFormat(language === 'ja' ? 'ja-JP' : 'en-GB', { year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }).format(at)
}

/** `Asia/Tokyo` says nothing to whoever ordered the work. Other places keep their name. */
const zoneText = (timeZone: string, language: Language): string => (/^(?:Asia\/Tokyo|Japan)$/.test(timeZone) ? (language === 'ja' ? '日本時間' : 'Japan time') : timeZone)

function versionText(a: AgentRow, ja: boolean): string {
  if (a.versions.length > 0) return a.versions.join(', ')
  if (a.installedVersion !== null) return ja ? `${a.installedVersion}(作成した時に入っていた版)` : `${a.installedVersion} (installed when this was made)`
  return ja ? '不明' : 'not known'
}

function notSeenText(a: AgentRow, ja: boolean): string {
  const name = AGENT[a.agent][ja ? 'ja' : 'en']
  const n = a.notSeen
  if (n === null) return ja ? `${name}: 比べられる記録がないので、数えられません。` : `${name}: there is no other record to compare with, so this cannot be counted.`
  const ran = count(n.ran)
  if (n.cannotTell >= n.ran) return ja ? `${name}: 実行された ${ran} 件について、Velar が見たかどうかを確かめられません。` : `${name}: for the ${ran} operations that ran, it cannot be told whether Velar saw them.`
  const parts = [
    ja
      ? `${name}: 実行された ${ran} 件のうち、Velar が見ていないものは${n.missed === 0 ? '見つかりませんでした' : ` ${count(n.missed)} 件です`}。`
      : `${name}: of ${ran} operations that ran, ${n.missed === 0 ? 'none was found that Velar had not seen' : `${count(n.missed)} ${n.missed === 1 ? 'was' : 'were'} not seen by Velar`}.`,
  ]
  if (n.cannotTell > 0) parts.push(ja ? `ほかに、確かめられないものが ${count(n.cannotTell)} 件あります。` : `For another ${count(n.cannotTell)} this cannot be told.`)
  if (n.ranAnyway > 0) parts.push(ja ? `Velar が止めると答えたのに、実行された記録が ${count(n.ranAnyway)} 件あります。` : `${count(n.ranAnyway)} ran although Velar had said no.`)
  return parts.join(ja ? '' : ' ')
}

function recordText(r: RecordRow, ja: boolean): string {
  const name = ja ? (r.what === 'operations' ? '操作の記録' : '伏せた記録') : r.what === 'operations' ? 'Record of operations' : 'Record of hidden values'
  const head = ja ? `${name}(全 ${count(r.lines)} 件): ` : `${name} (${count(r.lines)} in all): `
  const all: string[] = []
  if (r.state === 'unreadable') all.push(ja ? '読めませんでした。' : 'could not be read.')
  else if (r.state === 'no-links') all.push(ja ? '確かめるための印が、まだ付いていません。書き換えがあっても分かりません。' : 'has no marks to check yet. A change could not be told.')
  else if (r.state === 'no-key') all.push(ja ? '印はありますが、このパソコンでは確かめられません。' : 'has marks, but they cannot be checked on this computer.')
  else {
    if (r.broken > 0) all.push(ja ? `書き換え、抜き取り、差し込みのどれかの跡が ${count(r.broken)} か所あります。` : `shows ${count(r.broken)} ${r.broken === 1 ? 'place' : 'places'} where something was changed, taken out or put in.`)
    if (r.endMissing) all.push(ja ? '終わりの部分がなくなっています。' : 'its end is missing.')
    if (r.broken === 0 && !r.endMissing) all.push(ja ? '印の付いた記録に、書き換えの跡は見つかりませんでした。' : 'no trace of a change was found in the marked records.')
    if (r.endMissing === null) all.push(ja ? '終わりの部分が残っているかは、確かめられません。' : 'Whether its end is still there cannot be told.')
    if (r.restarts > 0) all.push(ja ? `印が途中で始まり直した所が ${count(r.restarts)} か所あります(フォルダを移した時などに起きます)。` : `The marks begin again in ${count(r.restarts)} ${r.restarts === 1 ? 'place' : 'places'} (as after moving the folder).`)
    if (r.foreign > 0) all.push(ja ? `${count(r.foreign)} 件は、別のパソコンか、今は無い鍵で付けた印なので、ここでは確かめられません。` : `The marks of ${count(r.foreign)} were made on another computer or with a key that is gone, and cannot be checked here.`)
    if (r.unlinked > 0) all.push(ja ? `途中に、印のない記録が ${count(r.unlinked)} 件あります。後から足されたものかどうかは分かりません。` : `${count(r.unlinked)} ${r.unlinked === 1 ? 'record' : 'records'} in between ${r.unlinked === 1 ? 'has' : 'have'} no mark; whether they were added later cannot be told.`)
    if (r.older > 0) all.push(ja ? `はじめの ${count(r.older)} 件は、印が付く前(Velar 0.7.0 より前)のものです。その時までの書き換えは分かりません。` : `The first ${count(r.older)} are from before there were marks (Velar 0.7.0); a change made until then cannot be told.`)
  }
  if (r.last && r.state === 'checked') all.push(ja ? `確認番号 ${codeOf(r.last)}` : `Check number ${codeOf(r.last)}`)
  return head + all.join(ja ? '' : ' ')
}

export function reportBlocks(d: ReportData, language: Language, f: ReportFacts): Block[] {
  const ja = language === 'ja'
  const t = (jaText: string, enText: string): string => (ja ? jaText : enText)
  const days = Math.round((d.until - d.since) / DAY)
  const last = Math.min(d.until - 1, f.now)
  const out: Block[] = []
  const text = (s: string) => out.push({ kind: 'text', text: s })
  const heading = (s: string) => out.push({ kind: 'heading', text: s })
  const list = (items: string[]) => out.push({ kind: 'list', items })

  out.push({ kind: 'title', text: t('AI が行った作業の、安全確認の記録', 'Safety record of work done by AI') })
  text(
    t(
      `期間: ${dayText(d.since, 'ja', f.timeZone)}から${dayText(last, 'ja', f.timeZone)}まで(${days} 日間) / 作成: ${timeText(f.now, 'ja', f.timeZone)}(${zoneText(f.timeZone, 'ja')}) / 作成した道具: Velar ${f.velarVersion}`,
      `Period: ${dayText(d.since, 'en', f.timeZone)} to ${dayText(last, 'en', f.timeZone)} (${days} ${days === 1 ? 'day' : 'days'}) / Made: ${timeText(f.now, 'en', f.timeZone)} (${zoneText(f.timeZone, 'en')}) / Made with: Velar ${f.velarVersion}`,
    ),
  )
  text(
    t(
      'プログラム作りを手伝う AI は、パソコンの中でファイルを書き換えたり、命令を実行したりします。Velar は、その操作を実行の直前に見て、危ないと決めた種類のものを止める道具です。このページは、1つの作業フォルダでの記録を数えたものです。操作の内容、ファイルの名前、案件の名前は載せていません。',
      'An AI that helps to write programs changes files and runs commands on a computer. Velar looks at each of these operations just before it runs, and stops the kinds that were decided to be dangerous. This page counts the records of one working folder. It does not show what the operations were, or any name of a file or a project.',
    ),
  )

  heading(t('1. 見た数と、止めた数', '1. Seen and stopped'))
  if (d.seen === 0) text(t('この期間の記録はありません。操作が無かったのか、見ていなかったのかは、この報告からは分かりません。', 'There is no record of this period. Whether there were no operations, or nobody looked, cannot be told from this report.'))
  const totals = [
    [t('Velar が見た操作', 'Operations Velar saw'), count(d.seen)],
    [t('止めた操作', 'Stopped'), count(d.stopped)],
    [t('注意として記録し、通した操作', 'Noted with a warning and let through'), count(d.warned)],
  ]
  if (d.allowedByPerson > 0) totals.push([t('危ないと判断したが、人が許可して通した操作(古い版)', 'Judged dangerous, and let through because a person allowed it (older versions)'), count(d.allowedByPerson)])
  if (d.excepted > 0) totals.push([t('ルールに当たったが、期限つきの例外で通した操作', 'Met a rule, and let through by an exception with an end date'), count(d.excepted)])
  if (d.asked > 0) totals.push([t('危ないと判断し、人に確認した操作(古い版)。実行されたかは分かりません', 'Judged dangerous, and a person was asked (older versions). Whether it ran is not known'), count(d.asked)])
  totals.push([t('AI に渡る前に伏せた、鍵やパスワード', 'Keys and passwords hidden from the AI'), count(d.hidden.total)])
  if (d.hidden.passedOn > 0) totals.push([t('見つけたが伏せられず、AI に渡った鍵やパスワード', 'Keys and passwords found but not hidden, so that the AI got them'), count(d.hidden.passedOn)])
  out.push({ kind: 'table', head: [t('項目', 'Item'), t('件数', 'Number')], rows: totals, numbers: true })
  if (d.hidden.kinds.length > 0) text(t(`伏せたものの種類: ${d.hidden.kinds.map((k) => `${KIND[k.kind].ja} ${count(k.count)}`).join('、')}。値は記録していません。`, `Kinds hidden: ${d.hidden.kinds.map((k) => `${KIND[k.kind].en} ${count(k.count)}`).join(', ')}. The values are not recorded.`))

  if (d.seen > 0 && d.firstRecord !== null && dayText(d.firstRecord, 'en', f.timeZone) !== dayText(d.since, 'en', f.timeZone) && d.firstRecord > d.since)
    text(t(`残っている一番古い記録は${dayText(d.firstRecord, 'ja', f.timeZone)}のものです。それより前のことは、この報告からは分かりません。`, `The oldest record there is dates from ${dayText(d.firstRecord, 'en', f.timeZone)}. Nothing before that can be told from this report.`))

  heading(t('2. 止める理由(ルール)と、止めた数', '2. Reasons to stop (rules), and how often'))
  out.push({
    kind: 'table',
    head: [t('どんな操作か', 'What the operation does'), t('止めるルール', 'Rules that stop'), t('注意するルール', 'Rules that warn'), t('止めた数', 'Stopped')],
    rows: d.byReason.map((r) => [REASON[r.reason][language], count(r.stops), count(r.warns), count(r.stopped)]),
    numbers: true,
  })
  const same = d.installed.length === 1 && d.installed[0] === f.velarVersion
  text(
    d.installed.length === 0
      ? t(`ルールの数は Velar ${f.velarVersion} のものです。作成した時、このフォルダに Velar は入っていません。`, `The numbers of rules are those of Velar ${f.velarVersion}. When this was made, Velar was not installed in this folder.`)
      : same
        ? t(`ルールの数は、作成した時に入っていた Velar ${f.velarVersion} のものです。期間の途中で版が変わった時は、当時のルールと違うことがあります。`, `The numbers of rules are those of Velar ${f.velarVersion}, installed when this was made. If the version changed during the period, the rules may have been others.`)
        : t(`ルールの数は、この報告を作った Velar ${f.velarVersion} のものです。フォルダに入っている版は ${d.installed.join('、')} なので、実際に効いているルールとは違うことがあります。`, `The numbers of rules are those of Velar ${f.velarVersion}, which made this report. The version in the folder is ${d.installed.join(', ')}, so the rules in effect may differ.`),
  )

  // Said also when there is none: a rule that was set aside is not to be found out by asking.
  if (d.exceptions.length === 0) text(t('ルールの例外: なし(作成した時)。', 'Exceptions to the rules: none (when this was made).'))
  else {
    text(t(`ルールの例外が、作成した時に ${count(d.exceptions.length)} 件ありました。どれも、人が確かめて有効にしたもので、期限が来ると自動で終わります。何のためのどの操作かは、パソコンの持ち主が velar policy check で見られます。`, `When this was made, ${count(d.exceptions.length)} ${d.exceptions.length === 1 ? 'exception' : 'exceptions'} to the rules ${d.exceptions.length === 1 ? 'was' : 'were'} in effect. A person confirmed each, and each ends by itself on its last day. For which operation and why, the owner of the computer can see with velar policy check.`))
    out.push({
      kind: 'table',
      head: [t('どんな操作の例外か', 'What the operation does'), t('対象', 'For'), t('最後の日', 'Last day'), t('人が確かめた日', 'Confirmed on')],
      rows: d.exceptions.map((e) => [REASON[e.reason][language], TARGET[e.target][language], dayText(Date.parse(`${e.until}T00:00:00Z`), language, 'UTC'), dayText(e.confirmed, language, f.timeZone)]),
      numbers: false,
    })
  }

  heading(t('3. 使った AI', '3. AI tools used'))
  if (d.agents.length === 0) text(t('この期間に使った記録はありません。', 'None on record in this period.'))
  else
    out.push({
      kind: 'table',
      head: [t('AI の道具', 'Tool'), t('版', 'Version'), t('見た数', 'Seen'), t('止めた数', 'Stopped')],
      rows: d.agents.map((a) => [AGENT[a.agent][language], versionText(a, ja), count(a.seen), count(a.stopped)]),
      numbers: true,
    })

  heading(t('4. Velar が見ていない操作', '4. Operations Velar does not see'))
  list([
    ...d.agents.map((a) => notSeenText(a, ja)),
    t('人が自分で行った操作、Velar を入れていないフォルダでの操作、AI の会社のサーバーの中で行われる検索などは、見ていません。', 'What people do themselves, work in folders without Velar, and searches that run on the servers of the AI company are not seen.'),
    t('実行を許した命令が、その後に中で何をしたかは見ていません。', 'What a command does after it was let through is not seen.'),
  ])

  heading(t('5. できないこと', '5. What it cannot do'))
  list([
    t('見逃しがあります。決めたルールに当てはまらない危険な操作は通ります。この報告は、事故が無いことを約束するものではありません。', 'It misses things. A dangerous operation that fits none of the rules goes through. This report is no promise that nothing went wrong.'),
    t('止めた数は、起きるはずだった事故の数ではありません。安全な操作を止めたものも入っています。', 'The number stopped is not a number of accidents that would have happened. Safe operations that were stopped are in it too.'),
    t('AI が作ったものが正しいか、質が良いかは見ていません。', 'It does not judge whether what the AI made is right or good.'),
    t(
      '鍵やパスワードを伏せるのは、命令の出力だけです。ファイルを直接読んだ時や、形から鍵と分からない値は伏せません。画面と、AI の道具が残す記録には、元の値が残ることがあります。Claude Code では、失敗した命令の出力を伏せられません。',
      'Keys and passwords are hidden only in the output of commands: not when a file is read directly, and not when a value does not look like a key. The original can stay on the screen and in the logs of the AI tool. With Claude Code, the output of a command that failed cannot be hidden.',
    ),
  ])

  heading(t('6. 数えた条件', '6. How this was counted'))
  const measured = d.agents.flatMap((a) => MEASURED[a.agent] ?? [])
  list([
    t(`このパソコン(${f.system})に残っている、この作業フォルダとその下の記録を、このパソコンの中だけで数えました。どこにも送っていません。`, `Counted on this computer (${f.system}) from the records on it, in this working folder and those below. Nothing was sent anywhere.`),
    ...(d.allFolders ? [] : [t('下のフォルダが多すぎるため、全部は調べていません。数は、実際より少ないことがあります。', 'There are too many folders below to look into every one. The numbers can be too low.')]),
    ...(measured.length > 0
      ? [t(`止めると答えた操作が実際に止まることを、開発元が次の環境で確かめています: ${measured.join(' / ')}。ほかの版や環境では確かめていません。`, `That an operation really stops when Velar says no was tried by its makers here: ${measured.join(' / ')}. Not in other versions or systems.`)]
      : []),
    ...(d.unreadableLines > 0 ? [t(`読めない記録が ${count(d.unreadableLines)} 行あり、数に入っていません。`, `${count(d.unreadableLines)} lines of the records could not be read and are not counted.`)] : []),
  ])

  heading(t('7. 記録が後から書き換えられていないか', '7. Whether the records were changed afterwards'))
  if (d.records.length > 0) list(d.records.map((r) => recordText(r, ja)))
  else text(t('確かめる記録がありません。', 'There is no record to check.'))
  text(
    t(
      '記録の1件ごとに、前の記録とつながる印を付けています。1件だけを直したり消したりすると、印が合わなくなります。ただし、このパソコンの持ち主は、印を付ける鍵も持っています。記録を全部作り直せば、印の合った別の記録を作れます。それに気づくために、確認番号を受け取った側でも残してください。後日、持ち主が velar report --check 確認番号 を動かすと、その時の記録が今も残っているかが出ます。結果も持ち主のパソコンで出るので、画面を一緒に見て確かめてください。',
      'Each record carries a mark that ties it to the one before. If a single record is changed or removed, the marks no longer fit. But the owner of this computer also holds the key that makes the marks, and by making all records anew could produce others whose marks fit. To notice that, keep the check number on your side as well. Later the owner can run velar report --check with that number, and it says whether the record of that time is still there. That answer too comes from the owner\'s computer, so look at the screen together.',
    ),
  )
  return out
}

// ── the two forms ───────────────────────────────────────────────────────────

const cell = (s: string): string => s.replace(/\\/g, '\\\\').replace(/\|/g, '\\|')

export function toMarkdown(blocks: Block[]): string {
  return (
    blocks
      .map((b) => {
        if (b.kind === 'title') return `# ${b.text}`
        if (b.kind === 'heading') return `## ${b.text}`
        if (b.kind === 'text') return b.text
        if (b.kind === 'list') return b.items.map((i) => `- ${i}`).join('\n')
        const row = (cells: string[]) => `| ${cells.map(cell).join(' | ')} |`
        const isNumber = numberColumns(b)
        return [row(b.head), `|${b.head.map((_, k) => (isNumber[k] ? '---:' : '---')).join('|')}|`, ...b.rows.map(row)].join('\n')
      })
      .join('\n\n') + '\n'
  )
}

/** The columns that hold nothing but numbers. */
const numberColumns = (b: Extract<Block, { kind: 'table' }>): boolean[] => b.head.map((_, k) => b.numbers && k > 0 && b.rows.length > 0 && b.rows.every((r) => /^[\d,]+$/.test(r[k])))

const escapeHtml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const STYLE = `
:root{color-scheme:light}
*{box-sizing:border-box}
body{margin:0;background:#fff;color:#1b1f24;font:13px/1.6 system-ui,-apple-system,"Hiragino Sans","Noto Sans JP","Yu Gothic UI",Meiryo,sans-serif}
main{max-width:820px;margin:0 auto;padding:28px 24px}
h1{font-size:21px;line-height:1.35;margin:0 0 6px}
h2{font-size:14px;line-height:1.4;margin:16px 0 5px;padding-top:9px;border-top:1px solid #c9ced6}
p{margin:0 0 6px}
h1+p{color:#4a525c}
ul{margin:0 0 6px;padding-left:1.3em}
li{margin:0 0 2px}
.c{white-space:nowrap;font-variant-numeric:tabular-nums}
.scroll{overflow-x:auto}
table{border-collapse:collapse;width:100%;margin:0 0 6px}
th,td{text-align:left;vertical-align:top;padding:3px 10px 3px 0;border-bottom:1px solid #e4e7eb}
th{font-weight:600;color:#4a525c}
.n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap;padding-right:4px}
@media (max-width:560px){main{padding:18px 14px}}
@page{size:A4;margin:9mm 11mm}
@media print{body{font-size:8.6px;line-height:1.42}main{max-width:none;padding:0}h1{font-size:14px;margin-bottom:2px}h2{font-size:10px;margin:6px 0 2px;padding-top:4px;break-after:avoid}p,ul,table{margin-bottom:3px}th,td{padding:1px 8px 1px 0}li{margin:0}}
`

/** One file: no script, nothing loaded from anywhere, and a rule for the browser that says so. */
export function toHtml(blocks: Block[], language: Language): string {
  const title = blocks.find((b) => b.kind === 'title')
  const body = blocks
    .map((b) => {
      if (b.kind === 'title') return `<h1>${escapeHtml(b.text)}</h1>`
      if (b.kind === 'heading') return `<h2>${escapeHtml(b.text)}</h2>`
      if (b.kind === 'text') return `<p>${escapeHtml(b.text)}</p>`
      if (b.kind === 'list') return `<ul>\n${b.items.map((i) => `<li>${escapeHtml(i).replace(/\b\d+-[0-9a-f]{16}\b/g, '<span class="c">$&</span>')}</li>`).join('\n')}\n</ul>`
      const isNumber = numberColumns(b)
      const row = (cells: string[], tag: 'th' | 'td') => `<tr>${cells.map((c, k) => `<${tag}${tag === 'th' ? ' scope="col"' : ''}${isNumber[k] ? ' class="n"' : ''}>${escapeHtml(c)}</${tag}>`).join('')}</tr>`
      return `<div class="scroll"><table>\n<thead>${row(b.head, 'th')}</thead>\n<tbody>\n${b.rows.map((r) => row(r, 'td')).join('\n')}\n</tbody>\n</table></div>`
    })
    .join('\n')
  return `<!doctype html>
<html lang="${language}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title?.kind === 'title' ? title.text : '')}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>
`
}
