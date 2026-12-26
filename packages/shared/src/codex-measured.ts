/**
 * The one environment in which each agent was measured to honour Velar's deny.
 * Every other version and OS, Windows included, counts as not measured.
 * Codex: packages/cli/docs/design/codex-hook-verification.md. Copilot CLI and
 * Grok Build: docs/adapters/copilot.md and grok.md in the development
 * repository.
 */
export const CODEX_MEASURED = 'Codex 0.180.0, Linux (WSL2), 2026-12-26'
export const COPILOT_MEASURED = 'Copilot CLI 1.0.129, Linux (WSL2), 2026-12-26'
export const GROK_MEASURED = 'Grok Build 1.0.116, Linux (WSL2), 2026-12-26'
