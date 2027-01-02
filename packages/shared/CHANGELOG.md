# Changelog

All notable changes to `@usevelar/shared` (published as `@velar-dev/shared` up to 0.4.7 / 0.3.1) are documented here. Format loosely follows [Keep a Changelog](https://keepachangelog.com/).

## 0.8.1 (2027-01-02)

Version aligned with `@usevelar/cli` 0.8.1. Nothing has changed here.

## 0.8.0 (2026-12-30)

Version aligned with `@usevelar/cli` 0.8.0. Nothing has changed here.

## 0.7.2 (2026-12-29)

Version aligned with `@usevelar/cli` 0.7.2. Nothing has changed here.

## 0.7.1 (2026-12-29)

- `CAPABILITY_MANIFEST`: the note on shell commands in Codex says what was measured on Windows. No type and no schema changed.

## 0.7.0 (2026-12-28)

- `CAPABILITY_MANIFEST`: Codex, GitHub Copilot CLI and Grok Build in the terminal are `GA`. Measured on 2026-12-27 with Codex 0.180.0, Copilot CLI 1.0.129 and Grok Build 2.0.25, on Linux (WSL2). What `GA` needs is written above the list.
- The description of the package no longer says "pre-execution approval": from 0.5.0 Velar asks nobody. No type and no schema changed.

## 0.6.0 (2026-12-26)

- The list of supported agents (`CAPABILITY_MANIFEST`) has entries for GitHub Copilot CLI and for Grok Build in the terminal, both in preview, with the version and system they were measured with. The entry `cursor` now stands for the Agents Window alone.
- Codex: measured with 0.180.0.

## 0.5.2 (2026-12-26)

Version aligned with `@usevelar/cli` 0.5.2. No change in behaviour.

## 0.5.1 (2026-12-26)

Version aligned with `@usevelar/cli` 0.5.1. No change in behaviour.

## 0.5.0

Version aligned with `@usevelar/cli` 0.5.0 (jumps from 0.3.1).

### Renamed to @usevelar/shared (2026-12-21)

Published as `@usevelar/shared` from 0.5.0, replacing `@velar-dev/shared`. The old npm account can no longer be signed into, so `@velar-dev/shared` will not be updated again. Released from GitHub Actions with npm trusted publishing and provenance.

### Added

- `askEvidenceSchema` (`ask-evidence/1`, `.strict()`): whether a command Velar asked about then ran — rule id, keyed digest, times, outcome. No field can carry the command. Velar no longer asks since 2026-12-25; the schema stays for records from earlier builds.
- `NormalizedOperation.shellDialect` and `NormalizedOperation.cwd` (in memory only; `buildVelarEvent` never copies them).

## 0.3.1 — 2026-10-18

Released together with `@velar-dev/cli@0.4.7`.

### Changed (breaking for direct consumers of the manifest)

- `AdapterCapability.capabilities` is renamed `hostEnforcement` ("does the host honour a deny?"), and a separate `ruleRecognition` ("what do Velar's rules recognise?": `structured` | `text` | `none`) is added, plus optional `recognitionNotes`. A single "can block" value conflated the two and overclaimed for Bash. New exported type: `RecognitionLevel`.

## 0.3.0 — 2026-08-01

Released together with `@velar-dev/cli@0.3.0` — see [its CHANGELOG](https://www.npmjs.com/package/@velar-dev/cli?activeTab=readme) for the full user-facing behavior change.

### Added

- `OperationType` gains `'unclassified'` (in addition to the existing `mcp_tool_call`).
- `NormalizedOperation` gains `originalToolName`, `webTargetText`, `isSubagent`, `agentType` (all in-memory-only, never persisted raw — see `redact.ts`).
- `VelarEvent` (local log) gains `unclassifiedToolName` (only ever populated for a non-MCP, non-user-defined built-in tool name) and `isSubagent`.
- `ActionEnvelope` (cloud-reported) gains `unclassifiedToolName`, `isSubagent`, and `subagentTypeHash` (a salted hash — the raw subagent name is never sent, same privacy treatment as MCP server/tool names).
- `CAPABILITY_MANIFEST` gains an `'unclassified'` action type entry for every adapter.

## 0.2.0 and earlier

See git history — this changelog starts at 0.3.0.
