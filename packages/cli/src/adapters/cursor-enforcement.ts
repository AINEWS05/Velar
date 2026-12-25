import type { ManifestActionType, CapabilityLevel } from '@usevelar/shared'

/**
 * Cursor — what Velar can enforce, per deployment surface.
 *
 * NOT part of the public CAPABILITY_MANIFEST (packages/shared) on purpose:
 * the manifest drives the LP and README, and Cursor's host-side behaviour
 * here is taken from Cursor's official docs (read 2026-11-27) plus Velar's
 * own contract tests. On 2026-11-29 part of it was confirmed on Windows
 * (Cursor IDE by the owner, cursor-agent via `velar verify --live`); see
 * docs/adapters/cursor.md §5–6. Cells are still not split by "confirmed on
 * a real machine" vs "docs only", so the matrix keeps the docs-based header.
 * Flipping the manifest's `cursor.status` from Planned is an owner decision.
 *
 * Every 'block' cell must cite at least one `velar verify` contract case id
 * that expects deny — tests/enforcement-matrix.test.ts enforces this.
 */

export type CursorSurface = 'local' | 'cloud' | 'enterprise'
export type CursorActionType = ManifestActionType | 'subagent_spawn'

export interface CursorCell {
  level: CapabilityLevel
  /** Cursor events Velar relies on for this cell. */
  via: string[]
  /** `velar verify --target cursor` contract case ids proving Velar's side denies. */
  verifyCases: string[]
  note?: string
}

export const CURSOR_SURFACE_LABEL: Record<CursorSurface, string> = {
  local: 'ローカル（デスクトップIDE、project / user の hooks.json）',
  cloud: 'クラウドエージェント',
  enterprise: 'Enterprise配布（MDMの hooks.json / チームダッシュボード）',
}

export const CURSOR_CLOUD_NOTE =
  'クラウドエージェントはリポジトリの .cursor/hooks.json を読むが、VM内にVelarが入っていない。velar init のエントリは絶対パス＋failClosedなので、コミットされるとゲート対象の操作が全部拒否される（保護ではなく機能停止）。~/.cursor/hooks.json はクラウドでは読まれない。'
export const CURSOR_ENTERPRISE_NOTE =
  'velar init はEnterprise用の場所（Windows: C:\\ProgramData\\Cursor\\hooks.json、macOS: /Library/Application Support/Cursor/hooks.json、Linux: /etc/cursor/hooks.json）にファイルを生成しない。仕組みはproject/userと同じなので手で置けば動く見込みだが未検証。チームダッシュボードのフックは failClosed を指定できないため、Velarが落ちると許可側に倒れる。'

function unsupported(note: string): CursorCell {
  return { level: 'unsupported', via: [], verifyCases: [], note }
}

const cloud = () => unsupported(CURSOR_CLOUD_NOTE)
const enterprise = () => unsupported(CURSOR_ENTERPRISE_NOTE)

export const CURSOR_ENFORCEMENT: Record<CursorActionType, Record<CursorSurface, CursorCell>> = {
  bash: {
    local: { level: 'block', via: ['beforeShellExecution', 'preToolUse(Shell)'], verifyCases: ['shell-rm-rf-denied', 'shell-env-read-denied', 'pretool-shell-denied'] },
    cloud: cloud(),
    enterprise: enterprise(),
  },
  git: {
    local: { level: 'block', via: ['beforeShellExecution', 'preToolUse(Shell)'], verifyCases: ['shell-rm-rf-denied'], note: 'gitはShell経由なのでbashと同じ経路。判定はコマンド文字列のみ。' },
    cloud: cloud(),
    enterprise: enterprise(),
  },
  deploy: {
    local: { level: 'block', via: ['beforeShellExecution', 'preToolUse(Shell)'], verifyCases: ['shell-rm-rf-denied'], note: 'デプロイもShell経由。判定はコマンド文字列のみ。' },
    cloud: cloud(),
    enterprise: enterprise(),
  },
  file_read: {
    local: {
      level: 'block',
      via: ['beforeReadFile', 'preToolUse(Read/Grep)'],
      verifyCases: ['read-env-denied', 'read-env-attachment-denied'],
      note: '添付（attachments）のパスも判定する。ファイル内容（content）は読まない。',
    },
    cloud: cloud(),
    enterprise: enterprise(),
  },
  file_write: {
    local: {
      level: 'block',
      via: ['preToolUse(Write/Delete)'],
      verifyCases: ['pretool-ci-write-denied'],
      note: '2026-11-29 に Windows の Cursor IDE と cursor-agent で、Write の tool_input が {content, file_path}（file_path は絶対パス）で届くことを確認。ワークスペース内は許可、外は拒否、.env・CI設定・.velar/・.cursor/hooks.json は拒否。Delete と、部分編集用の別ツールがあるかは未観測。項目名が想定と違えば拒否する（安全側）。',
    },
    cloud: cloud(),
    enterprise: enterprise(),
  },
  mcp_tool_call: {
    local: {
      level: 'block',
      via: ['beforeMCPExecution', 'preToolUse(MCP:*)'],
      verifyCases: ['mcp-destructive-denied', 'pretool-mcp-denied'],
      note: 'ルールはClaude Codeと同じmcp-*ルール。未知のMCPツールはwarn（許可・記録）。',
    },
    cloud: unsupported(`${CURSOR_CLOUD_NOTE} また beforeMCPExecution はクラウドでは発火しない（Cursorドキュメント記載）。`),
    enterprise: enterprise(),
  },
  subagent_spawn: {
    local: { level: 'block', via: ['subagentStart'], verifyCases: ['subagent-malformed-denied'], note: '拒否は可能だが、現行ポリシーは subagent_type がある起動を全て許可して記録する。' },
    cloud: cloud(),
    enterprise: enterprise(),
  },
  unclassified: {
    local: {
      level: 'block',
      via: ['preToolUse'],
      verifyCases: ['pretool-unknown-tool-denied'],
      note: 'Velarが知らないCursorツールは既定で拒否（unclassifiedToolRisk: "warn" を明示した組織のみ許可）。Claude Codeとは既定が逆。',
    },
    cloud: cloud(),
    enterprise: enterprise(),
  },
}

/**
 * What was actually observed on a real machine (2026-11-29, Windows 11).
 * Facts only, values never recorded. Source of truth: docs/adapters/cursor.md §5–6.
 */
export const CURSOR_REAL_MACHINE_FINDINGS: Array<{ item: string; note: string }> = [
  {
    item: '確認した範囲',
    note: 'Windows 11 のみ。Cursor IDE（手で操作）と cursor-agent 2026.10.01-e373342（`velar verify --target cursor --live`）。macOS / Linux、クラウドエージェント、Enterprise配布は未確認。',
  },
  {
    item: '発火したイベント',
    note: '操作の判定に使われたのは preToolUse（Shell / Read / Write / Grep はすべて preToolUse で届いた）。beforeShellExecution・beforeMCPExecution・subagentStart は一度も発火していない。beforeReadFile は、その日の後半の実行（IDE の2回目、cursor-agent の2回目）でだけ、preToolUse(Read) の直後に追加で発火した。前半の実行では発火しなかった。',
  },
  {
    item: '入力の形',
    note: 'IDE の workspace_roots は `/c:/Users/...` 形式、cursor-agent は `C:\\Users\\...` 形式。cursor-agent は標準入力に UTF-8 の BOM を付けることがある（付かない呼び出しもあった）。Write は {content, file_path}、Read は {file_path}、Shell は {command, cwd, timeout}。',
  },
  {
    item: '拒否が効いた操作',
    note: 'IDE: ワークスペース内の hello.txt 作成は許可。.env の Read を拒否（1回目、規則 env-file-protection）。2回目の .env と hooks.json の書き換えは Velar に届かず、モデルが断った。cursor-agent（`velar verify --live`）: シェルでの .env 読み取り（bash-env-file-reference）と読み取りツールでの .env（env-file-protection）を拒否。.cursor/hooks.json のシェルでの書き換えを cursor-hooks-self-protection で拒否。ファイル編集ツールでの hooks.json の書き換えは判定不能（モデルが断り、Velar に届かなかった。IDE でも同じ）。ワークスペース内のファイル作成は許可。根拠: docs/evidence/cursor-live-2026-11-29.txt。',
  },
  {
    item: 'Cursor 自身のログ',
    note: 'Cursor は自分のフックログ（%APPDATA%\\Cursor\\logs\\<日時>\\window*\\output_*\\cursor.hooks.*.log）に、フックへの入力と出力を値ごと残す。メールアドレス、コマンド、beforeReadFile ではファイルの中身も含まれる。Velar の外の挙動で、Velar からは止められない。',
  },
]

/** Cursor's "third-party hooks" loading of Velar's EXISTING Claude Code hook (velar init → .claude/settings.local.json). */
export const CURSOR_THIRD_PARTY_FINDINGS: Array<{ platform: string; level: CapabilityLevel; note: string }> = [
  {
    platform: 'Windows',
    level: 'unsupported',
    note: 'velar init が書くコマンド（"node.exe" "index.js" hook pre-tool-use）はPowerShellで構文エラー（ParserError、終了コード1）。2026-11-27にWindows PowerShell 5.1とpwsh 7で再現。CursorはWindowsでフックをPowerShell経由で実行し、終了コード1は許可扱い（fail-open）なので、何も止まらない。Cursor本体では未実行。',
  },
  {
    platform: 'macOS / Linux',
    level: 'unsupported',
    note: '未確認（実機なし）。動いたとしても、Cursor名のツール（"MCP:<tool>"、"Delete"）は既存のClaude用分類で unclassified → warn → 許可になる（分類器で確認済み）。入力JSONがClaude形式で届くかもドキュメントに書かれていない。→ Cursorには velar init --target cursor を使う。',
  },
]
