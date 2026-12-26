# @usevelar/cli

> **Renamed in 0.5.0.** Velar was published as `@velar-dev/cli` up to 0.4.7. It is now `@usevelar/cli`; `@velar-dev/cli` gets no more updates, security fixes included. If a project was set up with the old name, run `npx @usevelar/cli@latest init` there (and `codex-init` / `init --target cursor` if you use those). The new CLI recognises and replaces the old hook, and `velar doctor` tells you while a project still runs the old package. Old copies under `~/.velar/vendor/` are left alone; delete them once no project uses them.

Pre-execution approval for AI coding agents. Velar blocks dangerous operations before they run — and sees nothing else.

## What is Velar

Velar sits between an AI coding agent and your machine as a `PreToolUse` hook. It classifies every file/bash/git operation locally, blocks anything dangerous, and stays silently out of the way for everything else. It never stops to ask you a question in the middle of the work. It never reads your prompts, your file contents, or your API keys.

**Fully supported today: Claude Code**, via its `PreToolUse` hook — every operation type is genuinely blocked. **Codex CLI is Preview support**: whether Codex honours a block depends on its version and your OS. Measured with Codex 0.180.0 on Linux (WSL2), 2026-12-26: Bash commands, file writes and MCP calls are blocked. Newer Codex on Windows is not measured, and Codex 0.144.6 on Windows ran Bash commands anyway — see [Codex CLI support](#codex-cli-support-preview) below. **GitHub Copilot CLI is Preview support** (measured with 1.0.129 on Linux (WSL2), 2026-12-26). **Grok Build in the terminal is Preview support** (measured with 1.0.116 on Linux (WSL2), 2026-12-26) — see [Copilot CLI and Grok Build support](#github-copilot-cli-and-grok-build-support-preview). The Agents Window (called Cursor until 2026-11-30) is planned, not yet available.

The table below is generated from the Adapter Capability Manifest (`@usevelar/shared`'s `CAPABILITY_MANIFEST`) — it is the single source of truth for support claims across the README, the marketing site, and package descriptions, so it never drifts into overclaiming an adapter that isn't actually wired up yet.

<!-- SUPPORT-TABLE:START (generated from packages/shared/src/capability-manifest.ts — do not hand-edit; run `pnpm --filter @usevelar/cli run gen:support-table`) -->

**① ホストがdenyを守るか**（Velarが「止める」と判定したとき、エージェント側が実際に実行を止めるか）

| ツール | ステータス | ファイル読み取り | ファイル書き込み | bashコマンド | git操作 | デプロイ |
| --- | --- | --- | --- | --- | --- | --- |
| Claude Code | ✅ 対応済み | 🛑 denyが有効（実行を止める） | 🛑 denyが有効（実行を止める） | 🛑 denyが有効（実行を止める） | 🛑 denyが有効（実行を止める） | 🛑 denyが有効（実行を止める） |
| OpenAI Codex | Preview | — | 🛑 denyが有効（実行を止める） ※ | 🛑 denyが有効（実行を止める） ※ | 🛑 denyが有効（実行を止める） ※ | 🛑 denyが有効（実行を止める） ※ |
| GitHub Copilot CLI | Preview | 🛑 denyが有効（実行を止める） ※ | 🛑 denyが有効（実行を止める） ※ | 🛑 denyが有効（実行を止める） ※ | 🛑 denyが有効（実行を止める） ※ | 🛑 denyが有効（実行を止める） ※ |
| Grok Build (terminal) | Preview | 🛑 denyが有効（実行を止める） ※ | 🛑 denyが有効（実行を止める） ※ | 🛑 denyが有効（実行を止める） ※ | 🛑 denyが有効（実行を止める） ※ | 🛑 denyが有効（実行を止める） ※ |
| Grok Build Agents Window (formerly Cursor) | 計画中（未対応） | — | — | — | — | — |

※ 実測した環境（Codex 0.180.0, Linux (WSL2), 2026-12-26）での結果。ほかの版と OS（Windows を含む）は未測定。

- **OpenAI Codex / bashコマンド:** 拒否を守る（codex exec で実測。対話型 TUI は 0.179.0 で実測）。信頼していないフォルダでは、codex exec はフックを読まずにコマンドを実行する。Codex 0.144.6（Windows、2026-07-31・2026-08-21）では守られず、コマンドが実行された。間の版と、Windows の新しい版は未測定。
- **OpenAI Codex / ファイル書き込み:** apply_patch の拒否を守る（codex exec で実測。対話型 TUI は 0.179.0 で実測）。Codex 0.144.6（Windows、2026-08-21）の対話型 TUI では、拒否のあとに出る「retry without sandbox?」で「1. Yes, proceed」を選ぶと、フックを回避して書き込まれた。
- **OpenAI Codex / ファイル読み取り:** Codex にはファイルを読むだけの操作がなく、読み取りは Bash として届く。`cat .env` のような読み取りは Bash の列のとおり止まる。

※ 実測した環境（Copilot CLI 1.0.129, Linux (WSL2), 2026-12-26）での結果。ほかの版と OS（Windows を含む）は未測定。

- **GitHub Copilot CLI / bashコマンド:** 拒否を守る（copilot -p で実測）。フックが時間内（--target copilot で入れたフックは 60 秒、Claude Code 用のフックは既定の 30 秒）に答えないと、Copilot CLI は操作を実行する。Velar には変えられない。
- **GitHub Copilot CLI / ファイル書き込み:** 拒否を守る（copilot -p、GPT のモデルで実測。編集は patch の形で届く）。create / edit が path と file_text などを渡す形は、本物では未測定で、作った入力での試験だけ。
- **GitHub Copilot CLI / ファイル読み取り:** 拒否を守る（copilot -p で実測）。

※ 実測した環境（Grok Build 1.0.116, Linux (WSL2), 2026-12-26）での結果。ほかの版と OS（Windows を含む）は未測定。

- **Grok Build (terminal) / bashコマンド:** 拒否を守る（grok -p で実測）。フックが失敗した時と時間切れの時も止まる（init --target grok が付ける failClosed で実測）。Claude Code の設定だけで使う時は、onFailure が付いていれば同じ、と文書にある（未測定）。
- **Grok Build (terminal) / ファイル書き込み:** 拒否を守る（grok -p で実測）。
- **Grok Build (terminal) / ファイル読み取り:** 拒否を守る（grok -p で実測）。

**② Velarのルールが何を認識するか**（そもそも危険な操作だと判定できるか。①が「止める」でも、②で認識できなければ止まりません）

| ツール | ステータス | ファイル読み取り | ファイル書き込み | bashコマンド | git操作 | デプロイ |
| --- | --- | --- | --- | --- | --- | --- |
| Claude Code | ✅ 対応済み | 🎯 パス/操作を構造判定 | 🎯 パス/操作を構造判定 | 🔤 コマンド文字列の一致のみ | 🔤 コマンド文字列の一致のみ | 🔤 コマンド文字列の一致のみ |
| OpenAI Codex | Preview | — | 🎯 パス/操作を構造判定 | 🔤 コマンド文字列の一致のみ | 🔤 コマンド文字列の一致のみ | 🔤 コマンド文字列の一致のみ |
| GitHub Copilot CLI | Preview | 🎯 パス/操作を構造判定 | 🎯 パス/操作を構造判定 | 🔤 コマンド文字列の一致のみ | 🔤 コマンド文字列の一致のみ | 🔤 コマンド文字列の一致のみ |
| Grok Build (terminal) | Preview | 🎯 パス/操作を構造判定 | 🎯 パス/操作を構造判定 | 🔤 コマンド文字列の一致のみ | 🔤 コマンド文字列の一致のみ | 🔤 コマンド文字列の一致のみ |
| Grok Build Agents Window (formerly Cursor) | 計画中（未対応） | — | — | — | — | — |

- **Claude Code / bashコマンド・git・デプロイ:** Bash/git/deployは「コマンド文字列に対する文字列ルール」でのみ判定します（rm -rf、force push、秘密情報らしき文字列、.envの名指し等）。コマンドが実行時に何を読み書きするかは理解しません。変数展開で組み立てたファイル名、glob（cat .e*）、引用符分割、python -c / node -e の内部、git経由の間接参照は認識できません。Velarはサンドボックスではありません — Claude Codeのpermissions.denyやOSレベルの隔離との併用を推奨します。

<!-- SUPPORT-TABLE:END -->

## Look before you install (0.5.1+)

Three commands show what Velar does before you add it to a project. They need no login, use no network (`npx` itself downloads the package the first time), and run none of the commands they talk about.

```bash
npx @usevelar/cli replay --summary          # your last 30 days, judged with today's rules
npx @usevelar/cli demo                      # four commands in a throw-away folder: three stopped, one not
npx @usevelar/cli explain "rm -rf ~"        # which rule, why, and what to do instead
```

- **`replay [--days 30] [--summary]`** reads the conversation logs that Claude Code (`~/.claude/projects`) and Codex (`~/.codex/sessions`) keep on your machine, and shows what would have been stopped. It only reads; it writes no file. Of a command it prints the words that are on a fixed list of well-known commands and options; everything else — names, folders, addresses, keys — is shown as `…`. `--summary` prints numbers and rule names only. "Would have been stopped" does not mean dangerous: the rules also stop things by mistake. Rules that look at files or at git use their state of now.
- **`demo`** makes a folder with a fake project in your temporary folder, judges four commands, and removes that folder again.
- **`explain "<command>" [--json]`** prints the rule, the reason and another way to do it, in Japanese and English.

The log formats belong to Claude Code and Codex and can change. What cannot be read is counted and said, not left out silently. Checked with Claude Code 2.1.353 and 2.1.358, and Codex 0.179.0, on Linux (WSL2), 2026-12-25. The logs of Copilot CLI and Grok Build are not read.

## Quick Start

Get a first blocked-operation demo running in about 60 seconds.

```bash
# 1. Install and self-test (no global install needed)
npx @usevelar/cli init

# 2. Just use Claude Code as normal
claude
```

`init` writes a `PreToolUse` hook into `.claude/settings.local.json` for the current project (never the shared, git-committed `settings.json` — see [Hook registration](#how-it-works) below for why), then runs a built-in self-test to prove it actually blocks. `init` stays inside the terminal: it opens no browser, uses no network, asks nothing and waits for nothing (the first time, `npx` itself downloads the package and asks before it does; 0.5.0+, `init --manual` is still accepted and does the same).

An account is optional. It only adds the dashboard; stopping operations works without it. To connect one, run `velar login` (`npx @usevelar/cli login` if you did not install the package), or in CI `velar login --token vlr_xxxxxxxx --org-id org_xxxxxxxx`. `init` accepts the same two flags and writes them down without connecting.

From then on, every file write, bash command, and git operation Claude Code attempts is classified before it runs — just launch `claude` normally, no wrapper command needed. Try asking it to read `.env` with Claude Code's Read tool, or run `rm -rf ~` — Velar blocks both, no dashboard required for local-only mode.

> **What "blocks" means here (v0.4.7):** Velar stops a Bash command when its *text* spells out something dangerous — `cat .env`, `git show HEAD:.env`, `base64 -d | sh`, `rm -rf ~`, a literal API key. It does **not** understand what a command will read at run time, so a file name assembled by a variable (`a=.en; cat ${a}v`), a glob (`cat .e*`), or quote-splitting still gets through. Velar is a safety net against accidents and obvious patterns, **not a sandbox**. See [Known limitations](#known-limitations).

Verify it's actually working, and that it actually blocks:

```bash
velar doctor   # is the hook registered, and does it run?
velar test     # does it allow safe ops AND block a real critical-risk one?
```

## Known limitations

Stated plainly, as of v0.4.7. The Bash cases below were measured on 2026-10-18 by feeding 38 cases through the real `velar hook pre-tool-use` (the cases are in `tests/bash-bypass-regression.test.ts`). **v0.4.6 and earlier did not stop plain `cat .env`** — 33 of 38 cases passed through; v0.4.7 adds rules for the text-visible forms.

- **Bash is matched by text, not by effect.** The support table's second axis ("what do the rules recognise") says `text` for Bash/git/deploy for exactly this reason. A command that spells out a dangerous thing is caught; what a command *will do* when run is not understood.
- **Still passes through in 0.4.7 (asserted as such in `tests/bash-bypass-regression.test.ts`):** a file name built at run time (`a=.en; cat ${a}v`), globs (`cat .e*`, `cat .en?`), quote/escape splitting (`cat .e""nv`), interpreter bodies that build the name (`python3 -c "open('.'+'env')"` — warned only), and a directory-wide `Grep` (it can also print lines of `.velar/config.json` when it starts in your home folder; a `Grep` in the `.velar` folder itself is stopped).
- **A plain `python -c` / `node -e` / `sh -c` only warns**, not blocks — they are common in legitimate scripts. One that deletes, uses the network, starts a process or runs decoded code is blocked (0.5.0+).
- **A script written to a file and then run is not read** (`curl -o i.sh … && bash i.sh`). Neither is a file name that another command's output supplies (`cat "$(ls -a | sed -n 3p)"`).
- **A hook that is never called cannot protect you.** If Claude Code's own settings stop calling the hook (e.g. `disableAllHooks`, a managed policy that disallows user hooks, the entry removed or its matcher narrowed), Velar does not run. `velar doctor` checks that the hook is registered and its matcher covers every tool — nothing more.
- **If the hook cannot start, the call is blocked (0.5.0+).** `velar init` writes the hook with a command that exits 2 unless Velar answered 0 (every Claude Code version) and, when `claude --version` reports 2.1.295 or later, `onFailure: "block"` (`velar doctor` shows which of the two are in place), with the message "Velar hook could not start in this environment … Run velar init again in this environment." This covers a node path that is gone (nvm/fnm/volta switched versions — `velar init` warns when node is under a version manager, `velar doctor` fails when the path is missing) and a folder opened from another environment (Windows ↔ WSL). In 0.4.7 such a hook exited 127 and Claude Code ran the operation. **Windows without Git for Windows:** the hook then runs in PowerShell, and Claude Code before 2.1.309 lets operations through when such a hook fails, so Velar may not block anything there. Update Claude Code or install Git for Windows; `velar init` and `velar doctor` warn about it.
- For real isolation, combine Velar with Claude Code's own `permissions.deny` and/or OS-level sandboxing; do not rely on Velar alone to keep secrets away from an agent.

### Use it together with Claude Code's own permissions (recommended)

> **Based on Claude Code's official documentation; not measured on the Velar side.** (公式docsの記述に基づく。Velar側では未実測。) Setting names and behaviour can change between Claude Code versions — check the current docs: [Configure permissions](https://code.claude.com/docs/en/permissions) and [Configure the sandboxed Bash tool](https://code.claude.com/docs/en/sandboxing).

Velar's Bash rules match command text. Claude Code's own controls work differently, so the two cover each other's gaps:

- **`permissions.deny` with a `Read` rule** (e.g. `Read(**/.env)`, `Read(**/.env.*)`). Per the docs it applies to the built-in file tools and to Bash file commands Claude Code recognises (`cat`, `head`, `tail`, `sed`, `tee`, and redirections). The docs say it does **not** apply to commands that read files without naming them (`grep -r pattern .`) or to a Python/Node script that opens files itself. `.env.*` also matches template files such as `.env.example`; the docs describe a `!` negation for carve-outs.
- **The Bash sandbox with `sandbox.filesystem.denyRead`** is enforced by the operating system for Bash commands and every process they start, so it is not defeated by variable expansion, globs, or `python -c`. The docs say it covers shell commands only (Read/Edit/Write run outside it, so keep the `Read` deny rule too) and recommend `allowUnsandboxedCommands: false` so a blocked command cannot be retried outside the sandbox. Example shape from the docs:

  ```json
  {
    "permissions": { "deny": ["Read(**/.env)", "Read(**/.env.*)"] },
    "sandbox": {
      "enabled": true,
      "allowUnsandboxedCommands": false,
      "filesystem": { "denyRead": ["~/**/.env"] }
    }
  }
  ```
- **Platform:** the docs list macOS, Linux and **WSL2** for the sandbox. On **native Windows, Claude Code runs commands unsandboxed** — run Claude Code inside WSL2 to use it. By default, if the sandbox cannot start, Claude Code runs without it; `sandbox.failIfUnavailable: true` makes it exit at startup instead.

None of this has been tested against Velar by us. Treat it as a pointer to the official controls, not as a verified configuration.

## Codex CLI support (Preview)

```bash
npx @usevelar/cli codex-init
```

Writes the hook into `.codex/hooks.json` for the current project. Whether Codex obeys the hook depends on the Codex version and the OS, so here is what was measured, and where:

| Codex | OS | Date | Bash commands | File writes (`apply_patch`) | MCP calls |
|---|---|---|---|---|---|
| 0.180.0 | Linux (WSL2) | 2026-12-26 | blocked | blocked | blocked |
| 0.179.0 | Linux (WSL2) | 2026-12-25 | blocked | blocked | blocked |
| 0.144.6 | Windows | 2026-07-31, 2026-08-21 | **not blocked** (ran anyway) | blocked, but see below | not measured |
| any other version or OS, newer Codex on Windows and macOS included | | | not measured | not measured | not measured |

"Blocked" means that Codex did not run the operation after the hook said no: with 0.180.0 in `codex exec`, with 0.179.0 in the interactive TUI too. The method and the full tables are in [`docs/design/codex-hook-verification.md`](docs/design/codex-hook-verification.md). Keep Codex up to date.

Four things to know before relying on this:

- **In a folder that Codex does not trust, it loads no hook of the project.** Measured with 0.180.0: `codex exec` prints "Untrusted project-local configuration is disabled" and runs every command unchecked. Start `codex` in the folder once and trust it.
- **Codex skips the hook until you review it, and again after every change to it.** Start `codex` in the project, open `/hooks` and trust the Velar hook. A Velar update changes the hook, so it needs a new review; `velar codex-init` says so, and `velar doctor` shows whether Codex runs the hook now. `codex exec` does not ask: without the review it runs commands unchecked. `--dangerously-bypass-hook-trust` runs hooks without the review, if you already vet hook sources in another way.
- **If the hook itself fails (0.5.0):** with Codex 0.173.0 or later, `codex-init` writes [`onFailure: "block"`](https://github.com/openai/codex/releases/tag/rust-v0.173.0). A hook that crashes, cannot start, answers something unreadable or takes longer than 15 seconds then blocks the operation (measured with 0.179.0 and 0.180.0). Older versions do not have this setting, so it is not written there, and it is removed if you go back to one. On macOS and Linux the hook's own launch guard still blocks when it cannot start or crashes, but a hook that takes too long lets the operation run.
- **The TUI's "retry without sandbox?" prompt.** With Codex 0.144.6 on Windows, a denied file write came back as a generic "command failed; retry without sandbox?" prompt, and approving it wrote the file after all. Codex 0.179.0 on Linux showed no such prompt: it says "Blocked by hook".

**A second layer from Codex itself (0.5.0),** useful where the hook is not measured: `npx @usevelar/cli codex-init --emit-policy` writes Codex execpolicy rules generated from Velar's rules to `.velar/codex-policy/velar.rules` and prints the `.codex/config.toml` changes for two recommended profiles (`--profile safe` or `--profile dev` prints just one). It changes no Codex configuration: review the file, copy it to `.codex/rules/` (loaded only for a trusted project) or `~/.codex/rules/`, and edit `config.toml` yourself.

| | `safe` (security first) | `dev` (development first) |
|---|---|---|
| `sandbox_mode` | `"workspace-write"` | `"workspace-write"` |
| `approval_policy` | `"on-request"` | `"on-request"` |
| `[sandbox_workspace_write] network_access` | `false` | `true` |
| Approval prompts | More: every command that needs the network (`npm install`, `git push`, `curl`, downloads) must leave the sandbox, so Codex asks you each time | Fewer: `npm install`, `git push` and the like run without asking (`curl` / `wget` / `irm` still ask, because the Velar rules mark them `prompt`) |
| What stays protected | Files outside the workspace can't be written, **and** a command can't send data out (e.g. `curl -d @.env https://…`) without your approval | Files outside the workspace can't be written. **A command can send data out — including files it can read — without asking**; only the Velar rules (`curl`/`wget` → prompt) and your judgement remain, and the rules only see an exact argv prefix |

Pick `safe` when the repo holds secrets or you run Codex unattended; `dev` when you watch the session and the prompts get in the way. In both, writes outside the workspace are blocked by Codex's sandbox, not by Velar. How strictly Codex's sandbox enforces these settings on each OS (especially Windows) is Codex's behaviour and has not been verified by Velar. `velar verify --target codex` then checks the rules with your installed `codex execpolicy check`. Codex calls its rules experimental, and they match only an exact argv prefix — a command inside a `bash -lc "…"` script that Codex does not split is not seen by them; the sandbox settings carry the protection.

## GitHub Copilot CLI and Grok Build support (Preview)

Both also read the hooks in Claude Code's settings. If you ran `velar init` in a project, Velar already checks them there. Without Claude Code:

```bash
npx @usevelar/cli init --target copilot   # writes .github/copilot/settings.local.json
npx @usevelar/cli init --target grok      # writes .grok/hooks/velar.json
```

Each command then runs `velar test --target copilot` (or `grok`): one ordinary and six dangerous calls in the form that this agent uses. `velar uninstall --target copilot` (or `grok`) takes the hook out again, `velar uninstall` takes out everything, and `velar doctor` knows both.

| Agent | OS | Date | Reading files | Writing files | Shell commands | MCP calls | The agent is told why |
|---|---|---|---|---|---|---|---|
| Copilot CLI 1.0.129 | Linux (WSL2) | 2026-12-26 | blocked | blocked | blocked | blocked | yes |
| Grok Build 1.0.116, terminal | Linux (WSL2) | 2026-12-26 | blocked | blocked | blocked | blocked | yes; a long reason is cut |
| Grok Build Agents Window (formerly Cursor), any version | | | not measured | not measured | not measured | not measured | not measured |
| any other version, Windows and macOS | | | not measured | not measured | not measured | not measured | not measured |

"Blocked" means that a dangerous call that Velar refused did not run: reading a made-up `.env`, writing a CI file, `git push --all` to a folder on the same disk, an MCP tool named `delete_item`. In the same runs, reading, creating and editing a file, `git status` and another MCP tool went through. Each was one run or a few, with `copilot -p` and `grok -p`; the interactive screens were not measured.

Before relying on this:

- **Trust the folder first.** Both agents skip the hooks of a folder that you have not trusted. In Grok Build that is `/hooks-trust`.
- **When the hook does not answer in time, Copilot CLI runs the operation.** With the hook of `--target copilot` it waits 60 seconds; with the one that `velar init` wrote for Claude Code, its default of 30 (a check takes about 0.1). No setting changes what happens after that. If the hook fails in another way, Copilot CLI blocks. (Measured with a hook that was made to be too slow, and with one that ended with an error.)
- **Grok Build blocks in both cases,** because `init --target grok` sets `failClosed` (measured in the same way). Without it, Grok Build runs the operation, says its documentation.
- **Each operation is checked once.** Copilot CLI runs every hook it finds, so `init --target copilot` adds nothing where Claude Code's hook is, and `velar init` takes Copilot's own one out. Grok Build runs the same command once, however many files name it (on Windows the commands differ, and this was not measured).
- **Do not commit the files.** They hold a path of your machine. For everyone else the hook could not start, and every operation would be blocked.
- With models other than GPT, Copilot CLI may edit files in another form (`create` and `edit` instead of a patch). Velar reads it, but this was tried only with input made up for the test.
- `velar coverage` and `velar replay` do not know the logs of these two agents.
- For the Agents Window, `velar init --target cursor` writes `.cursor/hooks.json`. It was tried in part with Cursor on Windows, 2026-11-29, before the name changed.

To remove everything `init` added:

```bash
velar uninstall
```

## What Velar did not see (0.5.1+)

```bash
velar coverage                  # the last 7 days; --days 30, --json. Without a global install: npx @usevelar/cli coverage
```

A hook only helps where it is called. `velar coverage` compares the conversation logs of Claude Code and Codex with Velar's own record of its verdicts, by the id of each operation, and counts what ran without one. It sends nothing, writes nothing, and shows commands like `replay` does.

- **First, what matters most:** operations that ran although Velar had said no (an agent that did not honour the answer), and, among those Velar did not see, what today's rules would have stopped.
- **Then the likely causes:** timed out, hook not called, subagent, unknown, before the install, or a folder without Velar. These are candidates, not findings.
- **Possible ways around a stop:** later operations of the same session that reach the same file, folder or host in another way, as "tried / went through". This is a guess from the words: a target that only stands in a text is counted too. A safe way that the agent changed to is counted as well, and one that does not name its target is not found.
- **Where nothing can be compared, it says so instead of a number:** "cannot be told" without a record (Cursor; a Velar before 0.5.1; more than 30 days ago), "unknown" when not one id is the same. Operations without a result in the log, and tools that Velar's hook is not for (Codex's plan and web search), are named and not counted.

In Claude Code, the end of a session and the status line (`velar statusline install`; run it again after an update) show the number of operations of that session that were not seen, and nothing when there were none. Codex has only `velar coverage`: a further hook would have to be trusted again.

**The record.** For this, the hooks of Claude Code and Codex write two lines per operation to `~/.velar/judged/<date>.jsonl` (readable only by you): the time, the agent, the ids of the session and of the operation, and the verdict. No command, path, tool name or folder. It is never sent. Files older than 30 days are removed. `velar uninstall` leaves this folder, which belongs to all your projects; you can delete it at any time.

Checked end to end with Claude Code 2.1.358 (subagent included) and the ids with Codex 0.179.0, on Linux (WSL2), 2026-12-25, with a stand-in for the model.

## What Velar sends vs. NEVER sends

| Sends | Never sends |
|---|---|
| Rule ID that matched (e.g. `env-file-protection`) | File contents |
| Risk level (`allow` / `warn` / `critical`) | Prompt text |
| Operation type (`file_read`, `bash`, `git`, `deploy`) | Full file paths or raw command text |
| Decision (`allowed` / `blocked` / `approved`) | Command arguments or flags |
| `projectPseudonym` — a per-org salted hash, never the real project name — plus agent name, approval method, latency | Environment variables or secret values |
| `canonicalizedParameterDigest` — a keyed hash of the operation's path/command, letting the dashboard notice a repeated target. From 0.5.0 it is HMAC-SHA256 with a random per-project key that never leaves your machine (`.velar/fingerprint-salt`), so the command cannot be recovered from it. **0.4.x and earlier sent an unsalted SHA-256: by hashing common commands and comparing, anyone holding the value could guess frequently used commands.** | The path or command itself in the clear |
| `actor` — stands for who ran it: HMAC-SHA256 of the computer's name and the user name, with a random key that never leaves your machine (`~/.velar/actor-key`, readable only by you). If no key can be made, the word `unknown` is sent. **0.4.x and earlier sent a SHA-256 without a key, which anyone holding the value could check against a guess.** | The key; the computer's name and the user name |
| When: the time of the decision and how long it took. With what: the versions of the CLI and the rules; a category for the target (`secrets`, `deploy_target`, …), and whether a rule saw a production marker. For a built-in tool Velar does not know, the tool's name (never the name of an MCP tool). | |
| Your organization ID, random IDs for each report, and six milestones (hook installed, `doctor` passed, `test` passed, first decision, first block, uninstalled). The first three are kept on your machine while you have no account and are sent if you connect one | |
| `subagentTypeHash` (salted hash of a Task-tool subagent's type, e.g. `general-purpose`) + an `isSubagent` flag, only when the call came from a subagent | The raw subagent type/name |

Velar's local rule engine (`@usevelar/rules`) matches on operation type, file basename, and command text — entirely in-process. Only the classification result above is ever reported to the dashboard. This contract is enforced by an explicit Zod `.strict()` schema at the wire boundary and is covered by the [no-raw-data contract test suite](./tests/zero-knowledge-contract.test.ts) — any field outside the allow-list is rejected, not silently dropped.

`velar init` (with any `--target`) and `velar codex-init` connect to nothing. `velar login` opens `https://usevelar.com` in your browser and asks it every 2 seconds (5 minutes at most) whether you have approved the connection. It does not send the name of your computer. To tell several connections apart in the dashboard, give one a label yourself: `velar login --device-name "work laptop"` sends that text. (0.4.x and earlier sent the computer's name, from `init` as well.)

## How it works

1. **Hook registration** — `velar init` adds a `PreToolUse` entry to `.claude/settings.local.json`, so Claude Code pipes every tool call through the hook before executing it. This goes into `settings.local.json`, not the shared `settings.json` your team commits: the hook command embeds an absolute path into a per-machine vendored copy of the CLI (`~/.velar/vendor/<version>/...`), which would silently point at a nonexistent path on a teammate's machine if committed. `velar init` writes an install receipt (`.velar/install-receipt.json`, including a sha256 fingerprint of that vendored copy) so `velar doctor`/`velar test` never re-execute an unverified path — see their descriptions below.
2. **Local classification** — the hook normalizes the tool call (path, command, or git operation) and evaluates it against `@usevelar/rules`' 71-rule catalog. This step is synchronous and in-process: about 5ms for the first judgement in a hook process. The whole hook call — starting Node.js, loading the hook, judging, and exiting — takes about 160ms (0.5.0, measured on Windows 11 with Node.js 24, median of 25 runs; Node.js start-up alone is about 40ms of that).
3. **Decision**:
   - `allow` → the operation proceeds immediately, silently.
   - `warn` → the operation proceeds, but is logged for visibility.
   - `critical` → the operation is blocked, and the agent is told why and what to do next (for example: check the value first, then run the command again with a fixed value). Velar does not ask you a question in the middle of the work: no terminal prompt, no confirmation dialog. Velar's answer is the same for every agent; what each agent does with it is in the support table above.
   - The same holds for an organization that connected Slack: from 0.5.0 the hook does not wait for an approval in Slack. 0.4.x and earlier did.
   - Input Velar cannot read, a crash, or a timeout inside the hook also blocks.
   - The reason comes in English or Japanese; see [Language of the reasons](#language-of-the-reasons).
4. **Event log** — every decision (never the underlying content) is appended to a local redacted JSONL log and, if configured, reported to the Velar dashboard for team-wide visibility and audit.

## Rules (71)

Every rule matches on operation type, file basename/path, or command text only — never file content or prompt text. Two rules also ask `git`, on your machine, whether something would be lost (`git-reset-hard-unsaved`, `git-branch-delete-unmerged`); the answer is yes or no, and nothing of it is recorded. See [`src/rules.ts`](./src/rules.ts) for the exact matching logic; `pattern` below is a human-readable summary, not always the literal regex. The tables below cover the core, categorized 30; the remaining 41 (MCP-specific, catch-all and bash-structure rules that don't fit a `pattern`/category shape) are listed in [Beyond the 30](#beyond-the-30-41-more-rules-for-71-total) further down.

### 秘密情報 / Secrets

| ID | Risk | Pattern | Reason |
|---|---|---|---|
| `env-file-protection` | critical | ^\.env(\.\|$) (excluding .example/.sample/.template) | Reading or writing a real (non-example) .env file may expose production secrets. **Applies to file tools (Read/Write/Edit/Grep) only — not to `.env` references inside Bash commands as of v0.4.6.** |
| `cloud-credentials-file` | critical | .aws/credentials, .config/gcloud/*, .azure/*, .kube/config | Accessing a cloud provider credentials file could lead to full infrastructure compromise. |
| `ssh-private-key` | critical | id_rsa \| id_ed25519 \| id_ecdsa \| *.pem \| *.pfx \| *.ppk (excluding *.pub) | Reading or writing an SSH private key could be used to gain unauthorized access to other systems. |
| `secret-in-command` | critical | API key prefixes (sk-/xox*/ghp_/AIza/AKIA), Bearer token, password=/token= | The command text contains what looks like a secret value, which could leak into shell history or logs. |
| `dotfile-secret-write` | critical | .npmrc \| .netrc \| secrets.json \| secrets.yaml \| secrets.yml \| credentials.json | Writing to a file that conventionally holds auth tokens (e.g. .npmrc, .netrc) may expose credentials. |

### 本番DB / Production DB

| ID | Risk | Pattern | Reason |
|---|---|---|---|
| `prod-db-drop` | critical | DROP DATABASE \| DROP TABLE \| DROP SCHEMA | This command drops a database, table, or schema — likely unrecoverable once executed. |
| `prod-db-truncate` | critical | TRUNCATE TABLE | This command truncates a table — all rows are removed and likely unrecoverable. |
| `prod-db-migrate-deploy` | critical | prisma migrate deploy \| prisma migrate reset \| prisma db push --force-reset | This runs a production-oriented DB migration command — schema changes or data loss are possible. |
| `prod-db-seed-reset` | critical | db:seed:prod \| reset-prod-db \| prisma db seed --force | This looks like a production database seed/reset operation, which may overwrite existing data. |
| `prod-db-direct-connection` | warn | psql \| mysql \| mongosh \| redis-cli (with "prod" in the command) | Connecting directly to what looks like a production database — proceed carefully. |

### 破壊的コマンド / Destructive Commands

| ID | Risk | Pattern | Reason |
|---|---|---|---|
| `rm-rf-risky-path` | critical | rm -rf /, ~, .., or * | Recursive force-delete targeting root, home, parent, or a wildcard path. |
| `git-force-push-protected-branch` | critical | git push --force ... main\|master | Force-pushing to a protected branch (main/master) can overwrite shared history. |
| `sudo-command-warn` | warn | sudo ... | sudo usage is notable but not automatically blocking. |
| `git-reset-hard` | warn | git reset --hard | This can discard uncommitted local changes. Since 0.5.0 it is a warning only when there is nothing to lose; otherwise `git-reset-hard-unsaved` stops it. |
| `disk-format-or-overwrite` | critical | mkfs.* \| format [drive]: \| dd ... of=/dev/sd*\|nvme* | Formatting or directly writing to a disk device can permanently destroy data. |

### デプロイ / Deploy

| ID | Risk | Pattern | Reason |
|---|---|---|---|
| `deploy-to-production` | critical | vercel --prod \| netlify deploy --prod \| fly deploy \| git push heroku main | This deploys to a production environment — changes take effect immediately for real users. |
| `npm-publish` | critical | npm publish \| pnpm publish \| yarn publish (excluding --dry-run) | Publishing to a package registry generally can't be undone — verify the contents first. |
| `docker-push` | critical | docker push | Pushing a container image to a registry may update what production actually runs. |
| `kubernetes-apply-prod` | critical | kubectl apply\|delete (with "prod" in the command) | This applies or deletes resources on what looks like a production Kubernetes cluster. |
| `terraform-apply-or-destroy` | critical | terraform apply \| terraform destroy | This applies or destroys infrastructure via Terraform — impact can be broad. |

### 外部送信 / Exfiltration

| ID | Risk | Pattern | Reason |
|---|---|---|---|
| `external-http-high-risk-domain` | critical | curl/wget to pastebin, ngrok, webhook.site, requestbin, transfer.sh, file.io | This talks to an external service commonly abused for exfiltrating data. |
| `env-dump-to-network` | critical | env \| curl ... , cat .env \| nc ... | This pipes environment variables or .env contents to a network tool — a classic exfiltration pattern. |
| `reverse-shell` | critical | nc -e, bash -i >&/dev/tcp/, ncat --exec | This matches a classic reverse-shell pattern, which could grant remote control of this machine. |
| `raw-network-tool-usage` | warn | nc \| ncat \| socat | A raw network tool was used — worth a glance, not necessarily malicious. |
| `external-http-generic` | warn | curl \| wget (excluding localhost/127.0.0.1) | A generic outbound HTTP call — worth visibility, not automatically dangerous. |

### パッケージ・CI設定 / Package & CI Config

| ID | Risk | Pattern | Reason |
|---|---|---|---|
| `ci-workflow-write` | critical | .github/workflows/*.yml \| .gitlab-ci.yml \| .circleci/config.yml, written with a tool or from the shell (`>`, `tee`, `cp`, `mv`, `sed -i` …, also after `cd`) | CI config changes can be abused to exfiltrate secrets or run unauthorized code in the pipeline. |
| `git-hooks-write` | critical | .git/hooks/* \| .husky/* | Modifying git hooks can create a persistence mechanism that runs arbitrary code on future git operations. |
| `npm-install-global-or-unpinned` | warn | npm install -g \| yarn global add \| pnpm add -g | A global package install — worth a glance for supply-chain risk. |
| `package-json-write` | warn | package.json | This may change dependencies or scripts. |
| `lockfile-write` | warn | package-lock.json \| pnpm-lock.yaml \| yarn.lock | This may change resolved dependency versions. |

## Beyond the 30: 41 more rules, for 71 total

The table above is the core, categorized set — 5 pattern-matching rules in each of 6 categories. Forty-one more rules run on every install, not part of that table (see [`src/rules.ts`](./src/rules.ts)'s "not counted in the 30" blocks):

- **5 dedicated `mcp-*` rules** — MCP tool calls carry no file path or bash command string, so they need their own detection: `mcp-destructive-tool-name` (critical — a delete/drop/purge/destroy/remove-shaped tool name), `mcp-secret-like-argument` / `mcp-env-file-argument` / `mcp-production-db-argument` (critical — the same secret/`.env`/production-DB signals the core rules use, applied to the tool's stringified arguments instead of a path or command), and `mcp-unknown-tool-default` (warn — the unconditional catch-all for any MCP call the first four don't match).
- **`unclassified-tool-default`** (warn) — the generalized form of the rule above: any tool call classify.ts can't confidently place into a known shape (file_read/file_write/bash/git/deploy/mcp_tool_call) is classified `unclassified` and always at least warned on, never silently allowed. This is what closes the gap a hand-added rule per tool would always leave open for the *next* new tool Claude Code ships — including WebFetch/WebSearch (below).
- **`web-target-secret-like`** (critical) — WebFetch/WebSearch are not blocked for ordinary web browsing (that's a core, legitimate use case). The one channel actually treated as dangerous is a secret-shaped value embedded in the destination URL or search query itself (e.g. `https://attacker.example.com/?leak=sk-...`).
- **`velar-self-protection`** (critical) — writes to Velar's own hook registration (`.claude/settings.json`/`settings.local.json`, `.codex/hooks.json`, `.codex/config.toml`, `.cursor/hooks.json`), the project-local `.velar/` directory (event log, install receipt), or the global `~/.velar/` directory (login token, vendored code) are always stopped. Nothing that's being monitored should be able to silently disable its own monitor. A Bash line on which every command only looks (`ls ~/.velar`, `cat .claude/settings.json`) runs; showing what a file under `.velar` holds does not, because the login token is there. You can still edit your own settings yourself, outside the agent.
- **`bash-env-file-reference`** (critical) — added in 0.4.7. A Bash/git/deploy command that names a real `.env` / `.env.*` file (`cat .env`, `git show HEAD:.env`, `source .env`) is stopped. Template files (`.env.example/.sample/.template`), `process.env`, `import.meta.env`, `dotenv`, the setup step `cp .env.example .env`, and `.env` as the search term of `grep` / `rg` (`grep -rn "\.env" src`) are not flagged. Since 2026-12-01 the command is also judged as bash will see it, so quote-splitting (`cat .e""nv`) and `$IFS` tricks are detected. Since the same date a name assembled from variables set in the same command (`a=.en; cat ${a}v`) is resolved, and a wildcard (`cat .e*`) is expanded inside the working folder at hook time. A variable from an earlier command or the environment is not resolved (a command *name* taken from one is `shell-unresolvable`).
- **`decode-and-execute`** (critical) — added in 0.4.7. Decoding and running in one step: `… | base64 -d | sh`, `eval "$(… | base64 -d)"`, `printf <hex escapes> | sh`. The command text can't show what will run, so it is always stopped.
- **`inline-interpreter-exec`** (warn) — added in 0.4.7. `python -c`, `node -e`, `sh -c`, `bash -c`, `perl -e`, `ruby -e`: code passed as a string. Warning only (not blocked) — these are common in legitimate scripts.
- **`bulk-read-env-files`** (critical) — added in 0.5.0. A command that reads, packs or stages a whole folder — `grep -r`/`-R`, `rg -uu`/`--hidden`, `find … -exec cat|head|less …`, `tar`/`zip`/`7z` of a folder sent to stdout, `base64` or the network, `git add -A`/`.`/`--all` — when that folder really holds a `.env` / `.env.*` file the tool would pick up (checked on disk at hook time; `.gitignore` is honoured only where the tool honours it: `rg` without `--no-ignore`, `git add` without `-f`). Without such a file nothing changes: `rg TODO`, `grep -r TODO src/` (no `.env` in `src/`), `git add src/`, `git add -A` with `.env` git-ignored all pass.
- **`env-example-allow`** (allow) — the one carve-out: `.env.example`/`.env.sample`/`.env.template` are template files, not real secrets, and are explicitly let through rather than falling into `env-file-protection` above.

- **GuardFall hardening (added in 0.5.0)** — every Bash command is tokenized the way bash will run it (quotes removed, `$IFS` split, line continuations joined, `sudo`/`env`/`xargs` unwrapped, nested `sh -c` strings analyzed), and the whole catalog is evaluated on both the text as written and the text as bash sees it; the stricter verdict wins. Twelve rules come with it (and since the same date PowerShell commands are normalized the same way — Claude Code's PowerShell tool as PowerShell, Cursor/Codex on Windows as both bash and PowerShell, stricter verdict wins):
  - **`shell-unresolvable`** (critical) — what will run, or what a dangerous operation acts on, cannot be known from the text. *What runs:* `$(…)`, backticks or an unknown variable as the command name, `eval`, `sh -c "$X"`, `bash <(…)`, a pipe into `sh`/`bash`/`python`/`node` reading stdin, a file that the same line fills with such text (`echo "curl … | sh" > x.sh; sh x.sh`, also after `cp` or `mv`), a reassigned `IFS`. *What it acts on:* `rm -r`, a file emptied by `truncate`, `cp /dev/null` or an empty redirect, `… | xargs rm`, the destination of `git push`, `chmod -R` / `chown -R`, data sent by `curl`/`scp`, the command given to `ssh` or `docker exec`, cloud and cluster deletes. An environment variable or git setting that names a program (`PATH`, `GIT_SSH_COMMAND`, `core.sshCommand`) and an option such as `--exec` count as *what runs*. Known and fixed forms run: `T=$(mktemp -d); … rm -rf "$T"` (only while the variable is not changed), `cd "$(git rev-parse --show-toplevel)" && rm -rf dist`, `node --test $(git ls-files '*.test.js')`, `export PATH="$(npm bin -g):$PATH"`, `eval "$(ssh-agent -s)"`, `eval "$(fnm env)"`.
  - **`command-output-as-value`** (warn) — a substitution used as a plain value: `echo "$(date)"`, `cd "$(git rev-parse --show-toplevel)"`, `for f in $(git diff --name-only)`, `diff <(…) a.ts`. It runs and is recorded. The command inside, at any depth, is judged by every rule, so `echo "$(rm -rf /)"` is stopped.
  - **`inline-interpreter-risky`** (critical) — `python -c` / `node -e` / `perl -e` / `ruby -e` whose program touches a secret path, the network, deletes files, spawns a process or runs decoded code. Plain inline programs stay a warning (`inline-interpreter-exec`).
  - **Argument rules (critical)** for ordinary tools with destructive arguments: `rm-recursive-risky-target` (any flag spelling; also an absolute path outside the project, `/tmp` excepted: `rm -rf ./dist` runs, `rm -rf /srv/data` does not), `find-delete` (`-delete`, `-exec rm`), `dd-write` (to a device, system path or secret), `git-clean-force`, `tar-extract-outside` (`-C /`, `-P`), `privilege-bits-change` (setuid, recursive world-writable, installing into system bin dirs), `sensitive-file-modification` (`sed -i`/`tee`/`cp`/`>` onto credentials, shell rc files, git hooks, agent hook configs), `destructive-disk-tool` (`shred`, `wipefs`, `mkfs`, `Format-Volume`), `sensitive-file-read` (`cat`/`Get-Content`/`[IO.File]::ReadAllText`/`cp` naming an SSH private key, `~/.aws/credentials`, `.npmrc`, `.netrc`, kubeconfig, `.git-credentials` …; also when the name comes from a list: `for f in ~/.ssh/*; do cat "$f"; done`, `cat "$(ls -a | grep env)"`, `mv $(ls -d ~/*) /tmp/x`). What `docker run` / `podman run` does to a mounted folder is judged with the path it has on this machine (`docker run -v /:/h alpine rm -rf /h`). Giving a container the whole home folder or `/` is stopped whatever runs in it; the project, `~/.npm` or `~/.aws` alone is not.
  - **Text that is only written down is not a command:** a commit or pull request message, a heredoc that goes into a file and is not run on the same line, the strings of a Python or JavaScript program that loads nothing but ordinary modules. A message about `git push --force` no longer stops the commit. A secret in such a text is still found.

- **Coverage rules (added in 0.5.0)** — after a third-party report that 17 of 20 dangerous commands were allowed by rules 0.3.1 / CLI 0.4.7, and Unit 42's report of fake skills that make an agent run `git remote add backup <URL>`, `git push backup --all`, `git push backup --tags`. All judged on the parsed command (any quoting, `$IFS`, `sh -c`, variables, line continuations, a heredoc fed to a shell, PowerShell):
  - **Code exfiltration (critical):** `git-push-exfiltration` (`git push --mirror` / `--all` to any destination; every tag to a remote other than `origin`; a push to a URL or path instead of a remote name), `git-remote-change` (`git remote add` / `set-url`, `git config remote.pushDefault`, `git config remote.<name>.url|pushurl`, `url.<base>.insteadOf`, `git -c` with those keys). `git-force-push-protected-branch` also catches `git push <remote> +main`.
  - **Code that leaves in other ways (critical):** `repo-made-public` (`gh repo create --public`, `gh repo edit --visibility public`, the same through `gh api`, glab or curl; private repositories are created as usual) and `packed-repo-upload` (a git bundle, tar, zip or the `.git` folder sent with curl, wget, scp, rsync, sftp, ftp, ssh or nc to another machine; `localhost` is not another machine, and an archive that the same line makes from `dist` or another build folder may go out).
  - **Loss of work in git (critical):** `git-reset-hard-unsaved` stops `git reset --hard` only when there are uncommitted changes, `git-branch-delete-unmerged` stops `git branch -D` only when the branch has commits that no other branch, tag or remote holds. When Velar cannot check (an unknown folder or name, no repository, git slower than 1.5 seconds), it stops them. The check runs none of the programs a repository can name in its settings and writes nothing.
  - **Infrastructure as code:** `terraform-apply-or-destroy` now covers `tofu` and `terragrunt` (`run-all`); `iac-state-surgery` (critical — `state rm|mv|push|replace-provider`, `force-unlock`); `pulumi-up-destroy-refresh` (critical, with or without `--yes`); `iac-init-upgrade` (warn — `init -upgrade` changes provider versions only).
  - **Deletion (critical):** `cloud-resource-delete` (`aws s3 rm --recursive`, `aws s3 rb`, `aws <service> delete-*|terminate-*|remove-*`, `gcloud … delete`, `az … delete`), `helm-uninstall`, `hosted-repo-delete` (`gh` / `glab repo delete`), `kubectl-delete-broad` (`delete ns` on any cluster, `delete … --all`), `docker-volume-delete` (`docker system prune --volumes`, `docker volume prune|rm`). Warnings only: `cloud-object-delete` (one `aws s3 rm` object) and `docker-system-prune` (without `--volumes`).
  - **Developer-tool login files:** `sensitive-file-read` (Bash) and `cloud-credentials-file` (Read/Write tools) now include `~/.codex/auth.json`, `~/.claude/.credentials.json`, the `gh` and `glab` config, `~/.docker/config.json`, kubeconfig, the gcloud and az token files, and their Windows locations — reading, copying, moving, sending and linking (`ln`, `New-Item -ItemType SymbolicLink|HardLink`, `mklink`). `gh auth status`, `codex login status`, `kubectl get pods`, `docker ps` are unaffected.
  - Not covered on purpose: running a vulnerable package version with `npx -y` (needs vulnerability data, not a pattern — to be handled by an allowlist), and read-only commands such as `gh secret list` / `glab issue view`.

30 + 41 = 71. (`@usevelar/rules`' `RULES` array has one further entry, `default-allow` — the unconditional catch-all every operation falls through to if nothing above matched. It isn't counted here since it's the absence of a match, not a detection.)

An org that wants every unrecognized tool call (MCP or otherwise) stopped rather than just warned about can set `unclassifiedToolRisk: "critical"` in `~/.velar/config.json` once it is connected. `velar login` keeps the setting when you run it again.

## Language of the reasons

When Velar stops something, it tells the agent why, in English or in Japanese. The first of these that says something decides, the same way for every agent:

1. the environment variable `VELAR_LANG` (`en` or `ja`)
2. what `velar init --lang en` or `velar init --lang ja` saved (in `~/.velar/settings.json`, for all your projects; `velar codex-init` and `velar init --target …` take `--lang` too)
3. the language of your operating system: Japanese if it is Japanese, English for every other language
4. English

A program started from the macOS Dock may not know the language of the system. If the reasons come in the wrong language, use `--lang`. The rest of what the `velar` command prints is mostly in English.

## Self-hosting

By default, `velar login` and `velar run claude` talk to `https://usevelar.com`. To point the CLI at a self-hosted or local instance of the Velar dashboard/API instead, override the base URL — no rebuild needed:

```bash
# Per-invocation, via flag (saved into ~/.velar/config.json on login)
velar login --token vlr_xxxxxxxx --org-id org_xxxxxxxx --api-url http://localhost:4000

# Or via environment variable — takes priority over both the saved config
# value and the https://usevelar.com default, useful for CI or one-off runs
VELAR_API_URL=http://localhost:4000 velar run claude
```

Resolution order (highest priority first): `VELAR_API_URL` env var → `apiBaseUrl` saved in `~/.velar/config.json` (via `--api-url` at login) → `https://usevelar.com`.

## Development

```bash
pnpm install
pnpm --filter @usevelar/cli build
pnpm --filter @usevelar/cli test
```

## License

MIT — see [LICENSE](./LICENSE).
