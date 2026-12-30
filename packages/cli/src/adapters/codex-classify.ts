import type { NormalizedOperation, OperationType } from '@usevelar/shared'
import { MCP_TOOL_NAME_RE, safeStringifyToolInput } from '../classify'

export interface ClassifiedCodexPayload {
  operation: NormalizedOperation
  /**
   * apply_patch: one file_write operation per file the patch touches (every
   * `*** Add/Update/Delete File:` and `*** Move to:` line, 2026-12-20). The
   * hook judges all of them and keeps the strictest verdict. `operation` is
   * the first of them. Empty for every other tool.
   */
  patchOperations: NormalizedOperation[]
  /** Judged as well; the strictest verdict wins. An MCP tool that takes a `command` is also judged as that command. */
  alsoJudged?: NormalizedOperation[]
  /** Project working directory, if the payload provided one. */
  cwd?: string
  /** Codex's own tool_name, verbatim — 'Bash' | 'apply_patch' | anything else. Kept for callers and logs; every tool is denied the same way (hook-codex-pre-tool-use.ts, codex-deny.ts). */
  codexToolName: string
}

/** Spaces before the stars: a tool that reads patches may trim its lines. */
const APPLY_PATCH_FILE_LINE = /^[ \t]*\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

function asString(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined
}

function classifyCommand(command: string | undefined): OperationType {
  if (!command) return 'bash'
  const trimmed = command.trim()
  if (/^git\b/i.test(trimmed)) return 'git'
  if (/\b(vercel|netlify)\s+deploy\b|\bnpm\s+publish\b|\bdocker\s+push\b/i.test(trimmed)) return 'deploy'
  return 'bash'
}

/**
 * Every target path in an `apply_patch` tool_input.command's `*** Begin Patch`
 * body — the `*** Add/Update/Delete File:` lines and the `*** Move to:`
 * (rename destination) lines; never the patch content itself. Until
 * 2026-12-20 only the FIRST file line was read, so a patch whose second file
 * was a secret or git config was judged on the first, harmless file.
 */
export function extractApplyPatchPaths(patchText: string | undefined): string[] {
  if (!patchText) return []
  const out = new Set<string>()
  for (const m of patchText.replace(/\r\n/g, '\n').matchAll(APPLY_PATCH_FILE_LINE)) {
    const p = m[1].trim()
    if (p) out.add(p)
  }
  return [...out]
}

/**
 * Normalizes a Codex CLI `PreToolUse` hook payload into a NormalizedOperation.
 * Codex's payload shape (session_id, transcript_path, cwd, tool_name,
 * tool_input, permission_mode, ...) closely mirrors Claude Code's own —
 * empirically confirmed against a real installed Codex CLI, see
 * packages/cli/docs/design/codex-hook-verification.md. Never throws; any
 * unrecognized tool_name is classified `'unclassified'` (same root-cause fix
 * as classify.ts) rather than a no-signal 'bash' operation — never silently
 * default-allow.
 */
export function classifyCodexPayload(raw: unknown): ClassifiedCodexPayload {
  const payload = asRecord(raw)
  const toolName = asString(payload.tool_name) ?? ''
  const toolInput = asRecord(payload.tool_input)
  const cwd = asString(payload.cwd)
  const command = asString(toolInput.command)

  if (toolName === 'apply_patch') {
    const patchOperations: NormalizedOperation[] = extractApplyPatchPaths(command).map((p) => ({ operationType: 'file_write', path: p, cwd }))
    return { operation: patchOperations[0] ?? { operationType: 'file_write' }, patchOperations, cwd, codexToolName: toolName }
  }
  // On Windows Codex may run PowerShell (native) or bash (WSL): judge both ('auto').
  const asCommand: NormalizedOperation = { operationType: classifyCommand(command), command, shellDialect: process.platform === 'win32' ? 'auto' : 'bash', cwd }
  // The same `mcp__<server>__<tool>` names as in Claude Code (measured 2026-12-25).
  if (MCP_TOOL_NAME_RE.test(toolName.toLowerCase())) {
    return {
      operation: { operationType: 'mcp_tool_call', mcpToolName: toolName.toLowerCase(), mcpToolInputText: safeStringifyToolInput(toolInput) },
      patchOperations: [],
      alsoJudged: command ? [asCommand] : [],
      cwd,
      codexToolName: toolName,
    }
  }
  if (toolName === 'Bash' || command) {
    return {
      operation: asCommand,
      patchOperations: [],
      cwd,
      codexToolName: toolName || 'Bash',
    }
  }

  return { operation: { operationType: 'unclassified', originalToolName: toolName || undefined }, patchOperations: [], cwd, codexToolName: toolName }
}
