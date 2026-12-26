/**
 * Generates the "supported tools" table for packages/cli/README.md from the
 * Adapter Capability Manifest (@usevelar/shared). This is the single
 * source of truth — the README table, the LP's 対応ツール section, and any
 * future docs surface must all read from CAPABILITY_MANIFEST rather than
 * being hand-written, which is how "Claude Code / Codex / Cursor" once ended up
 * implying three supported adapters when only one actually was.
 *
 * `packages/cli/tests/support-table.test.ts` asserts the README's generated
 * block matches this function's current output — a hand-edit of the table
 * that drifts from the manifest fails the test.
 */
import { CAPABILITY_MANIFEST, type AdapterCapability, type CapabilityLevel, type RecognitionLevel } from '@usevelar/shared'

export const SUPPORT_TABLE_START_MARKER = '<!-- SUPPORT-TABLE:START (generated from packages/shared/src/capability-manifest.ts — do not hand-edit; run `pnpm --filter @usevelar/cli run gen:support-table`) -->'
export const SUPPORT_TABLE_END_MARKER = '<!-- SUPPORT-TABLE:END -->'

const STATUS_LABEL: Record<AdapterCapability['status'], string> = {
  GA: '✅ 対応済み',
  Beta: 'Beta',
  Preview: 'Preview',
  Planned: '計画中（未対応）',
  Unsupported: '非対応',
}

const ACTION_TYPE_LABEL: Record<string, string> = {
  file_read: 'ファイル読み取り',
  file_write: 'ファイル書き込み',
  bash: 'bashコマンド',
  git: 'git操作',
  deploy: 'デプロイ',
}

/** AXIS 1 — does the host honour a deny? */
const CAPABILITY_LABEL: Record<CapabilityLevel, string> = {
  block: '🛑 denyが有効（実行を止める）',
  observe: '👁 止まらない（検知・記録のみ）',
  unsupported: '—',
}

/** AXIS 2 — what do Velar's rules recognise? */
const RECOGNITION_LABEL: Record<RecognitionLevel, string> = {
  structured: '🎯 パス/操作を構造判定',
  text: '🔤 コマンド文字列の一致のみ',
  none: '—',
}

function renderAxisTable<T extends string>(
  labelOf: Record<T, string>,
  pick: (adapter: AdapterCapability, actionType: string) => T,
  newline: string,
  markMeasured = false,
): string {
  const actionTypes = Object.keys(ACTION_TYPE_LABEL)
  const header = `| ツール | ステータス | ${actionTypes.map((t) => ACTION_TYPE_LABEL[t]).join(' | ')} |`
  const divider = `| --- | --- | ${actionTypes.map(() => '---').join(' | ')} |`
  const rows = CAPABILITY_MANIFEST.map((adapter) => {
    // Measured in one environment only: marked, and explained below the table.
    const mark = markMeasured && adapter.measuredOn ? ' ※' : ''
    const cells = actionTypes.map((t) => labelOf[pick(adapter, t)] + (pick(adapter, t) === 'block' ? mark : ''))
    return `| ${adapter.displayName} | ${STATUS_LABEL[adapter.status]} | ${cells.join(' | ')} |`
  })
  return [header, divider, ...rows].join(newline)
}

/**
 * Two separate tables, on purpose: "the host will stop it if we say deny"
 * and "Velar's rules can tell it is dangerous" are independent facts. A
 * single "ブロック可" cell conflated them and let the Bash row overclaim
 * (see apps/web/docs/security/2026-10-18-bash-env-read-bypass.md).
 */
export function renderSupportTableMarkdown(newline: string = '\n'): string {
  const hostTable = renderAxisTable(CAPABILITY_LABEL, (a, t) => a.hostEnforcement[t as keyof typeof a.hostEnforcement], newline, true)
  const recTable = renderAxisTable(RECOGNITION_LABEL, (a, t) => a.ruleRecognition[t as keyof typeof a.ruleRecognition], newline)
  const measured = CAPABILITY_MANIFEST.flatMap((a) => {
    if (!a.measuredOn) return []
    const notes = (['bash', 'file_write', 'file_read'] as const).flatMap((t) => (a.notes?.[t] ? [`- **${a.displayName} / ${ACTION_TYPE_LABEL[t]}:** ${a.notes[t]}`] : []))
    return ['', `※ 実測した環境（${a.measuredOn}）での結果。ほかの版と OS（Windows を含む）は未測定。`, '', ...notes]
  })
  const notes = CAPABILITY_MANIFEST.flatMap((a) =>
    a.recognitionNotes?.bash ? [`- **${a.displayName} / bashコマンド・git・デプロイ:** ${a.recognitionNotes.bash}`] : [],
  )
  return [
    '**① ホストがdenyを守るか**（Velarが「止める」と判定したとき、エージェント側が実際に実行を止めるか）',
    '',
    hostTable,
    ...measured,
    '',
    '**② Velarのルールが何を認識するか**（そもそも危険な操作だと判定できるか。①が「止める」でも、②で認識できなければ止まりません）',
    '',
    recTable,
    ...(notes.length ? ['', ...notes] : []),
  ].join(newline)
}

export function renderSupportTableBlock(newline: string = '\n'): string {
  return [SUPPORT_TABLE_START_MARKER, '', renderSupportTableMarkdown(newline), '', SUPPORT_TABLE_END_MARKER].join(newline)
}

/**
 * Replaces the marker-delimited block inside `readmeContent` with a freshly
 * generated one. Throws if the markers aren't both present. Matches the
 * file's existing line-ending style (this repo's README.md is CRLF).
 */
export function applySupportTableToReadme(readmeContent: string): string {
  const startIdx = readmeContent.indexOf(SUPPORT_TABLE_START_MARKER)
  const endIdx = readmeContent.indexOf(SUPPORT_TABLE_END_MARKER)
  if (startIdx === -1 || endIdx === -1) {
    throw new Error('README is missing the SUPPORT-TABLE markers — cannot regenerate.')
  }
  const newline = readmeContent.includes('\r\n') ? '\r\n' : '\n'
  const before = readmeContent.slice(0, startIdx)
  const after = readmeContent.slice(endIdx + SUPPORT_TABLE_END_MARKER.length)
  return `${before}${renderSupportTableBlock(newline)}${after}`
}
