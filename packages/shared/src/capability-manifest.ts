/**
 * Phase 4a-3 — Adapter Capability Manifest.
 *
 * The single source of truth for "which AI coding agent can Velar actually
 * hook, and what can it do for each operation type". The LP's 対応ツール
 * section, packages/cli's README, and package.json's `description` field
 * must all be GENERATED from (or checked against) this file — never
 * hand-written separately, which is exactly how "Claude Code, Codex,
 * Cursor" ended up in several places implying all three were currently
 * supported when only one was.
 *
 * `status` is one of GA / Beta / Preview / Planned / Unsupported — every
 * adapter must be classified as one of these, and nothing in public copy
 * should describe an adapter's support level using different words than
 * whatever this field says.
 */

import { CODEX_MEASURED, COPILOT_MEASURED, GROK_MEASURED } from './codex-measured'

/** `grok-build` is the terminal version; `cursor` is the Agents Window, which was called Cursor until 2026-11-30. */
export type AdapterId = 'claude-code' | 'codex' | 'copilot' | 'grok-build' | 'cursor'
export type ManifestActionType = 'file_read' | 'file_write' | 'bash' | 'git' | 'deploy' | 'mcp_tool_call' | 'unclassified'
export type CapabilityLevel = 'block' | 'observe' | 'unsupported'
/**
 * What Velar's own rule engine can RECOGNISE about an operation, independent
 * of whether the host agent will honour a deny. 'structured' = a normalised
 * file path / operation type is judged (e.g. the Read tool's file_path);
 * 'text' = only a command string is pattern-matched, so anything the string
 * doesn't spell out literally (assembled names, globs, interpreter bodies)
 * is invisible; 'none' = no recognition for this action type.
 */
export type RecognitionLevel = 'structured' | 'text' | 'none'
export type AdapterStatus = 'GA' | 'Beta' | 'Preview' | 'Planned' | 'Unsupported'

export interface AdapterCapability {
  id: AdapterId
  displayName: string
  status: AdapterStatus
  /** Per-action-type capability. 'block' = can prevent it before it runs. 'observe' = can see it happened but not stop it. 'unsupported' = no integration exists at all. */
  /**
   * AXIS 1 — does the HOST honour a deny? (formerly `capabilities`)
   * Per-action-type: 'block' = the host will not run the operation when the hook says deny. 'observe' = the host runs it regardless (we can only see it). 'unsupported' = no integration exists. Says nothing about whether Velar's rules would recognise a dangerous operation — see `ruleRecognition`.
   */
  hostEnforcement: Record<ManifestActionType, CapabilityLevel>
  /**
   * AXIS 2 — what do Velar's RULES recognise? A host that blocks perfectly still only blocks what the rules flag. See `RecognitionLevel`.
   */
  ruleRecognition: Record<ManifestActionType, RecognitionLevel>
  /** Free-text limits of rule recognition for a specific action type (e.g. why Bash is 'text'). Rendered next to the support table. */
  recognitionNotes?: Partial<Record<ManifestActionType, string>>
  /**
   * Free-text qualifier for a specific action type, shown alongside its
   * capability cell wherever a single block/observe/unsupported value can't
   * capture real nuance. Introduced 2026-08-01 for `mcp_tool_call`: the
   * capability cell holds the WEAKEST guarantee across all MCP tool calls
   * ('observe', since a truly unrecognized tool name is warn-only by
   * default), and the note spells out that known-dangerous name patterns and
   * secret/production-DB-like arguments DO reach 'block' via a critical
   * decision — see @usevelar/rules' mcp-* rules.
   */
  notes?: Partial<Record<ManifestActionType, string>>
  /**
   * The only environment in which `hostEnforcement` was measured. Every other
   * version and OS counts as not measured, and must be shown that way.
   */
  measuredOn?: string
}

const ALL_ACTION_TYPES: ManifestActionType[] = ['file_read', 'file_write', 'bash', 'git', 'deploy', 'mcp_tool_call', 'unclassified']

function allNone(): Record<ManifestActionType, RecognitionLevel> {
  return Object.fromEntries(ALL_ACTION_TYPES.map((t) => [t, 'none'])) as Record<ManifestActionType, RecognitionLevel>
}

function allUnsupported(): Record<ManifestActionType, CapabilityLevel> {
  return Object.fromEntries(ALL_ACTION_TYPES.map((t) => [t, 'unsupported'])) as Record<ManifestActionType, CapabilityLevel>
}

/**
 * codex: measured against real Codex CLIs, never inferred from docs (see
 * packages/cli/docs/design/codex-hook-verification.md).
 *
 *   - 0.180.0 on Linux (WSL2), 2026-12-26: the same as 0.179.0, in
 *     `codex exec`; the interactive TUI was not measured again.
 *   - 0.179.0 on Linux (WSL2), 2026-12-20 and 2026-12-25: Codex honours
 *     Velar's deny for Bash (git and deploy commands are Bash calls),
 *     apply_patch and MCP calls, in `codex exec` and the interactive TUI. With
 *     `onFailure: "block"` (0.173.0+) it also holds when the hook crashes,
 *     cannot start or takes too long.
 *   - 0.144.6 on Windows, 2026-07-31 and 2026-08-21: Bash ran although the
 *     hook said no; apply_patch was stopped, but the TUI's "retry without
 *     sandbox?" prompt let a person write the file after all.
 *   - Everything else, newer versions on Windows included: not measured.
 *
 * `hostEnforcement` states the measured environment (`measuredOn`), and every
 * place that shows it must show that too.
 *
 * Codex runs a hook only after a person has reviewed it (`/hooks`), and again
 * after every change to it; `codex exec` skips an unreviewed hook silently. In
 * a folder that Codex does not trust it loads no hook of the project at all.
 *
 * copilot, grok-build: measured on 2026-12-26 with the real agents and Velar's
 * hook, without a person at the keyboard (`copilot -p`, `grok -p`). A deploy
 * command was not tried; it is a shell command like the `git push` that was
 * stopped. The windows of both agents were not measured.
 */
export const CAPABILITY_MANIFEST: readonly AdapterCapability[] = [
  {
    id: 'claude-code',
    displayName: 'Claude Code',
    status: 'GA',
    hostEnforcement: {
      ...(Object.fromEntries(
        ALL_ACTION_TYPES.filter((t) => t !== 'mcp_tool_call' && t !== 'unclassified').map((t) => [t, 'block']),
      ) as Record<Exclude<ManifestActionType, 'mcp_tool_call' | 'unclassified'>, CapabilityLevel>),
      // 'observe' is the weakest guarantee across all MCP tool calls — a
      // genuinely unrecognized tool name only gets a warn (not a block) by
      // default. See `notes.mcp_tool_call` below for what DOES reach block.
      mcp_tool_call: 'observe',
      // Any tool call classify.ts couldn't confidently classify into a known
      // shape (e.g. a built-in tool with no dedicated branch yet, such as
      // WebFetch/WebSearch before their own rules were added) — never
      // silently default-allowed. See `notes.unclassified` below.
      unclassified: 'observe',
    },
    ruleRecognition: {
      file_read: 'structured',
      file_write: 'structured',
      bash: 'text',
      git: 'text',
      deploy: 'text',
      mcp_tool_call: 'text',
      unclassified: 'none',
    },
    recognitionNotes: {
      bash:
        'Bash/git/deployは「コマンド文字列に対する文字列ルール」でのみ判定します（rm -rf、force push、秘密情報らしき文字列、.envの名指し等）。コマンドが実行時に何を読み書きするかは理解しません。変数展開で組み立てたファイル名、glob（cat .e*）、引用符分割、python -c / node -e の内部、git経由の間接参照は認識できません。Velarはサンドボックスではありません — Claude Codeのpermissions.denyやOSレベルの隔離との併用を推奨します。',
    },
    notes: {
      mcp_tool_call:
        '既知の危険パターン（tool名にdelete/drop/purge/destroy/remove等）と、秘密情報・.env参照・本番DB接続文字列らしき引数はcritical判定（block相当）に到達します。それ以外の未知のツール呼び出しはwarn（observeのみ、既定）— unclassifiedToolRisk設定でcriticalに引き上げ可能です。',
      unclassified:
        '既知の型（file_read/file_write/bash/git/deploy/mcp_tool_call）のいずれにも分類できなかった操作です。既定はwarn（observeのみ）— unclassifiedToolRisk設定でcriticalに引き上げ可能です。将来Claude Codeが新しい組み込みツールを追加しても、無音でdefault-allowには落ちません。',
    },
  },
  {
    id: 'codex',
    displayName: 'OpenAI Codex',
    status: 'Preview',
    hostEnforcement: {
      file_read: 'unsupported',
      file_write: 'block',
      bash: 'block',
      git: 'block',
      deploy: 'block',
      mcp_tool_call: 'observe',
      unclassified: 'observe',
    },
    ruleRecognition: {
      file_read: 'none',
      file_write: 'structured',
      bash: 'text',
      git: 'text',
      deploy: 'text',
      mcp_tool_call: 'text',
      unclassified: 'none',
    },
    measuredOn: CODEX_MEASURED,
    notes: {
      file_read:
        'Codex にはファイルを読むだけの操作がなく、読み取りは Bash として届く。`cat .env` のような読み取りは Bash の列のとおり止まる。',
      file_write:
        'apply_patch の拒否を守る（codex exec で実測。対話型 TUI は 0.179.0 で実測）。Codex 0.144.6（Windows、2026-08-21）の対話型 TUI では、拒否のあとに出る「retry without sandbox?」で「1. Yes, proceed」を選ぶと、フックを回避して書き込まれた。',
      bash:
        '拒否を守る（codex exec で実測。対話型 TUI は 0.179.0 で実測）。信頼していないフォルダでは、codex exec はフックを読まずにコマンドを実行する。Codex 0.144.6（Windows、2026-07-31・2026-08-21）では守られず、コマンドが実行された。間の版と、Windows の新しい版は未測定。',
      mcp_tool_call:
        '拒否を守る（実測）。既知の危険な名前（delete / drop / purge / destroy / remove など）と、秘密情報・.env の参照・本番 DB の接続文字列らしき引数は止める。それ以外の未知のツールは警告だけ。',
      unclassified: '分類できない操作は警告だけ（記録する）。',
    },
  },
  {
    id: 'copilot',
    displayName: 'GitHub Copilot CLI',
    status: 'Preview',
    hostEnforcement: { file_read: 'block', file_write: 'block', bash: 'block', git: 'block', deploy: 'block', mcp_tool_call: 'observe', unclassified: 'observe' },
    ruleRecognition: { file_read: 'structured', file_write: 'structured', bash: 'text', git: 'text', deploy: 'text', mcp_tool_call: 'text', unclassified: 'none' },
    measuredOn: COPILOT_MEASURED,
    notes: {
      file_read: '拒否を守る（copilot -p で実測）。',
      file_write:
        '拒否を守る（copilot -p、GPT のモデルで実測。編集は patch の形で届く）。create / edit が path と file_text などを渡す形は、本物では未測定で、作った入力での試験だけ。',
      bash:
        '拒否を守る（copilot -p で実測）。フックが時間内（--target copilot で入れたフックは 60 秒、Claude Code 用のフックは既定の 30 秒）に答えないと、Copilot CLI は操作を実行する。Velar には変えられない。',
      mcp_tool_call:
        '拒否を守る（実測）。名前が危険なものと、秘密情報らしき引数は止める。それ以外の知らないツールは警告だけ。',
      unclassified: '分類できない操作は警告だけ（記録する）。',
    },
  },
  {
    id: 'grok-build',
    displayName: 'Grok Build (terminal)',
    status: 'Preview',
    hostEnforcement: { file_read: 'block', file_write: 'block', bash: 'block', git: 'block', deploy: 'block', mcp_tool_call: 'observe', unclassified: 'observe' },
    ruleRecognition: { file_read: 'structured', file_write: 'structured', bash: 'text', git: 'text', deploy: 'text', mcp_tool_call: 'text', unclassified: 'none' },
    measuredOn: GROK_MEASURED,
    notes: {
      file_read: '拒否を守る（grok -p で実測）。',
      file_write: '拒否を守る（grok -p で実測）。',
      bash:
        '拒否を守る（grok -p で実測）。フックが失敗した時と時間切れの時も止まる（init --target grok が付ける failClosed で実測）。Claude Code の設定だけで使う時は、onFailure が付いていれば同じ、と文書にある（未測定）。',
      mcp_tool_call:
        '拒否を守る（実測）。名前が危険なものと、秘密情報らしき引数は止める。それ以外の知らないツールは警告だけ。',
      unclassified: '分類できない操作は警告だけ（記録する）。',
    },
  },
  {
    id: 'cursor',
    displayName: 'Grok Build Agents Window (formerly Cursor)',
    status: 'Planned',
    hostEnforcement: allUnsupported(),
    ruleRecognition: allNone(),
  },
] as const

export function getAdapterCapability(id: AdapterId): AdapterCapability {
  const found = CAPABILITY_MANIFEST.find((a) => a.id === id)
  if (!found) throw new Error(`No capability entry for adapter "${id}"`)
  return found
}

/** True if the adapter can currently block OR observe at least one action type — i.e. there's a real, working integration today. */
export function isCurrentlySupported(id: AdapterId): boolean {
  const adapter = getAdapterCapability(id)
  return Object.values(adapter.hostEnforcement).some((c) => c === 'block' || c === 'observe')
}

/** Adapter ids with at least one 'block' or 'observe' capability today — i.e. what public copy may describe as "supported" without a coming-soon qualifier. */
export function currentlySupportedAdapterIds(): AdapterId[] {
  return CAPABILITY_MANIFEST.filter((a) => isCurrentlySupported(a.id)).map((a) => a.id)
}
