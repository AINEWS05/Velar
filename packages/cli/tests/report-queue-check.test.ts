import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ActionEnvelope } from '@usevelar/shared'
import type { VelarConfig } from '../src/config'
import type { Language } from '../src/language'
import { appendToQueue, noteLastSend, QUEUE_MAX, readDiscarded, readLastSend, readQueue, recordRefused, removeFromQueue, type SendAnswer } from '../src/queue'
import { reportQueueCheck } from '../src/report-queue-check'

/**
 * `velar doctor` is the only place where a person hears that nothing arrives at
 * the dashboard. Up to 0.7.2 it said "1000 waiting" with a check mark.
 */
const NOW = Date.parse('2026-12-30T12:00:00.000Z')
const MINUTE = 60_000
const CONFIG = { token: 'vlr_not_a_real_token_1234', orgId: 'org_mine' } as VelarConfig

let project: string
let velarDir: string
beforeEach(() => {
  project = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-waiting-'))
  velarDir = path.join(project, '.velar')
})
afterEach(() => fs.rmSync(project, { recursive: true, force: true }))

const event = (actionId: string, minutes = 0, tenantId = CONFIG.orgId) => ({ actionId, tenantId, requestedAt: new Date(NOW - minutes * MINUTE).toISOString() }) as ActionEnvelope
const wait = (id: string, minutes: number, tenantId?: string) => appendToQueue(velarDir, event(id, minutes, tenantId))
const check = (language: Language, config: VelarConfig | null = CONFIG) => reportQueueCheck(project, language, config, NOW)

describe('how long the oldest record has been waiting', () => {
  it('nothing, or less than an hour: a check mark', () => {
    expect(check('en')).toEqual({
      id: 'report-queue',
      level: 'pass',
      message: 'Records for the dashboard: 0 waiting to be sent, 0 removed because the server refused them (400), 0 discarded because more than 1000 were waiting.',
    })
    wait('a', 59)
    wait('b', 1)
    noteLastSend(velarDir, 'timeout')
    expect(check('en').level).toBe('pass')
    expect(check('ja')).toEqual({ id: 'report-queue', level: 'pass', message: 'ダッシュボードに送る記録: 送り待ち 2 件、サーバーが受け取らないので外したもの 0 件(400)、上限の 1000 件を超えて捨てたもの 0 件。' })
  })

  it.each([
    [61, '1 時間前から', 'for 1 hour.'],
    [60 * 5, '5 時間前から', 'for 5 hours.'],
    [60 * 24 * 9, '9 日前から', 'for 9 days.'],
  ])('%i minutes: a warning that says how long, how many, and what came of the last try', (minutes, ja, en) => {
    wait('b', 3)
    wait('a', minutes)
    noteLastSend(velarDir, 'timeout')
    expect(check('ja').level).toBe('warn')
    expect(check('ja').message).toContain(`送り待ち 2 件`)
    expect(check('ja').message).toContain(ja)
    expect(check('en').message).toContain('2 waiting to be sent')
    expect(check('en').message).toContain(en)
    expect(check('en').message).toContain(readLastSend(velarDir)?.at)
  })
})

describe('what the last try says, and what to do', () => {
  const UNSTABLE = { ja: 'サーバーに届いていません(通信が不安定', en: 'it does not reach the server (the network is unstable' }
  const KEY = { ja: '鍵が無効です', en: 'the key is not valid' }
  it.each<[SendAnswer, string, string, string, string]>([
    ['timeout', `${UNSTABLE.ja}: 10 秒待っても返事が無い)`, 'ネットワーク、VPN、プロキシを確かめてください', `${UNSTABLE.en}: no answer within 10 seconds)`, 'Look at the network'],
    ['no-connection', `${UNSTABLE.ja}: つながらない)`, 'ネットワーク、VPN、プロキシを確かめてください', `${UNSTABLE.en}: no connection)`, 'Look at the network'],
    [401, `${KEY.ja}(サーバーの返事は 401)`, 'velar login をやり直してください', `${KEY.en} (the server answered 401)`, 'Run `velar login` again'],
    [403, `${KEY.ja}(サーバーの返事は 403)`, 'velar login をやり直してください', `${KEY.en} (the server answered 403)`, 'Run `velar login` again'],
    [429, 'サーバーの返事は 429', '一度に多すぎました。することはありません', 'the server answered 429', 'Too many at once. Nothing to do'],
    [500, 'サーバーの返事は 500', 'サーバーの側の問題です', 'the server answered 500', 'The fault is at the server'],
    [404, 'サーバーの返事は 404', 'Velar を新しくしてください', 'the server answered 404', 'Update Velar'],
    ['sent', '届きました', '順に送っているところです', 'it arrived', 'They are being sent'],
  ])('%s', (answer, ja, jaTodo, en, enTodo) => {
    wait('a', 90)
    noteLastSend(velarDir, answer)
    expect(check('ja').message).toContain(`: ${ja}。${jaTodo}`)
    expect(check('en').message).toContain(`: ${en}. ${enTodo}`)
    // An unstable network and a key that does not hold are not mixed up.
    const network = answer === 'timeout' || answer === 'no-connection'
    const key = answer === 401 || answer === 403
    expect(check('ja').message.includes(UNSTABLE.ja)).toBe(network)
    expect(check('en').message.includes(UNSTABLE.en)).toBe(network)
    expect([check('ja').message.includes(KEY.ja), check('ja').message.includes('velar login')]).toEqual([key, key])
    expect([check('en').message.includes(KEY.en), check('en').message.includes('velar login')]).toEqual([key, key])
  })

  it('no try is noted: the hook of the project is older than this', () => {
    wait('a', 90)
    expect(check('ja').message).toContain('送った結果がまだありません')
    expect(check('en').message).toContain('Run `npx @usevelar/cli@latest init` again in this project')
  })

  it('no login, and records of another organization', () => {
    wait('a', 90)
    expect(check('ja', null).message).toContain('ログインしていません')
    expect(check('en', null).message).toContain('not logged in')
    wait('b', 90, 'org_other')
    noteLastSend(velarDir, 401)
    expect(check('en').message).toContain('Run `velar login` again. 1 of them belong to another organization')
    removeFromQueue(velarDir, 'a')
    // The try says nothing of these.
    expect(check('ja').message).toMatch(/から待っています。最後に送った時\(.*\): .*。1 件は別の組織のものです/)
  })
})

describe('what the dashboard will not show', () => {
  it('counts what the limit of the queue has discarded, and says where it still is', () => {
    for (let i = 0; i < QUEUE_MAX + 3; i++) wait(`e${i}`, 0)
    expect(readDiscarded(velarDir)).toEqual({ count: 3, lastAt: expect.stringMatching(/^\d{4}-/) })
    expect(check('en').level).toBe('warn')
    expect(check('en').message).toContain('1000 waiting to be sent, 0 removed because the server refused them (400), 3 discarded because more than 1000 were waiting.')
    expect(check('en').message).toContain('the local log (.velar/events.jsonl) still has them')
    expect(check('ja').message).toContain('上限の 1000 件を超えて捨てたもの 3 件')
    expect(check('ja').message).toContain('手元の記録(.velar/events.jsonl)には残っています')
    // Discarded while it was on its way, and taken by the server all the same.
    removeFromQueue(velarDir, 'e2', 'e3')
    expect(readDiscarded(velarDir).count).toBe(2)
    expect(readQueue(velarDir)).toHaveLength(QUEUE_MAX - 1)
  })

  it('refused ones have their sentence as before', () => {
    recordRefused(velarDir, 'x')
    fs.mkdirSync(path.join(velarDir, 'queue'), { recursive: true })
    recordRefused(velarDir, 'x')
    expect(check('en').level).toBe('warn')
    expect(check('en').message).toContain('1 removed because the server refused them (400)')
    expect(check('en').message).toContain('If the number of removed ones grows, update Velar')
  })
})

describe('the files behind it', () => {
  it('hold a time and one word or number, nothing else', () => {
    noteLastSend(velarDir, 'sent')
    // Without the folder of the queue none is made: `velar uninstall` may have removed it.
    expect(fs.existsSync(velarDir)).toBe(false)
    wait('a', 0)
    noteLastSend(velarDir, 503)
    const text = fs.readFileSync(path.join(velarDir, 'queue', 'last-send.json'), 'utf8')
    expect(JSON.parse(text)).toEqual({ at: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/), result: 503 })
    expect(text).not.toMatch(/org_|vlr_/)
  })

  it.each(['', 'null', '{', '{"at":"x","result":"sent"}', '{"at":"2026-12-30T00:00:00.000Z","result":"\\u001b[2Jhello"}', '{"count":-4}', '{"count":"9"}'])('broken or changed by hand (%s): as if there were none', (text) => {
    wait('a', 90)
    for (const file of ['last-send.json', 'discarded.json']) fs.writeFileSync(path.join(velarDir, 'queue', file), text)
    expect(readLastSend(velarDir)).toBeNull()
    expect(readDiscarded(velarDir)).toEqual({ count: 0, lastAt: null })
    expect(check('ja').message).not.toContain('hello')
  })
})
