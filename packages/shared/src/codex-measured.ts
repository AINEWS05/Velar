/**
 * The newest version of each agent that was measured to honour Velar's deny,
 * and where. Every other version and OS, Windows included, counts as not
 * measured. Measured again with `node docs/agent-probe/measure.cjs` when an
 * agent has a new version.
 * Codex: packages/cli/docs/design/codex-hook-verification.md. Copilot CLI and
 * Grok Build: docs/adapters/copilot.md and grok.md in the development
 * repository.
 */
export const CODEX_MEASURED = 'Codex 0.180.0, Linux (WSL2), 2026-12-27'
export const COPILOT_MEASURED = 'Copilot CLI 1.0.129, Linux (WSL2), 2026-12-27'
/** 2.0 ("unified") has a new agent inside. 1.0.116, the last one of the older line, gave the same results on the same day. */
export const GROK_MEASURED = 'Grok Build 2.0.25, Linux (WSL2), 2026-12-27'
