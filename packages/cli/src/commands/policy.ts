import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { startedByAgent } from '../agent-shell'
import { chooseLanguage, type Language } from '../language'
import { loadPolicy, type ExceptionState, type Policy } from '../policy'
import { idleLines } from '../policy-check'
import { coreOf, MAX_REASON } from '../policy-content'
import { POLICY_FILE } from '../policy-find'
import { couldReturn, exceptionText, keptRules, mistakeText, ruleText } from '../policy-text'
import { folderKey, trustFile, writeTrust } from '../policy-trust'
import { branchOf } from '../policy-watch'

/**
 * `velar policy check` and `velar policy trust` (0.8.0).
 *
 * `trust` is for a person: it needs a terminal, and says no when an agent has
 * started it. The rules stop an agent from typing it as well (hooks-off.ts in
 * packages/rules). Neither uses the network.
 */
export interface PolicyCommandOptions {
  cwd?: string
  home?: string
  env?: NodeJS.ProcessEnv
  now?: number
  language?: Language
  isInteractive?: boolean
  prompt?: (question: string) => Promise<string>
  print?: (line: string) => void
  printError?: (line: string) => void
}

function ask(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
    let answer = ''
    rl.question(question, (text) => {
      answer = text
      rl.close()
    })
    // Also when the terminal is closed or the input ends: then nothing was said.
    rl.on('close', () => resolve(answer))
  })
}

const STATE: Record<ExceptionState, Record<Language, string>> = {
  active: { ja: '✔ 効いています', en: '✔ in effect' },
  untrusted: { ja: '－ まだ効いていません(trust の前)', en: '－ not in effect yet (before trust)' },
  expired: { ja: '⚠ 期限切れ', en: '⚠ ended' },
  'too-long': { ja: '⚠ 期限が長すぎて効きません', en: '⚠ lasts too long, not in effect' },
}

interface Say {
  ja: boolean
  language: Language
  print: (line: string) => void
  printError: (line: string) => void
}

/** Says why there is nothing to go by. true = said. */
function saidNoFile(policy: Policy | null, cwd: string, s: Say): policy is null {
  if (policy) return false
  const wrong = fs.existsSync(path.join(cwd, 'velar.yml'))
  s.print(s.ja ? `velar.yaml はありません。Velar の組み込みのルールだけで判定しています。${wrong ? 'velar.yml という名前のファイルは読みません。velar.yaml にしてください。' : ''}` : `There is no velar.yaml. Operations are judged by Velar's own rules alone.${wrong ? ' A file named velar.yml is not read: call it velar.yaml.' : ''}`)
  return true
}

function sayMistakes(policy: Policy, s: Say): void {
  for (const m of policy.mistakes) s.printError(`✖ ${mistakeText(m, s.language)}`)
  s.printError(s.ja ? `直すまで、${POLICY_FILE} は使いません。Velar の組み込みのルールで判定します。` : `Until this is put right, ${POLICY_FILE} is not used. Operations are judged by Velar's own rules.`)
  if (policy.kept.length > 0) s.printError(s.ja ? `前に人が確かめた自分のルール ${policy.kept.length} 本は、効いたままです。` : `The rules of your own that a person confirmed before (${policy.kept.length}) still hold.`)
}

function check(policy: Policy, now: number | undefined, s: Say): number {
  const { language, ja, print } = s
  print(path.join(policy.root, POLICY_FILE))
  if (policy.file === 'broken') {
    sayMistakes(policy, s)
    return 1
  }
  print('')
  const written = policy.written
  print(ja ? `足したルール: ${policy.rules.length === 0 ? 'なし' : `${policy.rules.length} 本(すぐ効きます)`}` : `Added rules: ${policy.rules.length === 0 ? 'none' : `${policy.rules.length} (in effect at once)`}`)
  for (const r of written?.rules ?? []) print(`  - ${ruleText(r, language)}`)
  for (const r of policy.kept) print(`  - ${ruleText(r, language)} ${ja ? '← ファイルから消えたか変わりましたが、trust まで効いています' : '← taken out of the file or changed, holds until trust'}`)
  if (policy.outer.length > 0) print(ja ? `  上のフォルダの velar.yaml のルール ${policy.outer.length} 本も、ここで効いています。` : `  From a velar.yaml in a folder above, ${policy.outer.length} more hold here.`)
  print(ja ? `期限つきの例外: ${policy.exceptions.length === 0 ? 'なし' : `${policy.exceptions.length} 件`}` : `Exceptions: ${policy.exceptions.length === 0 ? 'none' : policy.exceptions.length}`)
  for (const h of policy.exceptions) print(`  ${STATE[h.state][language]}  ${exceptionText(h.exception, language)}`)
  print('')

  const idle = idleLines(policy, now)
  for (const i of idle) print(ja ? `⚠ ${i.line} 行目: ${i.ja}` : `⚠ line ${i.line}: ${i.en}`)
  if (policy.kept.length > 0) print(`⚠ ${keptRules(policy.kept.length, language)}`)
  if (policy.earlier.length > 0) print(`⚠ ${couldReturn(policy.earlier.length, language)}`)
  if (policy.exceptions.some((h) => h.state === 'untrusted')) print(ja ? '⚠ 例外は、人がターミナルで velar policy trust を実行するまで効きません。' : '⚠ Exceptions have no effect until a person runs velar policy trust in a terminal.')
  if (idle.length === 0) print(ja ? '✔ 書き間違い、期限切れ、効いていない行はありません。' : '✔ No mistakes, nothing that has ended, and no line without effect.')
  return idle.length === 0 ? 0 : 1
}

// eslint-disable-next-line no-control-regex
const cleaned = (text: string): string => text.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, '').trim()

async function trust(cwd: string, o: PolicyCommandOptions, s: Say): Promise<number> {
  const { ja, language, print, printError } = s
  if (startedByAgent(o.env)) {
    printError(ja ? '✖ velar policy trust は、人がターミナルで実行します。AI エージェントの中から動かされたので、何も変えていません。\n  ご自身のターミナルを開いて、同じコマンドを実行してください。' : '✖ velar policy trust is for a person, in a terminal. This was started from inside an AI agent, so nothing was changed.\n  Open a terminal of your own and run the same command there.')
    return 1
  }
  if (!(o.isInteractive ?? Boolean(process.stdin.isTTY && process.stdout.isTTY))) {
    printError(ja ? '✖ velar policy trust は、ターミナルで直接実行してください。答えを聞けないので、何も変えていません。' : '✖ Run velar policy trust directly in a terminal. It cannot ask anything here, so nothing was changed.')
    return 1
  }
  const policy = loadPolicy(cwd, o)
  if (saidNoFile(policy, cwd, s)) return 1
  if (policy.file === 'broken') {
    sayMistakes(policy, s)
    return 1
  }
  const tooLong = policy.exceptions.filter((h) => h.state === 'too-long')
  if (tooLong.length > 0) {
    for (const i of idleLines(policy, o.now).filter((x) => tooLong.some((h) => h.line === x.line))) printError(ja ? `✖ ${i.line} 行目: ${i.ja}` : `✖ line ${i.line}: ${i.en}`)
    printError(ja ? '何も変えていません。' : 'Nothing was changed.')
    return 1
  }
  const waiting = policy.exceptions.filter((h) => h.state === 'untrusted')
  const before = new Set(policy.trusted?.rules.map(coreOf))
  const fresh = policy.written?.rules.filter((r) => !before.has(coreOf(r))) ?? []
  const over = policy.earlier
  if (waiting.length + policy.kept.length + fresh.length + over.length === 0) {
    print(ja ? '✔ 確かめることはありません。今のとおり効いています。' : '✔ There is nothing to confirm. All is in effect as it is.')
    return 0
  }

  print(path.join(policy.root, POLICY_FILE))
  if (waiting.length > 0) {
    print(ja ? `\n次の例外 ${waiting.length} 件を有効にします(ルールが弱くなります):` : `\nThis puts ${waiting.length} ${waiting.length === 1 ? 'exception' : 'exceptions'} into effect (the rules get weaker):`)
    for (const h of waiting) print(`  - ${exceptionText(h.exception, language)}`)
    const lines = new Set(waiting.map((h) => h.line))
    for (const i of idleLines(policy, o.now).filter((x) => lines.has(x.line))) print(ja ? `    ⚠ ${i.line} 行目: ${i.ja}` : `    ⚠ line ${i.line}: ${i.en}`)
  }
  if (over.length > 0) {
    print(ja ? `\n前に確かめた次の例外 ${over.length} 件を、完全にやめます(ファイルが元の中身に戻っても、効きません):` : `\nThis ends ${over.length === 1 ? 'an exception' : `${over.length} exceptions`} confirmed before, for good (also when the file gets its old content back):`)
    for (const e of over) print(`  - ${exceptionText(e, language)}`)
  }
  if (policy.kept.length > 0) {
    print(ja ? `\n次のルール ${policy.kept.length} 本を外します(ルールが弱くなります):` : `\nThis takes out ${policy.kept.length} ${policy.kept.length === 1 ? 'rule' : 'rules'} (the rules get weaker):`)
    for (const r of policy.kept) print(`  - ${ruleText(r, language)}`)
  }
  if (fresh.length > 0) {
    print(ja ? `\n次のルール ${fresh.length} 本は、もう効いています。確かめると、ファイルから消されても、次に trust するまで効き続けます:` : `\n${fresh.length === 1 ? 'This rule is' : `These ${fresh.length} rules are`} in effect already. Once confirmed, ${fresh.length === 1 ? 'it holds' : 'they hold'} until the next trust, even when taken out of the file:`)
    for (const r of fresh) print(`  - ${ruleText(r, language)}`)
  }
  print('')
  const prompt = o.prompt ?? ask
  const reason = cleaned(await prompt(ja ? '理由を1行で書いてください(手元の記録に残ります。鍵や個人の情報は書かないでください): ' : 'Why? One line (kept in a record on this computer; no keys and no personal data): '))
  if (reason === '' || reason.length > MAX_REASON) {
    printError(reason === '' ? (ja ? '✖ 理由がないので、何も変えていません。' : '✖ Without a reason nothing was changed.') : ja ? `✖ 理由は ${MAX_REASON} 文字までです。何も変えていません。` : `✖ The reason can be ${MAX_REASON} characters long. Nothing was changed.`)
    return 1
  }
  if (!/^\s*(?:y|yes|はい)\s*$/i.test(await prompt(waiting.length + policy.kept.length + fresh.length > 0 ? (ja ? '有効にしますか? [y/N] ' : 'Put it into effect? [y/N] ') : ja ? '完全にやめますか? [y/N] ' : 'End it for good? [y/N] '))) {
    print(ja ? '何も変えていません。' : 'Nothing was changed.')
    return 1
  }
  // What was read out is what is confirmed.
  if (loadPolicy(cwd, o)?.hash !== policy.hash) {
    printError(ja ? `✖ 確かめている間に ${POLICY_FILE} が変わりました。何も変えていません。もう一度実行してください。` : `✖ ${POLICY_FILE} was changed in the meantime. Nothing was changed. Run this again.`)
    return 1
  }
  const at = new Date(o.now ?? Date.now()).toISOString()
  try {
    writeTrust({ timestamp: at, type: 'policy_trust', folder: folderKey(policy.root), file: policy.hash, reason, exceptions: waiting.map((h) => h.exception), removed: policy.kept.map((r) => r.id), rules: policy.written?.rules ?? [], branch: branchOf(policy.root) }, o.home)
  } catch (err) {
    printError(ja ? `✖ 記録を書けなかったので、効いていません: ${(err as Error).message}` : `✖ The record could not be written, so nothing took effect: ${(err as Error).message}`)
    return 1
  }
  if (waiting.length > 0) print(ja ? `✔ 有効にしました。${POLICY_FILE} が1文字でも変わると、例外は止まります。元の中身に戻しても、もう一度 trust するまで効きません。` : `✔ It is in effect. When one character of ${POLICY_FILE} changes, its exceptions are off, also when it is changed back, until the next trust.`)
  else print(ja ? '✔ 記録しました。' : '✔ Done.')
  print(ja ? `  記録: ${trustFile(o.home)}(日時、理由、内容、ファイルのハッシュ ${policy.hash.slice(0, 12)}…。どこにも送りません)` : `  Record: ${trustFile(o.home)} (when, why, what, and the hash of the file ${policy.hash.slice(0, 12)}…; sent nowhere)`)
  return 0
}

export async function policyCommand(argv: string[], options: PolicyCommandOptions = {}): Promise<number> {
  const language = options.language ?? chooseLanguage().language
  const print = options.print ?? ((line: string) => console.log(line))
  const s: Say = { ja: language === 'ja', language, print, printError: options.printError ?? ((line: string) => console.error(line)) }
  const cwd = options.cwd ?? process.cwd()
  if (argv[0] === 'trust') return trust(cwd, options, s)
  const policy = loadPolicy(cwd, options)
  return saidNoFile(policy, cwd, s) ? 0 : check(policy, options.now, s)
}
