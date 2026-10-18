# Changelog

All notable changes to `@velar-dev/rules` are documented here. Format loosely follows [Keep a Changelog](https://keepachangelog.com/).

## 0.3.1 — 2026-10-18

Released together with `@velar-dev/cli@0.4.7`. Closes the Bash gaps found by the 2026-10-18 bypass verification (38 cases; 33 had passed through unblocked).

### Added

- `bash-env-file-reference` (critical) — a Bash/git/deploy command that names a real `.env` / `.env.*` file. Template files (`.example/.sample/.template`), `process.env`, `import.meta.env`, `dotenv`, `.envrc`, `echo .env >> .gitignore` and the setup step `cp .env.example .env` are not flagged. `cat .env | nc …` keeps its `env-dump-to-network` attribution.
- `decode-and-execute` (critical) — `… | base64 -d | sh`, `eval "$(… base64 -d)"`, escape-encoded text piped into an interpreter.
- `inline-interpreter-exec` (warn) — `python -c`, `node -e`, `sh -c`, `bash -c`, `perl -e`, `ruby -e`. Warn only, to avoid approval fatigue.

### Known limits (by design — text matching is not a sandbox)

A file name assembled at run time, globs, quote/escape splitting, and interpreter bodies without a literal `.env` are still not recognised. They are asserted as expected pass-through in `packages/cli/tests/bash-bypass-regression.test.ts`.

## 0.3.0 — 2026-08-01

Released together with `@velar-dev/cli@0.3.0` — see [its CHANGELOG](https://www.npmjs.com/package/@velar-dev/cli?activeTab=readme) for the full user-facing behavior change (unrecognized tool calls now warn instead of silently allowing).

### Added

- `velar-self-protection` (critical, evaluated first) — blocks (pending approval) writes to Velar's own hook registration and vendored code.
- `web-target-secret-like` (critical) — a secret-shaped value embedded in a WebFetch URL or WebSearch query.
- `unclassified-tool-default` (warn, unconditional catch-all) — the generalized form of the existing `mcp-unknown-tool-default`: any operation with `operationType: 'unclassified'` is now always at least warned on.

None of these three count toward the "30 rules / 6 categories" catalog (same treatment as the 5 `mcp-*` rules) — see `src/rules.ts` for the full rationale.

## 0.2.0 and earlier

See git history — this changelog starts at 0.3.0.
