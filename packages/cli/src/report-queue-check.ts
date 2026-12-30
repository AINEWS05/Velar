import path from 'node:path'
import type { VelarConfig } from './config'
import type { DoctorCheck } from './doctor'
import type { Language } from './language'
import { UPGRADE_COMMAND } from './package-name'
import { QUEUE_MAX, readDiscarded, readLastSend, readQueue, readRefused, type SendAnswer } from './queue'

/**
 * What `velar doctor` says of the records for the dashboard. The sender
 * (send-reports.ts) works without a screen, so this is the only place where a
 * person hears that nothing arrives: up to 0.7.2 it said "1000 waiting" with a
 * check mark (2026-12-30).
 */
const HOUR = 3_600_000

function age(ms: number, language: Language): string {
  const hours = Math.floor(ms / HOUR)
  const [n, unit, ja] = hours < 48 ? [hours, 'hour', '時間'] : [Math.floor(hours / 24), 'day', '日']
  return language === 'ja' ? `${n} ${ja}` : `${n} ${unit}${n === 1 ? '' : 's'}`
}

const WAITS = { ja: '作業をしている間に、Velar がまた送ります。', en: 'Velar tries again while you work.' }

/** What came of the last try, and what a person can do. A network that does not carry and a login that does not hold are not the same thing to repair. */
function answerText(answer: SendAnswer, language: Language): [string, string] {
  const ja = language === 'ja'
  if (answer === 'sent') {
    return ja ? ['届きました', '順に送っているところです。数分たってから、もう一度 velar doctor を動かしてください。'] : ['it arrived', 'They are being sent one after the other. Run `velar doctor` again in a few minutes.']
  }
  if (answer === 'timeout' || answer === 'no-connection') {
    const how = answer === 'timeout' ? (ja ? '10 秒待っても返事が無い' : 'no answer within 10 seconds') : ja ? 'つながらない' : 'no connection'
    return ja
      ? [`サーバーに届いていません(通信が不安定: ${how})`, `ネットワーク、VPN、プロキシを確かめてください。${WAITS.ja}`]
      : [`it does not reach the server (the network is unstable: ${how})`, `Look at the network, a VPN or a proxy. ${WAITS.en}`]
  }
  if (answer === 401 || answer === 403) {
    return ja ? [`鍵が無効です(サーバーの返事は ${answer})`, 'velar login をやり直してください。'] : [`the key is not valid (the server answered ${answer})`, 'Run `velar login` again.']
  }
  const said = ja ? `サーバーの返事は ${answer}` : `the server answered ${answer}`
  if (answer === 429) return [said, ja ? `一度に多すぎました。することはありません。${WAITS.ja}` : `Too many at once. Nothing to do: ${WAITS.en}`]
  if (answer >= 500) return [said, ja ? `サーバーの側の問題です。この PC ですることはありません。${WAITS.ja}` : `The fault is at the server. Nothing to do on this computer: ${WAITS.en}`]
  return [said, ja ? `Velar を新しくしてください: ${UPGRADE_COMMAND}` : `Update Velar: \`${UPGRADE_COMMAND}\`.`]
}

export function reportQueueCheck(cwd: string, language: Language, config: VelarConfig | null, now: number = Date.now()): DoctorCheck {
  const velarDir = path.join(cwd, '.velar')
  const ja = language === 'ja'
  const queue = readQueue(velarDir)
  const refused = readRefused(velarDir)
  const discarded = readDiscarded(velarDir)
  const parts: string[] = []

  const since = Math.min(...queue.map((e) => Date.parse(e.requestedAt)).filter((t) => !Number.isNaN(t)))
  if (now - since > HOUR) {
    parts.push(ja ? `いちばん古いものは ${age(now - since, language)}前から待っています。` : `The oldest has been waiting for ${age(now - since, language)}.`)
    const others = queue.filter((e) => e.tenantId !== config?.orgId).length
    const last = readLastSend(velarDir)
    const [what, todo] = last ? answerText(last.result, language) : ['', '']
    if (last) parts.push(ja ? `最後に送った時(${last.at}): ${what}。` : `The last try (${last.at}): ${what}.`)
    if (!config) parts.push(ja ? 'この PC はログインしていません。velar login をすると送ります。' : 'This computer is not logged in. After `velar login` they are sent.')
    else if (others < queue.length) parts.push(last ? todo : ja ? `送った結果がまだありません。このプロジェクトで、もう一度 ${UPGRADE_COMMAND} を動かしてください。古い版のフックは、通信が遅いと送れません。` : `No try is noted. Run \`${UPGRADE_COMMAND}\` again in this project: the hook of an older version cannot send them when the network is slow.`)
    if (config && others > 0) parts.push(ja ? `${others} 件は別の組織のものです。その組織に velar login をした時に送ります。` : `${others} of them belong to another organization: they are sent after a \`velar login\` to that one.`)
  }
  const lost = refused.count + discarded.count
  if (lost > 0) {
    const last = [refused.lastAt, discarded.lastAt].filter((t) => t !== null).sort().pop()
    parts.push(
      ja
        ? `外したものと捨てたものは、ダッシュボードには出ません${last ? `(最後は ${last})` : ''}。手元の記録(.velar/events.jsonl)には残っています。`
        : `The dashboard does not show the removed and discarded ones${last ? `, the last one at ${last}` : ''}; the local log (.velar/events.jsonl) still has them.`,
    )
  }
  if (refused.count > 0) parts.push(ja ? `外したものの数が増えていくなら、Velar を新しくしてください: ${UPGRADE_COMMAND}` : `If the number of removed ones grows, update Velar: \`${UPGRADE_COMMAND}\`.`)

  const numbers = ja
    ? `ダッシュボードに送る記録: 送り待ち ${queue.length} 件、サーバーが受け取らないので外したもの ${refused.count} 件(400)、上限の ${QUEUE_MAX} 件を超えて捨てたもの ${discarded.count} 件。`
    : `Records for the dashboard: ${queue.length} waiting to be sent, ${refused.count} removed because the server refused them (400), ${discarded.count} discarded because more than ${QUEUE_MAX} were waiting.`
  return { id: 'report-queue', level: parts.length > 0 ? 'warn' : 'pass', message: [numbers, ...parts].join(ja ? '' : ' ') }
}
