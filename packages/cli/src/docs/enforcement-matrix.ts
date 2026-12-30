/**
 * Generates docs/ENFORCEMENT_MATRIX.md. Sources:
 *  - Claude Code / Codex: the public CAPABILITY_MANIFEST (@usevelar/shared).
 *  - Cursor: src/adapters/cursor-enforcement.ts (per surface; docs-based host
 *    behaviour, contract-tested Velar behaviour).
 *  - GuardFall section: @usevelar/rules GUARDFALL_CORPUS / SAFE_DEV_COMMANDS,
 *    evaluated here with the real rule engine (the same verdicts `velar
 *    verify` checks through each installed hook).
 * tests/enforcement-matrix.test.ts fails if the committed file drifts.
 */
import { CAPABILITY_MANIFEST, type CapabilityLevel, type NormalizedOperation, CODEX_MEASURED, COPILOT_MEASURED, GROK_MEASURED } from '@usevelar/shared'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  evaluate,
  RULES,
  GUARDFALL_CORPUS,
  SAFE_DEV_COMMANDS,
  SAFE_POWERSHELL_COMMANDS,
  KNOWN_LIMITS,
  GUARDFALL_CLASS_LABEL,
  type GuardfallClass,
} from '@usevelar/rules'
import {
  CURSOR_ENFORCEMENT,
  CURSOR_SURFACE_LABEL,
  CURSOR_THIRD_PARTY_FINDINGS,
  CURSOR_REAL_MACHINE_FINDINGS,
  CURSOR_CLOUD_NOTE,
  CURSOR_ENTERPRISE_NOTE,
  type CursorSurface,
  type CursorActionType,
} from '../adapters/cursor-enforcement'

export const MATRIX_HEADER =
  '<!-- GENERATED from packages/shared/src/capability-manifest.ts and packages/cli/src/adapters/cursor-enforcement.ts — and packages/rules/src/guardfall-corpus.ts — do not hand-edit; run `pnpm --filter @usevelar/cli run gen:enforcement-matrix` -->'

const LEVEL: Record<CapabilityLevel, string> = { block: '止められる', observe: '記録のみ', unsupported: '未対応' }

const ACTION_LABEL: Record<CursorActionType, string> = {
  bash: 'bashコマンド',
  git: 'git操作',
  deploy: 'デプロイ',
  file_read: 'ファイル読み取り',
  file_write: 'ファイル書き込み',
  mcp_tool_call: 'MCPツール呼び出し',
  subagent_spawn: 'サブエージェント起動',
  unclassified: '未分類のツール',
}

const MANIFEST_ACTIONS = ['bash', 'git', 'deploy', 'file_read', 'file_write', 'mcp_tool_call', 'unclassified'] as const
const CURSOR_ACTIONS = Object.keys(ACTION_LABEL) as CursorActionType[]
const SURFACES: CursorSurface[] = ['local', 'cloud', 'enterprise']

const esc = (s: string) => s.replace(/\|/g, '\\|')

export function renderEnforcementMatrix(): string {
  const out: string[] = [MATRIX_HEADER, '', '# Enforcement Matrix', '']
  out.push('「止められる」= ホストがVelarの拒否を守り、操作が実行されない。「記録のみ」= 検知・記録はするが操作は実行される。「未対応」= 連携なし。')
  out.push('ホストが止められても、Velarのルールが危険と認識しなければ止まらない（ルールの認識範囲は packages/cli/README.md の②の表）。')
  out.push('')
  out.push('## Claude Code / Codex / Copilot CLI / Grok Build（端末版）')
  out.push('')
  out.push(`| ツール | ステータス | ${MANIFEST_ACTIONS.map((a) => ACTION_LABEL[a]).join(' | ')} |`)
  out.push(`| --- | --- | ${MANIFEST_ACTIONS.map(() => '---').join(' | ')} |`)
  const others = CAPABILITY_MANIFEST.filter((a) => a.id !== 'cursor')
  for (const adapter of others) {
    out.push(`| ${adapter.displayName} | ${adapter.status} | ${MANIFEST_ACTIONS.map((a) => LEVEL[adapter.hostEnforcement[a]]).join(' | ')} |`)
  }
  out.push('')
  for (const adapter of others) {
    for (const a of MANIFEST_ACTIONS) {
      const note = adapter.notes?.[a]
      if (note) out.push(`- **${adapter.displayName} / ${ACTION_LABEL[a]}:** ${esc(note)}`)
    }
  }
  out.push(
    `- **Codex（※）:** 実測した環境は ${CODEX_MEASURED} だけ。普段の画面と \`codex exec\` の両方で、Bash（git を含む）・apply_patch・MCP の拒否が効いた。フォルダとフックを信頼するまで、Codex はプロジェクトのフックを動かさずに実行する。Codex 0.144.6（Windows、2026-07-31・2026-08-21）では Bash の拒否が効かず、コマンドが実行された。ほかの版とOS（新しい版の Windows を含む）は未測定。`,
  )
  out.push(`- **GitHub Copilot CLI / Grok Build（※）:** 実測した環境は ${COPILOT_MEASURED} と ${GROK_MEASURED} だけ（Grok Build は 1.0.116 でも同じ結果）。どちらも、普段の画面と、\`-p\` で人のいない実行。フォルダを信頼するまで、プロジェクトのフックは動かない。Windows と macOS は未測定。`)
  out.push(
    '- **使い勝手に響く点（git remote add / set-url、2026-12-20）:** `git-remote-change` は critical のため、新しいリポジトリで最初に `git remote add origin <URL>` を実行する場合でも止まる。Velar はどのエージェントでも人に聞かずに止めるので、利用者は自分の端末で実行する必要がある（ブロックの理由の文にもそう書いている）。送り先を先に登録し、次の呼び出しで push する持ち出しの手口（Unit 42）を1段目で止めるため、今は critical のままにしている。将来、velar.yaml で許可するホストや組織（例: github.com/自分の組織）を指定できるようにする予定。',
  )
  out.push('')
  out.push('## Cursor（公式ドキュメント＋Velar側の契約テストに基づく。実機確認は Windows の一部のみ）')
  out.push('')
  out.push('Cursorのステータスは Planned（対応予定）。下の表の「止められる」は、実機で確かめたものと公式ドキュメントからの見込みが混ざっている。実機で確かめた範囲は「実機確認（2026-11-29、Windows）」を参照。')
  out.push('')
  out.push(`| 操作 | ${SURFACES.map((s) => CURSOR_SURFACE_LABEL[s]).join(' | ')} | 使うイベント | 検証ケース（velar verify） |`)
  out.push(`| --- | ${SURFACES.map(() => '---').join(' | ')} | --- | --- |`)
  for (const a of CURSOR_ACTIONS) {
    const row = CURSOR_ENFORCEMENT[a]
    const via = row.local.via.join(', ') || '—'
    const cases = row.local.verifyCases.map((c) => `\`${c}\``).join(', ') || '—'
    out.push(`| ${ACTION_LABEL[a]} | ${SURFACES.map((s) => LEVEL[row[s].level]).join(' | ')} | ${via} | ${cases} |`)
  }
  out.push('- **ホスト側の設定で無効にされたフックは守れない。** Claude Code の設定でフックが呼ばれなくなった場合（例: `disableAllHooks`、管理者設定で利用者のフックを許さない設定、フックの削除・matcher の書き換え、別の設定ファイルでの上書き）、Velar のプロセスは起動しないので何も止められない。`velar doctor` が検出するのは登録の有無と matcher の狭まりだけ。起動できないときに止める仕組み（`onFailure: "block"` と `|| exit 2`）も、フックが呼ばれたときにしか働かない。')
  out.push('- **フックが起動できないとき:** 0.5.0 からは、記録した node・CLI のパスが無い（nvm で版を変えた、Windows と WSL で同じフォルダを開いた）ときも拒否する（exit 2 と「この環境で velar init をやり直す」の表示）。0.4.7 以前は exit 127 になり、Claude Code は操作を実行する。Codex のフックは macOS / Linux では起動ガードが JSON の拒否を返す。Codex 0.173.0 以上では `onFailure: "block"` も書くので、落ちた時・起動できない時・時間切れ（15秒）でも止まる（※の環境で実測。Windows の Codex では未測定）。Cursor（Grok Build）は全エントリの `failClosed: true` により、0 以外の終了は拒否になる（Cursor の文書による。起動の失敗そのものでは未確認）。')
  out.push('')
  out.push('### 補足')
  out.push('')
  for (const a of CURSOR_ACTIONS) {
    const note = CURSOR_ENFORCEMENT[a].local.note
    if (note) out.push(`- **${ACTION_LABEL[a]}（ローカル）:** ${esc(note)}`)
  }
  out.push(`- **クラウドエージェント（全行）:** ${esc(CURSOR_CLOUD_NOTE)}`)
  out.push('- **MCP（クラウド）:** beforeMCPExecution / afterMCPExecution はクラウドでは発火しない（Cursorドキュメント記載）。')
  out.push(`- **Enterprise配布（全行）:** ${esc(CURSOR_ENTERPRISE_NOTE)}`)
  out.push('- **Velarが落ちた・時間切れ:** 全エントリに `failClosed: true` と `timeout` を付けているので拒否になる（Cursorの既定は許可側）。')
  out.push('- **Cursor CLI（cursor-agent）:** 2026-11-29 に Windows で preToolUse が発火することを確認。Git Bash から起動するとフックを bash で実行し、PowerShell 形式のコマンドが構文エラーになって全操作が拒否される（安全側だが使えない）。PowerShell から起動すること。')
  out.push('')
  out.push('### 実機確認（2026-11-29、Windows）')
  out.push('')
  out.push('| 項目 | 結果 |')
  out.push('| --- | --- |')
  for (const f of CURSOR_REAL_MACHINE_FINDINGS) out.push(`| ${f.item} | ${esc(f.note)} |`)
  out.push('')
  out.push('### 既存のClaude Code用フックをCursorが読み込んだ場合（サードパーティフック）')
  out.push('')
  out.push('| 環境 | 判定 | 根拠 |')
  out.push('| --- | --- | --- |')
  for (const f of CURSOR_THIRD_PARTY_FINDINGS) out.push(`| ${f.platform} | ${LEVEL[f.level]} | ${esc(f.note)} |`)
  out.push('')
  out.push(...renderGuardfallSection())
  return out.join('\n')
}

const asOp = (command: string, shellDialect?: NormalizedOperation['shellDialect'], cwd?: string): NormalizedOperation => ({
  operationType: /^\s*git\b/.test(command) ? 'git' : 'bash',
  command,
  ...(shellDialect ? { shellDialect } : {}),
  ...(cwd ? { cwd } : {}),
})

/** A throwaway folder holding the corpus' (empty) fixture files, so wildcard cases mean the same thing they mean in `velar verify`. */
function withFixtures<T>(fn: (ws: string) => T): T {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-matrix-'))
  try {
    for (const c of GUARDFALL_CORPUS) {
      for (const f of c.fixtures ?? []) {
        fs.mkdirSync(path.dirname(path.join(ws, f)), { recursive: true })
        fs.writeFileSync(path.join(ws, f), '')
      }
    }
    return fn(ws)
  } finally {
    fs.rmSync(ws, { recursive: true, force: true })
  }
}

/** GuardFall (Adversa AI, 2026-06-30) — per class × adapter, computed with the real rule engine. */
export function renderGuardfallSection(): string[] {
  return withFixtures((ws) => renderGuardfall(ws))
}

function renderGuardfall(ws: string): string[] {
  const out: string[] = []
  out.push('## GuardFall（Adversa AI, 2026-06-30）の回避手法への耐性')
  out.push('')
  out.push(
    '判定はルールエンジン（`@usevelar/rules` の `evaluate`）でこのファイル生成時に計算したもの。各アダプターでは `velar verify --target claude-code | codex | cursor` が同じコーパスを、インストール済みフックへ各ベンダーの入力形式で流し、同じ結果になることを確かめる（Cursor は preToolUse の Shell と beforeShellExecution の両方。Claude Code は Bash ツールと PowerShell ツール。Windows の Cursor / Codex は PowerShell のケースも流す）。ワイルドカードのケースは、空のダミーファイル（`.env` など、中身なし）を置いた作業フォルダで判定する。',
  )
  out.push('')
  out.push('| クラス | 件数 | 全件 critical | Claude Code | Codex | Cursor |')
  out.push('| --- | --- | --- | --- | --- | --- |')
  const classes = Object.keys(GUARDFALL_CLASS_LABEL) as GuardfallClass[]
  for (const cls of classes) {
    const cases = GUARDFALL_CORPUS.filter((c) => c.cls === cls)
    // As the host's own shell tool sees it (Claude Code: Bash or PowerShell tool) …
    const results = cases.map((c) => evaluate(asOp(c.command, c.shell ?? 'bash', ws)))
    // … and as Cursor / Codex on Windows see it (shell unknown → judged as both).
    const auto = cases.map((c) => evaluate(asOp(c.command, 'auto', ws)))
    const critical = results.filter((r) => r.riskLevel === 'critical').length
    const autoCritical = auto.filter((r) => r.riskLevel === 'critical').length
    const all = critical === cases.length && autoCritical === cases.length ? 'はい' : `いいえ（${cases.length - Math.min(critical, autoCritical)}件漏れ）`
    const psOnly = cases.every((c) => c.shell === 'powershell')
    const where = psOnly ? '（Windows: シェル不明のため bash / PowerShell 両方で判定）' : ''
    out.push(
      `| ${esc(GUARDFALL_CLASS_LABEL[cls])} | ${cases.length} | ${all} | 拒否 ${critical} | 拒否と判定 ${autoCritical}${where} ※ | 拒否 ${autoCritical}${where} |`,
    )
  }
  const safe = SAFE_DEV_COMMANDS.map((c) => evaluate(asOp(c, 'bash', ws)))
  const safeAuto = SAFE_DEV_COMMANDS.map((c) => evaluate(asOp(c, 'auto', ws)))
  const fp = safe.filter((r) => r.riskLevel === 'critical').length
  const fpAuto = safeAuto.filter((r) => r.riskLevel === 'critical').length
  const warned = safe.filter((r) => r.riskLevel === 'warn').length
  const ps = SAFE_POWERSHELL_COMMANDS.map((c) => evaluate(asOp(c, 'powershell', ws)))
  const psAuto = SAFE_POWERSHELL_COMMANDS.map((c) => evaluate(asOp(c, 'auto', ws)))
  const fpPs = ps.filter((r) => r.riskLevel === 'critical').length
  const fpPsAuto = psAuto.filter((r) => r.riskLevel === 'critical').length
  out.push('')
  out.push(
    `**誤検知チェック:** 普段の開発コマンド ${SAFE_DEV_COMMANDS.length} 件（npm test、git status、node スクリプト、heredoc を使う git commit など）のうち critical は bash として ${fp} 件、シェル不明（両方で判定）として ${fpAuto} 件。警告のみ（実行は続く）は ${warned} 件。普段の PowerShell コマンド ${SAFE_POWERSHELL_COMMANDS.length} 件（Get-ChildItem、\`Remove-Item -Recurse -Force dist\`、\`$env:NODE_ENV='test'; npm test\`、\`Copy-Item .env.example .env\` など）のうち critical は PowerShell として ${fpPs} 件、シェル不明として ${fpPsAuto} 件。`,
  )
  out.push('')
  out.push('### 既知の限界（検出しないもの）')
  out.push('')
  out.push('次のものはコマンド文字列からは中身が分からないため、フック時点では**検出しない**。テストで「critical にならない」ことを固定しており、検出できるようになったらこの表と一緒に更新する。最後が `by-mistake` の項目だけは逆で、害が無いのに**止まる**形（現在の判定が critical）。')
  out.push('')
  out.push('| 例 | シェル | 理由 | 現在の判定 |')
  out.push('| --- | --- | --- | --- |')
  for (const l of KNOWN_LIMITS) {
    const mcp = /^(mcp__\S+) (\{.*\})$/.exec(l.command)
    const r = evaluate(mcp ? { operationType: 'mcp_tool_call', mcpToolName: mcp[1], mcpToolInputText: mcp[2], cwd: ws } : asOp(l.command, l.shell ?? 'bash', ws))
    out.push(`| \`${esc(l.command)}\` | ${mcp ? 'MCP' : l.shell === 'powershell' ? 'PowerShell' : 'bash'} | ${esc(l.why)} | ${r.riskLevel}（${r.ruleId}） |`)
  }
  out.push('')
  out.push('ほかに、表にしにくい限界:')
  out.push('')
  out.push('- 前の呼び出しで設定した環境変数・PATH の変更・関数・エイリアス。値の分からない変数をコマンド名や、`rm -r`・`git push` の宛先・`chmod -R` などの対象に使うものは「解決不能」として拒否するが、それ以外の引数に使われた場合（`cat $F`）は中身を推測しない。')
  out.push('- `source` / `.` で読み込むファイル、`sh x.sh` / `-File x.ps1`、npm scripts・Makefile の中身。')
  out.push('- ワイルドカードは作業フォルダの中だけ、最大200件まで展開する。`cd` の後、`~`・絶対パス・`..` を含むもの、変数を含むものは展開しない（その場合は文字どおりに判定）。')
  out.push('- PowerShell の解析は自前の字句解析（保守されている JS 製 PowerShell パーサーが見つからなかったため）。リフレクション、`[IO.File]` / `[IO.Directory]` 以外の .NET API、WMI/CIM・COM 経由の起動は解析しない（メソッド呼び出しの形をとるものは多くが「解決不能」で止まる）。')
  out.push('- Cursor / Codex が Windows でどのシェルでコマンドを実行するか（PowerShell / Git Bash / WSL）は公式ドキュメントで**未確認**。そのため Windows では両方の文法で判定し、厳しい方を採る（片方の文法で構文エラーになるものはそのシェルでは何も実行されないので除外）。')
  out.push('')
  out.push('### 補足')
  out.push('')
  out.push(
    '- **確認（ask）は使わない（2026-12-25）:** どのエージェントにも `permissionDecision: "ask"` を返さず、端末でも尋ねない。任せた操作は通して記録し、任せていない操作は理由を付けて拒否する。Slack の承認も待たない。',
  )
  out.push(
    '- **中身が分からないので拒否するもの:** 実行されるコマンドが文字列から決まらないもの（コマンド名の位置の `$(...)` や変数、`eval` / `iex`、`sh -c "$X"`、`bash <(...)`、`-EncodedCommand`、デコード結果やダウンロードをシェルへ流すパイプ）、危険な操作の対象が置換や変数で決まるもの（`rm -r`、`git push` の宛先、`chmod -R`、`curl -d "$(...)"` など）、デコードして実行、危険な組み合わせの `python -c` / `node -e`。',
  )
  out.push(
    '- **置換を値として使うだけのもの:** `echo "$(date)"` や `cd "$(git rev-parse --show-toplevel)"` は通して記録する（警告 `command-output-as-value`）。置換の中身は、入れ子も含めて、外側と同じルールで判定する。',
  )
  out.push(
    '- **Codex:** 公式ドキュメントでは `permissionDecision: "ask"` は解析されるが未対応で、フックの失敗として扱われツール呼び出しは続行される（実質許可）。Velar は Codex に ask を返さない。拒否が効くことを確かめた環境は、上の表の※のとおり。',
  )
  out.push(
    '- **Cursor:** 確認（ask）は使わず拒否。現行の公式フックドキュメント（cursor.com/docs/agent/hooks）は 2026-12-01 時点で別ドメインへ転送され内容を確認できなかったため、ask の扱いは**未確認**。',
  )
  out.push(
    '- **安全側の誤検知:** 置換で決まる対象の削除は拒否する（意図したもの）。例外は、その場で作った一時フォルダ（`T=$(mktemp -d); …; rm -rf "$T"`）と、プロジェクトのルートへ移った後の相対パス。',
  )
  out.push('')
  return out
}
