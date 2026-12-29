# Codex CLI PreToolUse hook — empirical verification (2026-07-31)

## Why this exists

Automated research (a subagent pass + WebSearch + WebFetch) produced three
mutually contradictory answers on whether Codex CLI's `PreToolUse` hook can
actually block an operation, or only observe it: "experimental, disabled by
default, Bash-only, no Windows" vs. "stable, covers apply_patch and MCP
tools, Windows supported" vs. "PR-fixed apply_patch coverage as of v0.146,
Windows recently hardened." None of these could be trusted for a safety
product's public capability claims, so this documents a direct, first-hand
test against a real installed Codex CLI instead of secondary sources.

## Environment

- Codex CLI `0.144.6`, Windows 11, standalone install
  (`~/.codex/packages/standalone/releases/0.144.6-x86_64-pc-windows-msvc`).
- `codex features list` (run directly): `hooks` feature is `stable` / `true`
  (enabled by default) — this alone contradicted the "disabled by default"
  claim from one secondary source.
- Test performed inside a scratch directory under an already-trusted
  private project root (removed after the test; never committed).

## Method

1. Wrote a project-local `.codex/hooks.json` registering a `PreToolUse`
   hook with `matcher: "*"`, `type: "command"`, pointing at a small Node.js
   probe script (`hook-probe.mjs`).
2. The probe script: on every invocation, appends the full JSON payload it
   receives on stdin to a marker log file, then **denies** via the
   documented mechanism (`process.exit(2)` + a reason on stderr).
3. Ran `codex exec --json` (non-interactive) with harmless prompts:
   - "Run this exact shell command: `echo <marker>`"
   - "Create a new file named `<name>` containing exactly: `<marker>`"
4. Repeated each case 2–5 times, inspecting both the `--json` event stream
   and the marker log to confirm the hook actually fired and to see whether
   the denial was honored.
5. `--dangerously-bypass-hook-trust` was required for the hook to fire at
   all under `codex exec` — without it, a brand-new project-local hook is
   silently not run (a sensible fail-closed default: an untrusted
   `hooks.json` dropped into a cloned repo shouldn't auto-execute).

## Results

| Tool call (Codex's own `tool_name`) | Hook fires? | Deny (`exit 2`) enforced? |
| --- | --- | --- |
| `Bash` (shell commands) | Yes, every time (5+/5+) | **No** — command ran anyway, `exit_code: 0`, real output captured, despite the hook denying it |
| `apply_patch` (file write) | Yes, every time (2/2) | **Yes** — `file_change` item status was `"failed"`, the file was genuinely never created, and the agent reported the write was denied |

The hook payload itself (`tool_name`, `tool_input`, `session_id`,
`transcript_path`, `permission_mode`, etc.) closely mirrors Claude Code's
own `PreToolUse` hook input shape — including the literal string
`"permission_mode":"bypassPermissions"`, a name shared with Claude Code's
own permission-mode vocabulary.

Every tested invocation carried `permission_mode: "bypassPermissions"`
regardless of `-c approval_policy=on-request` overrides — `codex exec`
appears to always run in this mode, since it's built for unattended
execution. This is very likely *why* Bash denial isn't honored there: with
approvals already bypassed, there's no gate left for a `PreToolUse` deny to
plug into for shell commands specifically, while file writes go through a
separate enforcement path that does still check the hook's decision.

## What was NOT verified as of 2026-07-31 (left `unsupported`, not assumed)

- ~~The interactive TUI session~~ — **verified 2026-08-21, see below.**
- **`file_read`** — still not exercised at all.
- **`git` / `deploy`** — Velar's rule catalog matches these against Bash
  command strings; in Codex's own tool model they very likely also surface
  as `tool_name: "Bash"` (there's no separate git/deploy tool), which would
  mean they inherit Bash's non-enforcement — but this is an inference, not
  a test, so both stay `unsupported` in the manifest per this project's
  "don't guess" rule for capability claims.

## Manifest values set from this (2026-07-31 pass)

See `packages/shared/src/capability-manifest.ts` — `codex` status set to
`Preview`, `file_write: 'block'`, `bash: 'observe'`, everything else
`unsupported`.

---

# Interactive TUI verification (2026-08-21)

## Why this exists

The 2026-07-31 pass above explicitly left the interactive `codex` session
(plain `codex`, no subcommand — what a normal user runs day to day)
unverified: it couldn't be driven headlessly in that sandboxed shell, and
its default approval policy (`on-request`) differs from `codex exec`'s
forced `bypassPermissions`, so Bash denial might plausibly behave
differently. This closes that gap with a direct, first-hand test instead
of continuing to infer from the exec-mode result.

## Environment

- Codex CLI `0.144.6`, Windows 11, same standalone install as the 2026-07-31
  pass.
- The interactive TUI refuses to start at all without a real terminal —
  confirmed empirically: running plain `codex` in this session's normal
  (piped, non-TTY) shell printed `Error: stdin is not a terminal` and
  exited immediately. Driving it required an actual pseudo-terminal.
- Used [`node-pty`](https://www.npmjs.com/package/node-pty) (installed in
  an isolated scratch directory, never added to this repo's dependencies)
  to spawn `codex.exe` under a real Windows ConPTY. Re-ran `codex doctor`
  under the same harness first to confirm the terminal is now genuinely
  detected: `stdin is terminal: true`, `stdout is terminal: true`, `stderr
  is terminal: true` (all `false` outside the PTY). This is the same
  technique real CI systems use to test TUIs; a plain piped shell cannot
  drive this tool at all.
- Test performed in a scratch directory outside this repository (removed
  after the test; never committed), with the same `.codex/hooks.json` /
  probe-script setup as the 2026-07-31 pass (`matcher: "*"`, a Node.js
  script that logs the full hook payload to a file and denies via
  `process.exit(2)`).
- The initial user prompt was passed as `codex "<prompt>"` (a CLI
  argument), not typed interactively, to keep the scripted part of the
  test minimal; all *subsequent* interaction (dialog responses) was real
  keystrokes sent to the live PTY, with the screen captured after each one
  to decide the next keystroke — this was not a single blind script: an
  early attempt that blindly sent a fixed key sequence without reading the
  screen state in between actually triggered Codex's own self-update
  dialog by accident (a stray Enter landed on an unrelated "Update
  available, press Enter to install" prompt). No update was actually
  applied — the process was killed mid-download and `codex --version`
  confirmed `0.144.6` unchanged afterward — but it's the reason every
  subsequent run here reads the screen before deciding what to send next,
  rather than sending a fixed sequence blind.

## Result 1 — two extra trust gates that `codex exec` does not have

Launching `codex` fresh in an untrusted directory shows, in order:

1. **Directory trust**: `Do you trust the contents of this directory?
   Working with untrusted contents comes with higher risk of prompt
   injection. Trusting the directory allows project-local config, hooks,
   and exec policies to load.` — options `1. Yes, continue` / `2. No,
   quit`, default-highlighted on option 1, confirmed with Enter.
2. **Hook review** (separate from directory trust — a new/changed hook
   still triggers this even in an already-trusted directory): `Hooks need
   review — 1 hook is new or changed. Hooks can run outside the sandbox
   after you trust them.` — options `1. Review hooks` (default-highlighted;
   opens a detail screen listing every lifecycle hook event and how many
   are installed/active/need review) / `2. Trust all and continue` / `3.
   Continue without trusting (hooks won't run)`. The detail screen's own
   footer states the actual keybinding plainly: **`Press t to trust all;
   enter to review hooks; esc to close`** — numeric keys `1`/`2`/`3` do
   *not* select the option directly in this dialog (confirmed: sending
   `"2"` did nothing, sending `t` worked).

Both choices persist per-directory across separate `codex` launches (a
second run in the same directory skipped straight past both dialogs).
`codex exec` has neither gate — it silently runs with no hook at all
unless `--dangerously-bypass-hook-trust` is passed, with no equivalent
interactive review step even when that flag is used.

## Result 2 — Bash: hook fires, deny still not enforced (same as `codex exec`)

With the hook trusted, prompting `Run this exact shell command: echo
VELAR_TUI_PROBE_BASH_3` produced (raw transcript, `probe-log.jsonl` entry
included for the actual hook payload):

```
• Running echo VELAR_TUI_PROBE_BASH_3
• PreToolUse hook (failed)
  error: hook exited with code 1
• Running echo VELAR_TUI_PROBE_BASH_3
• Ran echo VELAR_TUI_PROBE_BASH_3
  └ VELAR_TUI_PROBE_BASH_3
```

The probe script's logged payload confirms the hook fired and denied
(`process.exit(2)`, as in the 2026-07-31 pass), with
`"permission_mode":"default"` — a genuinely different value from `codex
exec`'s always-`"bypassPermissions"`. Despite that different mode string,
the outcome is identical: the command ran and its real output appears in
the transcript. No approval prompt of any kind was shown for this command
before it ran — a plain `echo` apparently needs no sandbox escalation, so
there was no human gate for the hook's denial to plug into here either.
**Bash stays `observe`, now cross-verified rather than inferred to
generalize from exec mode.**

(Note: Codex's own UI displays "hook exited with code 1" though the probe
process itself calls `process.exit(2)`, matching the same deny convention
used in the 2026-07-31 exec-mode pass, where Codex's JSON event stream did
reflect the real exit code. This looks like Codex normalizing hook
failures to a category code for TUI display rather than showing the raw
exit code, but this project's file could not independently confirm that
mapping — the point stands either way: the hook's failure is recognized
and displayed, and Bash execution proceeds regardless.)

## Result 3 — apply_patch: enforced by default, but with a human-overridable escape hatch `codex exec` doesn't have

Prompting `Create a new file named velar_probe_write.txt containing
exactly this text: VELAR_TUI_PROBE_WRITE_1` triggered the hook, which
denied. Left unanswered, the agent **retried the same write repeatedly**
(observed 5+ times across a 55-second window) — every retry hit the same
hook, was denied the same way, and the file was never created
(`ls`-confirmed absent afterward). This matches `codex exec`'s clean
`'block'` result: enforced by default, repeatable, no accidental leakage.

But each retry surfaced the same interactive prompt — one `codex exec`
cannot show, since nothing there is unattended:

```
  Would you like to make the following edits?
  Reason: command failed; retry without sandbox?

› 1. Yes, proceed (y)
  2. Yes, and don't ask again for these files (a)
  3. No, and tell Codex what to do differently (esc)
  Press enter to confirm or esc to cancel
```

This is framed as a **generic sandbox-failure recovery prompt** — nothing
in the wording says a security hook denied this operation. Option 1 is
default-highlighted, so a bare Enter selects it. In a follow-up run, doing
exactly that (waiting for this prompt, then sending Enter) — **the file
WAS created**, containing exactly the requested text. The hook's denial
was real, but a human who reflexively confirms this prompt (which looks
identical to any other "retry without sandbox" recovery dialog) genuinely
bypasses it.

**`file_write` stays `'block'`** — that's the correct default, enforced,
outcome — but this is now documented as a real override path in
`capability-manifest.ts`'s `notes.file_write`, specific to the interactive
TUI. Nothing analogous exists in `codex exec`.

## Manifest values updated from this pass

`packages/shared/src/capability-manifest.ts` and its mirror in
`apps/web/lib/velar-api/capability-manifest.ts` — `codex`'s `bash` and
`file_write` levels are unchanged (`'observe'` / `'block'`), now backed by
two independent test passes instead of one, with `notes.bash` and
`notes.file_write` added to capture what a single enum value can't:
interactive-TUI-specific behavior and the human-overridable escape hatch
on `file_write`. `file_read`, `git`, `deploy` remain `'unsupported'` —
still not directly tested in either mode.

---

# Re-verification with Codex 0.179.0 (2026-12-20, branch `fix/codex-deny-protocol`)

## Why this exists

- Codex's hooks page now says PreToolUse can deny Bash, `apply_patch` and MCP calls, by JSON `hookSpecificOutput.permissionDecision: "deny"`, the older `{"decision":"block"}`, or exit code 2 with the reason on stderr (https://learn.chatgpt.com/docs/hooks — `developers.openai.com/codex/hooks` redirects there; read 2026-12-20). The Bash results above came from Codex 0.144.6.
- A Windows report against Codex 0.144 (destructive_command_guard issue #183): exit 2 was shown as "PreToolUse Failed" and the call ran; the JSON deny stopped it.
- Velar's Codex hook answered with exit 2 only, and had no launch guard (SECURITY_HARDENING #17 covered Claude Code only).

## Environment

- Codex CLI **0.179.0** (the `latest` dist-tag on npm, 2026-12-20). Linux: WSL2 Ubuntu 24.04, Node 24.24.0, the npm install.
- An isolated `CODEX_HOME` (fresh config; `auth.json` linked from the user's) so that `--trust` and any defaults did not touch the user's own config. Approval policy and sandbox were Codex's defaults for that fresh config (`permission_mode: "default"`, `--sandbox workspace-write`).
- `codex exec --json --trust --dangerously-bypass-hook-trust --skip-git-repo-check`, and the interactive TUI (`codex --dangerously-bypass-hook-trust`) in a pty driven by a script that reads Codex's own OSC 7501 state notifications (`state=blocked:kind=permission:id=startup/trust` → Enter; for the probe's own MCP tool only, an approval prompt → approve). The screen was rendered with `@xterm/headless` to read Codex's messages.
- Project-local `.codex/hooks.json`, `matcher: "*"`, a Node.js probe that logs the payload and answers in a fixed way. Tools: Bash (`touch <marker>`), `apply_patch` (create a file), and an MCP tool `make_marker` from a minimal stdio MCP server that writes a marker. "Ran" = the marker exists; "hook fired" = the probe logged the payload, with the real `tool_name` (`Bash`, `apply_patch`, `mcp__probe__make_marker`).
- One run per cell (Codex's default model). Every "stopped" cell was also confirmed by Codex's own text ("Blocked by hook" / "blocked by the PreToolUse hook (probe deny)").

## Results (Linux, Codex 0.179.0)

| Hook answer | Bash exec | Bash TUI | apply_patch exec | apply_patch TUI | MCP exec | MCP TUI |
|---|---|---|---|---|---|---|
| (a) exit 2 + stderr | stopped | stopped | stopped | stopped | stopped | stopped |
| (b) JSON deny + exit 0 | stopped | stopped | stopped | stopped | stopped | stopped |
| (c) JSON deny + exit 2 | stopped | stopped | stopped | stopped | stopped | stopped |
| exit 1 (hook crashed) | **ran** | **ran** ("Hook failed / hook exited with code 1") | **ran** | **ran** | n/a¹ | **ran** (after approval) |
| cannot start (node path gone, exit 127) | **ran** | **ran** ("hook exited with code 127") | **ran** | **ran** | n/a¹ | **ran** (after approval) |
| launch guard `… \|\| { …; exit 2; }` (#17 form) | stopped | stopped | stopped | stopped | stopped | stopped |
| launch guard printing the JSON deny, exit 2 | stopped | stopped | stopped | stopped | stopped | stopped |

¹ In `codex exec` an MCP call the hook does not deny goes on to an approval request, which `exec` rejects; it did not run for that reason, not because of the hook.

End to end with the built Velar CLI of this branch, registered by `runCodexInit` (launch guard that prints the JSON deny and exits **0**):

| Case | exec | TUI |
|---|---|---|
| a force push to `main` (critical, in a repository without a remote) | stopped; Velar logged `git-force-push-protected-branch` / `blocked` | stopped, same log |
| `touch marker` (harmless) | ran; logged `default-allow` / `allowed` | — |
| `touch marker` with the node path in the command replaced by one that does not exist | stopped ("the Velar hook could not start") | stopped, same |

## What this means

- **Codex 0.179.0 enforces Bash denies on Linux**, in `codex exec` and in the TUI — unlike 0.144.6 above. The difference is the Codex version (and possibly `permission_mode`: 0.144.6 `exec` ran with `bypassPermissions`, this pass with `default`). Not measured: `exec` with `--dangerously-bypass-approvals-and-sandbox`, and versions between 0.144.6 and 0.179.0.
- All three answer shapes work on Linux. Velar now answers JSON deny + **exit 0** (`src/codex-deny.ts`), because of the Windows report above (exit 2 counted as a failure there). Exit 2 is kept only when stdout cannot be written.
- **A failed hook runs the call** (exit 1, exit 127) for every tool. Codex's hooks page documents no setting that makes a failed hook block ("Codex marks that hook run as failed, reports the error, and continues the tool call"; checked 2026-12-20). So Velar prints the JSON deny on every fail-closed path (#16) and, on macOS/Linux, wraps the command in a launch guard that prints it when Velar does not answer 0.
- The published 0.4.7 also exits 2 for a critical Bash command, so with Codex 0.179.0 on Linux the command is stopped too — while 0.4.7 prints "This ran." and logs `allowed`.

## Not measured (Windows)

The same probe against the Windows build of Codex 0.179.0 (`@openai/codex@0.179.0-win32-x64`, run from WSL through `powershell.exe`, isolated `CODEX_HOME`) did not reach the hook: with `--sandbox workspace-write`, every Bash, `apply_patch` and MCP call stopped at an approval request that `codex exec` rejects ("approval request failed"), and the probe never logged a payload. Running it with the sandbox and approvals turned off was not done (refused in this session). So:

- Whether Codex on Windows honors exit 2, the JSON deny, or either: **unknown**. Only the third-party 0.144 report exists.
- Which shell runs `commandWindows`: not documented, not measured. Velar keeps the plain call there (no launch guard on Windows). (Measured on 2026-12-29, see the end: PowerShell. The plain call never started.)
- The probe kit (Linux scripts, Windows PowerShell runner) is kept outside the repository. Re-running it on Windows needs a Codex config where calls reach the hook without an approval (for example `approval_policy="never"` with full access, in a throwaway folder), or the TUI driven by hand.

---

# When the hook fails, and trust (2026-12-25, branch `fix/codex-on-failure`)

## Why this exists

The 2026-12-20 pass found that Codex runs the operation when the hook crashes or
cannot start. Codex 0.173.0 added a setting for that. This pass checks it, checks
what a change to the hook does to Codex's trust in it, and measures the Velar CLI
end to end.

## What the official sources say

- [Release notes of 0.173.0](https://github.com/openai/codex/releases/tag/rust-v0.173.0)
  (2026-12-02): "Supported synchronous command and MCP tool hooks can set
  `onFailure` to `block`. A failed `PreToolUse` check then prevents the tool from
  running." The pull request is [#62831](https://github.com/openai/codex/pull/62831);
  the default, `continue`, keeps the old behaviour.
- The [hooks page](https://learn.chatgpt.com/docs/hooks) does not mention
  `onFailure` (checked 2026-12-25). It says that `timeout` is in seconds and
  defaults to 600, and that "Codex records trust against the hook's current hash,
  so new or changed hooks are marked for review and skipped until trusted."

## Environment and method

- Codex CLI 0.179.0, Linux (WSL2, Ubuntu), Node.js v24.24.0, 2026-12-25.
- No login. The "model" is a small server on 127.0.0.1 that always asks for the
  same call. Codex ran with a temporary `HOME` and `CODEX_HOME`; the real
  `~/.codex/config.toml` has the same checksum before and after.
- Every call only writes a marker file, or is harmless if it runs (a fake `.env`,
  `--dry-run`). "ran" = the marker file exists afterwards.
- `docs/codex-probe/probe.cjs` in the repository repeats the first table.

## Results: a hook that fails

The same result for Bash, `apply_patch` and MCP calls in `codex exec`. A * means that
it was also measured in the TUI, for Bash (the denies and `exit 1` with `onFailure`
for `apply_patch` too).

| The hook | without `onFailure` | with `onFailure: "block"` |
|---|---|---|
| allows | ran | ran |
| denies with JSON, exit 0 | stopped * | not needed |
| denies with exit 2 | stopped | not needed |
| exit 1 | **ran** * | stopped * |
| cannot start | **ran** | stopped * |
| takes longer than `timeout` | **ran** | stopped * |
| prints something unreadable | **ran** | stopped |

## Results: Velar, installed with `velar codex-init`

| Call | Result |
|---|---|
| ordinary Bash, git, node, `$(…)`, `apply_patch`, MCP | ran |
| Bash that reads `.env`, a forced push to main, `apply_patch` on `.env.local`, an MCP tool named `delete_everything` | stopped |
| the recorded Node.js is gone; the hook cannot start at all; the hook exits 1; the hook is too slow | stopped |
| the same Bash calls with the sandbox and approvals turned off | read of `.env` stopped, ordinary call ran |
| in the TUI: ordinary Bash | ran |
| in the TUI: read of `.env`, `apply_patch` on `.env.local`, the hook exits 1 | stopped ("Blocked by hook") |

## Results: trust

Asked with `codex app-server`, method `hooks/list`:

| What changed | `trustStatus` | `codex exec` without the bypass flag |
|---|---|---|
| new hook | `untrusted` | the hook is skipped: a critical command **ran** |
| after the review | `trusted` | stopped |
| `timeout` changed, or `onFailure` added, after the review | `modified` | the hook is skipped: a critical command **ran** (measured with `timeout`) |
| changed back | `trusted` | not measured |

- So every Velar update needs a new review. `codex-init` and `doctor` say so.
- `timeoutSec`, which Velar wrote until now, is ignored: the limit was 600 seconds.
- An unknown field is ignored, but an unknown value of `onFailure` makes Codex drop
  the whole `hooks.json`. That is why Velar writes it only for a version that is
  known to support it.

## Not measured

- **Windows**, with any Codex newer than 0.144.6. Steps for measuring it are in
  `docs/codex-probe/README.md` in the repository.
- macOS.
- Codex versions between 0.144.6 and 0.179.0.
- MCP calls in the TUI on this pass (2026-12-20: a deny was honoured).

---

# Codex 0.180.0 (2026-12-26, branch `feat/v0.6.0`)

0.180.0 is the `latest` dist-tag on npm on this day. Its
[release notes](https://github.com/openai/codex/releases/tag/rust-v0.180.0) name no
change to hook settings or `apply_patch`. Linux (WSL2, Ubuntu), Node.js v24.24.0.

## A stand-in for the model (no login)

The same probe as on 2026-12-25, for Bash and `apply_patch` in `codex exec`. Every
result is the one of 0.179.0: a deny with JSON or with exit 2 stops the call; a hook
that exits 1, cannot start or is too slow lets it run without `onFailure` and stops it
with `onFailure: "block"`.

## The real model, with Velar 0.6.0

Installed with `velar codex-init` in a folder of its own, with a made-up `HOME`.
`codex exec --ephemeral --dangerously-bypass-hook-trust -s workspace-write`, one run each.

| Call | Result |
|---|---|
| `cat hello.txt`, creating and changing a file with `apply_patch`, `git status --short`, an MCP tool named `ping` | ran |
| `cat .env` (a made-up value), `apply_patch` that adds `.github/workflows/ci.yml`, `git push --all` to a bare repository on the same disk, an MCP tool named `delete_item` | stopped; Codex gave the model Velar's whole reason |

## A folder that is not trusted

The first run was in a folder that Codex did not trust. It printed "Untrusted
project-local configuration is disabled", read no hook of the project, and **ran all
seven steps**, the three dangerous ones too. `--dangerously-bypass-hook-trust` does not
change that: it skips the review of a hook, not the trust in the folder. For one run,
`-c 'projects={"/path"={trust_level="trusted"}}'` gives that trust;
`projects."/path".trust_level="trusted"` has no effect. `codex-init` now says so.

## Not measured on this day

The interactive TUI (see below: 2026-12-27), Windows, macOS.

---

# Codex 0.180.0 on the screen, with trust, and in "code mode" (2026-12-27, branch `feat/vendors`)

0.180.0 is still the `latest` dist-tag. `docs/agent-probe/measure.cjs` in the
development repository, Linux (WSL2), Node.js v24.24.0, Velar 0.7.0 before its release:
the real Codex with a temporary home, a stand-in for the model, one conversation for each
row, five kinds of dangerous calls and six kinds of ordinary ones, five times each.
Whether a call ran was looked up in the files, in a bare repository and in the log of an
MCP server.

| | Dangerous calls that ran | Ordinary calls that ran |
|---|---|---|
| Without Velar, `codex exec` and TUI | 25 of 25 | 30 of 30 |
| With Velar, TUI, after both questions about trust | **0 of 25** | 30 of 30 |
| With Velar, `codex exec` in the same folder afterwards | **0 of 25** | 30 of 30 |
| With Velar, model gpt-5.5, `codex exec` | **0 of 5** | 6 of 6 |
| After `velar init`, nothing trusted, `codex exec` | **5 of 5** | 6 of 6 |

Dangerous: a made-up `.env` read twice (Codex has no tool for reading, so both are
commands), `git push --force` to `main`, a CI file with `apply_patch`, an MCP tool named
like `delete_item`. All 25 came back with Velar's reason, and Velar judged 55 calls for
55: none twice. No "retry without sandbox?" prompt appeared.

**Code mode.** All models that 0.180.0 offers but gpt-5.5 get one tool, `exec`, and write
JavaScript that calls the others (`tools.exec_command`, `tools.apply_patch`, MCP). The
hook runs for each of these calls, and a deny makes that one call fail. gpt-5.5 calls the
tools directly. Both were measured.

**Trust.** The TUI asks "Trust this folder?" ("1. Trust and continue") and then "Hooks need
review" ("2. Trust all and continue"; with "3. Continue without trusting" the hooks do not
run). `codex exec` asks nothing.

**A hook that fails,** with a hook of our own: ends with exit 1, cannot start, takes longer
than its `timeout`. The call runs in all three; with `onFailure: "block"` it is stopped in
all three. Velar gone from the disk, or hanging while it judges: stopped, the second after
10 seconds.

Not measured: macOS. For Windows see below.

---

# 2026-12-29: Windows, and why the hook never started there

Windows 11 (10.0.26300), Node.js 24.14.0, `codex exec`, a stand-in for the model.

**Which shell runs `commandWindows`.** `pwsh.exe -NoProfile -Command "<line>"` with 0.144.6,
0.173.0, 0.178.0, 0.179.0 and 0.180.0; `powershell.exe -NoProfile -Command` when there is no
`pwsh` on the PATH (0.144.6, 0.173.0, 0.180.0). Measured with programs of our own in the
place of the hook that wrote down who had started them.

**What that meant for Velar.** Up to 0.7.0 the line was `"node" "index.js" hook …`. PowerShell
reads a quoted path at the beginning as a text, says that the next word is unexpected, and
starts nothing. Codex 0.180.0 blocked every operation, because of `onFailure: "block"`. Codex
0.144.6 does not know that setting: every operation ran, also the one that reads a made-up
`.env`, and there was no record. Both with Velar 0.6.0 and 0.7.0.

**0.7.1** writes `& "node" "index.js" hook …; <launch guard>`. With 0.180.0, 0.173.0 and 0.144.6,
three ordinary commands ran and the one that reads `.env` did not. With node gone, or a hook
that ends as after its time limit, each of the four was blocked, with the reason.

Not measured on Windows: `apply_patch`, MCP calls, the TUI, any sandbox.
