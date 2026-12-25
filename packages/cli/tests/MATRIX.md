# CLI test matrix — 4a-1

What's covered, by which test file, and what's explicitly NOT covered by
automated tests in this environment (Windows-only CI machine — no macOS/Linux
runner available here).

## Commands × scenarios

| Scenario | init | doctor | test | uninstall |
|---|---|---|---|---|
| Fresh project, nothing exists yet | `settings-merge.test.ts` | `doctor.test.ts` | `velar-test.test.ts` | `uninstall.test.ts` |
| `settings.local.json` exists, has unrelated content | `settings-merge.test.ts` | — (same code path as fresh) | — | `uninstall.test.ts` |
| `settings.local.json` exists, has a stale (pre-current-version) Velar entry | `settings-merge.test.ts` | — | — | — |
| `settings.local.json` exists, has a pre-0.2.0 bare `velar hook pre-tool-use` entry | `settings-merge.test.ts` | `doctor.test.ts` | — | — |
| Velar entry only in the legacy shared `settings.json` (pre-4a install) | `settings-merge.test.ts` (migrates it out) | `doctor.test.ts` (warns) | — | `uninstall.test.ts` |
| `settings.json` and `settings.local.json` both exist, only one has Velar | `settings-merge.test.ts` | — | — | `uninstall.test.ts` |
| No install receipt (deleted, or truly pre-4a with no upgrade run yet) | — | `doctor.test.ts` (skips execution, warns — does not blindly execute) | `velar-test.test.ts` (fails both cases, explains why) | — |
| Install receipt present but stale (doesn't match registered command) | — | `doctor.test.ts` | — | — |
| Hook target fingerprint tampered/corrupted | `hook-selftest.test.ts` (`verifyHookTrust`) | `doctor.test.ts` (via injected trust-erroring selfTest) | `velar-test.test.ts` | — |
| Hook target path outside the trusted vendor root | `hook-selftest.test.ts` | — | — | — |
| Full round trip against the REAL built CLI, fresh `$HOME` | `clean-room-roundtrip.test.ts` — init → doctor → test → uninstall, asserts the project directory is byte-identical before/after (zero residue), and that `$HOME/.velar/vendor/` is the one intentional survivor | | | |
| npx / global / local install method differences | Covered structurally by `vendor.test.ts`'s dependency-closure walk (same code path regardless of how `velar` itself was invoked) — not re-verified per install method in 4a-1; this was the focus of the P0-1 session's E2E work (`npx init` → real production Slack block, confirmed then). Not re-run here since nothing in 4a-1 touches the vendoring/install-method logic itself beyond what's covered above. | | | |

## Explicitly not covered here

- **macOS / Linux execution.** This environment is Windows-only. `path.sep`,
  `isPathInside()`, and the shell-quoting in `vendor.ts` are written to be
  platform-neutral and are exercised on Windows paths throughout, but no
  test in this matrix has actually run on POSIX. Flag for CI once a
  Linux/macOS runner is available for this package.
- **Concurrent `velar init` runs** (two processes racing to write
  `settings.local.json` at once). Not tested; `fs.writeFileSync` is not
  atomic across processes. Low real-world likelihood (a human runs `init`
  once), noting as a residual risk rather than blocking 4a-1 on it.
- **Multi-GB or permission-denied vendor directories** (disk-full,
  read-only `$HOME`). `vendorCli()`/`writeInstallReceipt()` let `fs` errors
  propagate rather than swallowing them; `initCommand()`'s top-level
  try/catch turns that into a clean `✖ velar init failed: ...` message and
  exit 1, but no test asserts this specific path.

## Cursor adapter (2026-11-27)

| Scenario | Test file |
|---|---|
| Fresh project init → uninstall leaves the tree byte-identical | `cursor-hooks-merge.test.ts` |
| Existing hooks.json: other tools' entries/events/keys preserved; uninstall restores original bytes; re-init idempotent; post-install edits survive uninstall | `cursor-hooks-merge.test.ts` |
| Refuses invalid JSON / array / version≠1 / non-object hooks (zero residue); uninstall refuses broken file | `cursor-hooks-merge.test.ts` |
| User scope (`~/.cursor/hooks.json`, receipt in `~/.velar`) | `cursor-hooks-merge.test.ts` (temp HOME) |
| Allow/deny for all 5 events, deny-by-default inputs, no `ask`, unknown-tool opt-in | `hook-cursor.test.ts` |
| Zero-knowledge: beforeReadFile `content` / subagent `task` never logged; envelope schema-valid with agent `cursor` | `hook-cursor.test.ts` |
| Dedupe: preToolUse + beforeShellExecution / beforeMCPExecution logged once, enforced twice | `hook-cursor.test.ts` |
| Real built CLI run through PowerShell exactly as written in hooks.json (24 cases, Cursor IDE `/c:/` root form, UTF-8 BOM input, real audit-log count); tampered command not executed; failClosed removal detected | `cursor-verify.test.ts` |
| Cursor IDE / cursor-agent shapes observed 2026-11-29: `/c:/` roots, BOM stdin, Write `{content,file_path}`, in-workspace write allowed, outside / `.cursor/hooks.json` denied, log-unwritable → explained deny, debug recorder never stores values | `cursor-ide-shapes.test.ts`, `cursor-stdin.test.ts` |
| `--live` hooks.json self-protection: passes only on a logged `cursor-hooks-self-protection` deny; modified file → fail (restored); "could not judge" → fail; model declined → `inconclusive`, report not ok | `cursor-verify.test.ts` |
| `--live` orchestration with an injected agent (not logged in → skip; canary leaked → fail; version change → warn) | `cursor-verify.test.ts` |
| Every "止められる" Cursor cell cites an existing deny case; matrix doc up to date | `enforcement-matrix.test.ts` |

Not covered by automated tests: a real Cursor IDE or a logged-in `cursor-agent` (checked by hand and with `velar verify --live` on Windows on 2026-11-29, see docs/adapters/cursor.md §5–6); macOS/Linux shells.
