# Changelog

All notable changes to `@velar-dev/cli` are documented here. Format loosely follows [Keep a Changelog](https://keepachangelog.com/).

## 0.4.7 — 2026-10-18

Requires `@velar-dev/rules@0.3.1` and `@velar-dev/shared@0.3.1` (publish those first).

### 🔒 Security: Bash reads of `.env` and decode-and-execute are now caught (text match only)

Found by the 2026-10-18 bypass verification: in 0.4.6, 33 of 38 tested cases — including plain `cat .env` — passed through unblocked, because `env-file-protection` only applied to file tools. Full results and reproduction commands: `apps/web/docs/security/2026-10-18-bash-env-read-bypass.md`.

- New `bash-env-file-reference` (critical): a command naming a real `.env` file. Not flagged: `.env.example/.sample/.template`, `process.env`, `import.meta.env`, `dotenv`, `cp .env.example .env`.
- New `decode-and-execute` (critical): `base64 -d | sh`, `eval "$(… | base64 -d)"`, escape-encoded text piped into a shell.
- New `inline-interpreter-exec` (warn only): `python -c`, `node -e`, `sh -c`, … (critical would cause approval fatigue).
- Support table now has two axes — "does the host honour a deny" and "what do the rules recognise" — so "Bash: can block" no longer overclaims.
- All 38 cases are regression tests (`tests/bash-bypass-regression.test.ts`).

**Still not caught — and will not be by text matching:** a file name assembled at run time (`a=.en; cat ${a}v`), globs (`cat .e*`), quote/escape splitting, `python -c`/`node -e` bodies that build the name (warned only), a directory-wide `Grep`, and anything else that never spells `.env` out. Velar is a safety net against accidents and obvious patterns, **not a sandbox**; combine it with Claude Code `permissions.deny` and/or OS-level isolation.

### Upgrading

`npx @velar-dev/cli@latest init` in each project. Expect more approval prompts for commands that name `.env` — that is the intended behaviour.

### Earlier notes for 0.4.6 (documented 2026-10-18)

**Known limitation of 0.4.6, now fixed in 0.4.7:** `.env` reads via the Bash tool were not blocked.

Found by feeding 38 cases through the real `velar hook pre-tool-use` (2026-10-18). `env-file-protection` only applies to file tools (Read/Write/Edit/Grep). Bash commands are judged by text rules only, so `cat .env` and 32 other variants (base64-decode-and-run, variable expansion, globs, `python -c`/`node -e`, git indirection, `source .env`, …) pass through unblocked; only `curl file://…/.env` produced a warning. The README previously said "Try asking it to read `.env` … Velar blocks it" and the support table said "bash: can block" without this qualification; both are now corrected. Details and reproduction commands: `apps/web/docs/security/2026-10-18-bash-env-read-bypass.md`. Fixed for the text-visible forms in 0.4.7; Velar is a safety net against accidents and obvious patterns, not a sandbox.

## 0.4.6 — 2026-09-30

### Fixed: `velar hook pre-tool-use` could hang after an approve/deny decision instead of exiting

**What happened.** The terminal-prompt approval fallback (`createTtyPrompter()` in `src/approval.ts` — used when Slack/dashboard approval isn't configured, or is unreachable, for a `critical`-risk operation) opens the real controlling terminal directly (`/dev/tty` on POSIX, `CONIN$`/`CONOUT$` on Windows) as raw `fs` streams, wraps them in a `readline.Interface`, and asks the user to approve or deny. After the user answered, the code called `rl.close()` — which only closes the `readline.Interface` itself, not the streams passed into it (documented Node.js behavior). A real tty/console device never hits natural end-of-file the way a regular file does, so the underlying file descriptor stayed open as a live handle. `src/index.ts`'s entrypoint only ever sets `process.exitCode` (the recommended pattern, since it lets pending I/O flush) rather than calling `process.exit()` — so the process only exits once the event loop is fully empty. The leaked stream handle kept it from ever going empty, meaning the whole hook process could stay alive indefinitely after the user had already answered.

**Impact.** Reported from a real Linux environment: after approving or denying a critical-risk operation at the terminal prompt, the `velar hook pre-tool-use` process did not return control, appearing to hang. This is specific to the terminal-prompt fallback path — it requires an actual interactive terminal to be reached at all (Slack-configured orgs, or non-interactive/CI invocations, never exercise this code path since `createTtyPrompter()` returns `null` and the hook fails closed instead). Local decision-making (allow/block) itself was never affected — the hang, when it occurred, happened strictly after the decision was already finalized and reported.

**Fix.** `confirm()` now explicitly calls `input.destroy()` and `output.destroy()` right after the answer callback fires, alongside the existing `rl.close()`. Added a regression test (`tests/approval.test.ts`) that mocks `node:fs`/`node:readline` to assert both streams are destroyed once the question resolves — `createTtyPrompter()` itself can't be exercised directly in CI, since it requires a real attached console.

### Upgrading

No action required for Slack-configured orgs (this path is never reached). If you rely on the terminal-prompt fallback, upgrade with `npx @velar-dev/cli@latest init` in each project.

## 0.4.5 — 2026-09-06

### 🔒 Security fix: the Slack/dashboard approval request sent your real project folder name, unhashed

**What happened.** Every other network call this CLI makes — the per-operation Action Envelope (`POST /api/v1/events`) and the lifecycle milestones (`POST /api/v1/lifecycle`) — has always sent `projectPseudonym`, a per-org salted SHA-256 hash of your project folder's name (`computeProjectPseudonym()` in `wire-mapper.ts`), never the name itself. The approval-request call (`POST /api/v1/approvals`, made only when a `critical`-risk operation needs a human decision and Slack/dashboard approval is configured) was missed when that pseudonymization was built: it sent the raw `path.basename(cwd)` as `projectName`, in the clear. That value was then: stored as-is in the `ApprovalRequest` database row; rendered as-is into a labeled "プロジェクト" field on the Slack approval card, visible to everyone in that Slack channel; and rendered as-is on the dashboard's `/approvals` page.

**Impact.** Anyone with access to an org's Slack approval channel or `/approvals` dashboard page could see the literal local folder name of any project that ever triggered a critical-risk approval — a real risk if that name happens to reveal a client name, an internal codename, or anything else not meant to leave the machine. This affects every published version since Slack-based approval shipped (Phase 2) through 0.4.4. `velar test` (the self-test `init`/`doctor` run) never triggers this path (self-test runs are excluded from all network reporting, see `hook-pre-tool-use.ts`'s `isSelfTest` guard) — only a real critical-risk operation, with an account configured, actually sent this.

**Fix.** `hookPreToolUseCommand` now computes `projectPseudonym = computeProjectPseudonym(orgId, projectName)` once, up front, and uses it everywhere a project identifier crosses the network boundary — the approval-request body (`projectName` field on the wire, but now carrying the pseudonym) and the local `isTempAllowed()`/`addTempAllow()` "10-minute allow" comparison (which had to move to the same pseudonym too, since the server echoes back whatever it was sent — comparing a freshly-computed pseudonym against a raw name every time would have silently broken temp-allow). The wire field name is unchanged (still `projectName` in `ApprovalCreateRequest`) — only its value changed from a raw name to a hash — so this needs no server-side schema migration and works immediately for any CLI on this version or later, independent of when other installs upgrade.

**What this does NOT fix retroactively.** Rows already written to the `ApprovalRequest` table before this fix, and any Slack messages already posted, still contain whatever real folder name was live at the time — this release stops the leak going forward, it does not scrub history. See `docs/decisions/DECISIONS.md`'s 2026-09-06 entry for the disclosure of what's known about existing data and the plan for it.

### Added

- **`velar doctor` now summarizes local blocked/asked-for-approval counts.** New `local-activity` check reads `.velar/events.jsonl` (the same local-only log `doctor`/`test` already rely on) and reports how many operations were blocked, and how many required an approval prompt, in the last 24h and last 7 days. Purely local: nothing new is sent to the cloud — the Action Envelope reporting format is unchanged. Always `pass`; zero activity isn't a problem, it just means a new project or a quiet week.

### Upgrading

**This release fixes a real data-exposure issue — upgrade before your next critical-risk operation with Slack/dashboard approval enabled.** Run `npx @velar-dev/cli@latest init` in each project (vendoring is version-pinned by design; publishing this package alone does nothing for a project until `init` is re-run there).

## 0.4.4 — 2026-09-08

Patch release. No breaking changes.

### Added

- **`velar doctor` now summarizes local blocked/asked-for-approval counts.** New `local-activity` check reads `.velar/events.jsonl` (the same local-only log `doctor`/`test` already rely on) and reports how many operations were blocked, and how many required an approval prompt, in the last 24h and last 7 days. Purely local: nothing new is sent to the cloud — the Action Envelope reporting format is unchanged. Always `pass`; zero activity isn't a problem, it just means a new project or a quiet week.

### Upgrading

No security-relevant changes in this release. Run `npx @velar-dev/cli@latest init` in each project to pick up the new local-activity summary (vendoring is version-pinned by design; publishing this package alone does nothing for a project until `init` is re-run there — a bare `npx @velar-dev/cli@latest doctor` outside any vendored project, or once re-`init`'d, will show it).

## 0.4.3 — 2026-08-29

Patch release. No breaking changes.

### Added

- **`velar init` now suggests `velar statusline install` after a successful protection proof.** The live "🛡 Velar monitoring" status-line badge (added in 0.4.0) existed but was never surfaced anywhere in `init`'s own output, so a new user had no way to discover it short of reading `--help`. `init` now prints a one-line tip pointing at it once `velar test` has confirmed protection is actually working — still opt-in, still not auto-installed (Claude Code supports only one `statusLine` command at a time), just no longer silently undiscoverable.
- **`velar doctor` now checks whether the status-line badge is installed.** New `statusline-installed` check: `pass` if `.claude/settings.local.json`'s `statusLine` is Velar's own, `warn` (never `fail` — this doesn't affect actual protection) with the same `velar statusline install` suggestion otherwise.

### Upgrading

No security-relevant changes in this release. Run `npx @velar-dev/cli@latest init` in each project to pick up the new tip and doctor check (vendoring is version-pinned by design; publishing this package alone does nothing for a project until `init` is re-run there).

## 0.4.2 — 2026-08-22

Documentation-only release, same content as 0.4.1. No code, CLI behavior, or wire-format changes.

### Fixed

- **0.4.0 published with no README reachable on the registry.** Confirmed by querying the registry's full package document (`GET https://registry.npmjs.org/@velar-dev/cli`, top-level `readme` field — the field npmjs.com's package page actually renders) while 0.4.0 was the `latest` tag: empty, despite the tarball itself containing a correct, complete `README.md` (verified via `npm pack --dry-run`). `pnpm publish --access public` — required for this monorepo, since it's the step that rewrites each package's `workspace:*` dependency ranges (e.g. `@velar-dev/shared: workspace:*` → `@velar-dev/shared: 0.3.0`) into something `npm install` outside this workspace can resolve, which plain `npm publish`/`npm pack` cannot do — appears not to reliably send the README to the registry as part of a version's metadata, independent of the tarball's own contents.
- 0.4.1 republished with the same `pnpm publish` command in an attempt to fix this, but that release's own post-publish check queried the wrong registry endpoint (`GET .../@velar-dev/cli/<version>`, the abbreviated per-version endpoint, which — confirmed while diagnosing this — never includes `readme` for *any* version, published by any tool; only the top-level document does, and only for whatever version is currently `latest`). That check reporting "empty" therefore didn't actually establish anything about 0.4.1 specifically; call it unverified rather than confirmed-broken.
- **Fixed by changing how this release (0.4.2) was published**, not by changing any package content: `pnpm pack` (which correctly rewrites `workspace:*` — verified by inspecting the resulting tarball's `package.json`) generates the tarball, then plain `npm publish <tarball> --access public` pushes that exact tarball to the registry. Verified correctly this time using the right endpoint: the registry's top-level `readme` is populated and matches this README. `packages/PUBLISHING.md` now documents this two-step sequence, including the correct way to check it worked, as the required publish method going forward.

## 0.4.1 — 2026-08-22

Documentation-only release. No code, CLI behavior, or wire-format changes — safe to skip if you're not reading the README.

### Fixed

- **README.md now matches the current implementation.** The sends-table row for the project identifier only described it in prose ("Project pseudonym") without the actual `projectPseudonym` field name used everywhere else in that table; fixed for consistency. The phrase "zero-knowledge-contract test suite" was reader-facing copy leaking an internal test-file name into public-facing wording — reworded to "no-raw-data contract test suite" (the test file itself, `tests/zero-knowledge-contract.test.ts`, is unchanged — only the description of it changed). The "Rules (30)" section heading read as a total-rule-count claim out of context even though the very next section correctly explains 30 core + 9 special = 39; retitled to "Rules (39)" with a pointer to where the other 9 are listed. A new test (`tests/readme-rule-count.test.ts`) now derives these counts from `@velar-dev/rules`' actual `RULES` array so this can't silently drift again.
- **0.4.0's published package had no README at all on npmjs.com** (`readme` came back empty from the registry) despite the tarball itself containing a complete `README.md` — a known `pnpm publish` defect where the readme file isn't always included in the metadata sent to the registry, independent of whether it's in the tarball. This release re-verifies the tarball contents before publishing and confirms the registry actually renders the README this time.

## 0.4.0 — 2026-08-11

### Added

- **Browser-based login, merged into `velar init`.** `velar login` (and a fresh `velar init` with no account connected yet) now opens a browser to pair the CLI with your Velar account — no more copying a token out of the dashboard and pasting it into a prompt. Works by generating a random pairing session, opening `https://usevelar.com/cli-login/<session>` (falls back to printing the URL if a browser can't be opened), and polling until you click "Connect this CLI" there. In a non-interactive shell (CI, a piped/redirected invocation, no TTY) this is skipped automatically with a clear message instead of hanging — use `velar login --token <token> --org-id <org>` for scripted/CI use, or `velar login --manual` to be prompted for a token interactively instead of opening a browser. Local protection (the hook itself) has never depended on being logged in and still doesn't — an account only adds dashboard/team visibility.
- **`velar init` now proves protection on the spot.** At the end of a fresh install, `velar init` automatically runs the equivalent of `velar test` and prints a pass/fail table — 1 benign operation correctly allowed, one blocked case per rule category (6 total) — instead of just reporting that the hook was installed. A hook that's registered but silently failing (or not actually blocking anything) is worse than no hook at all; this makes that impossible to miss.
- **`velar statusline install`** — an opt-in live "🛡 Velar monitoring" segment for Claude Code's status line. Unlike a static label, it re-checks the hook installation on every render, so it goes silent or shows a warning the moment protection actually stops working, rather than just decorating the UI. Not wired into `velar init` automatically: Claude Code supports only one `statusLine` command at a time with no way to compose multiple tools' output, so auto-enabling it risked silently overwriting a statusLine you already had configured. Run it explicitly when you want it; `velar statusline install --force` overwrites an existing non-Velar statusLine if you're sure. `velar uninstall` removes a Velar-installed statusLine the same way it removes the hook.

### Upgrading

No security-relevant changes in this release — `velar doctor`'s version-currency check will still flag that a newer version is available, just without the `🔒 SECURITY UPDATE` framing 0.3.0 used. Run `npx @velar-dev/cli@latest init` in each project to pick up the new self-test-on-init and login-integration behavior (vendoring is version-pinned by design; publishing this package alone does nothing for a project until `init` is re-run there).

## 0.3.0 — 2026-08-01

### ⚠️ Behavior change you will see immediately: unrecognized tool calls now warn instead of silently passing through

**What changed:** Previously, any tool call `classify.ts` didn't have a dedicated rule for (this affected MCP tool calls first, and — before this release — also affected Claude Code's own built-in `WebFetch`/`WebSearch` tools, plus any future built-in tool Claude Code adds) was silently treated as an unmatched, no-signal operation and allowed without comment. As of 0.3.0, any such operation is classified `unclassified` and **always at least logged as a warning** — you'll start seeing lines like:

```
⚠ Velar: operation flagged as warn (unclassified-tool-default) — not blocked.
```

**Why:** This is not new caution for its own sake — it closes a real, previously-silent gap. An investigation found that MCP-routed tool calls fell through to default-allow with zero visibility; the same root cause turned out to also apply to `WebFetch`/`WebSearch` (and would apply to whatever built-in tool Claude Code ships next). Adding one more specific rule per tool only ever fixes the *last* gap found — `unclassified-tool-default` is the generalized fix that makes the *next* one warn instead of vanishing.

**What this does NOT do:** it does not block anything that wasn't already being silently allowed. `warn` means "logged, not stopped" — your existing workflows keep running exactly as before; you just now see it happening. General web browsing via `WebFetch`/`WebSearch` is explicitly never blocked (see below) — only a secret-shaped value in the destination URL/query is.

**If this is too noisy:** it isn't configurable to silence per se (by design — silence is exactly what caused the gap), but you can escalate the other direction: set `unclassifiedToolRisk: "critical"` (see below) if you want every unrecognized tool call to require approval instead of just warning.

### Added

- **`velar-self-protection` rule (critical)** — writes to Velar's own hook registration (`.claude/settings.json`/`settings.local.json`), the project-local `.velar/` directory (event log, install receipt, temp-allows), or the global `~/.velar/` directory (login token, vendored code) now require approval, the same as any other critical-risk operation. Previously nothing stopped an agent from silently rewriting its own hook config to disable Velar entirely — verified empirically before this fix (a plain `Edit` call emptying `.claude/settings.json` succeeded with zero resistance). This is a critical-risk (approval-required) rule, not a hard deny: you can still legitimately edit your own settings, and `npx velar init`/`velar uninstall` run via an agent's Bash tool are unaffected (their command text never contains a `.velar` path segment or a settings filename).
- **`web-target-secret-like` rule (critical)** — a secret-shaped value (API key prefix, Bearer token, `password=`/`token=`, etc.) embedded in a `WebFetch` URL or `WebSearch` query is now blocked. General web browsing is never affected.
- **`unclassifiedToolRisk` config** — generalizes the old `mcpUnknownToolRisk` into one knob covering both `mcp-unknown-tool-default` and `unclassified-tool-default`. Set to `"critical"` to require approval for every unrecognized tool call (MCP or otherwise) instead of just warning. The old `mcpUnknownToolRisk` field is still read as a fallback if present in an existing `~/.velar/config.json` — nothing breaks on upgrade.
- **`velar doctor`: hook-matcher-coverage check** — detects if the hook's `matcher` has been narrowed from `.*` to a subset of tools (e.g. only `Bash`), which would silently drop coverage for Read/Write/WebFetch/etc. even though the hook itself still "looks" registered.
- **`velar doctor`: version-currency check** — compares the installed (vendored) CLI version against the latest published `@velar-dev/cli` on npm and shows upgrade instructions when outdated. When the newer release fixes something security-relevant, the message is visually stronger (`🔒 SECURITY UPDATE AVAILABLE`). This check is best-effort: no network / registry-unreachable degrades to a soft warning, never a failure.
- **Subagent visibility** — when a Task-tool subagent (not the top-level session) issues a tool call, this is now recorded (`isSubagent: true` locally; a salted, non-reversible `subagentTypeHash` — never the raw subagent name — in the cloud-reported Action Envelope, matching the same privacy treatment MCP server/tool names already got).

### Fixed

- `WebFetch`/`WebSearch` (and any other unmatched built-in tool) no longer silently reaches `default-allow` — see the behavior-change note above. This is the same root cause as the MCP classification gap fixed in a prior release, generalized so it can't recur for the next new tool.
- Codex adapter: the same unmatched-tool-call gap existed in `classifyCodexPayload` and is fixed the same way.

### Upgrading

Existing installs stay on whatever version was vendored at their last `velar init` — publishing this package does nothing for a project until `velar init` is re-run there (vendoring is version-pinned by design). Run `npx @velar-dev/cli@latest init` in each project to actually pick up these fixes. `velar doctor`'s new version-currency check will tell you when this is needed going forward.

## 0.2.0 and earlier

See git history — this changelog starts at 0.3.0.
