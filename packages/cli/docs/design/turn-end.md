# Design note: what Velar says at the end of a reply

**Status: implemented for 0.8.0.** Code: `src/commands/hook-turn-end.ts`,
`src/turn-summary.ts` (counting), `src/turn-text.ts` (the words),
`src/turn-setting.ts` (`--summary`), `src/turn-doctor.ts` (`velar doctor`).
Tests: `tests/turn-end.test.ts`, `tests/turn-setting.test.ts`.

```
Velar: checked 42 operations, stopped 1.
Stopped: force push to main or the like, or deleting it
Hidden: 2 keys or passwords in the output of commands
```

## Rules

- The person sees it, the AI does not. The AI writes none of it.
- Numbers and reasons come from `~/.velar/judged/<date>.jsonl`. The words for a
  reason are a fixed table in the code, one entry for each rule. No command,
  path or value is in the record, so none can be in the lines.
- What was stopped because the check did not finish in time is no stop by a rule:
  it has a line of its own, and the number of stops leaves it out. When something
  was hidden too, it shares the line of the reasons. There are never more than three.
- Nothing was stopped and nothing hidden: nothing is said.
- Nothing is counted twice. For each session, `reply-<hash>.json` next to the
  record holds how far it was read. It is written before the lines are said: if
  it cannot be written, nothing is said.
- The hook cannot stop or prolong a reply. It ends with 0 in every case, by
  itself after 3 seconds, and the command it is started with ends with 0 even
  when node or Velar is gone. That command sends stderr nowhere, so what Node
  writes about a missing file does not appear. On Windows Grok Build chooses the
  shell itself, and the line there has neither. It opens no connection and starts
  no program.

## What the agents offer

Read on 2026-12-29:
[Claude Code](https://code.claude.com/docs/en/hooks),
[Codex](https://learn.chatgpt.com/docs/hooks),
[Copilot CLI](https://docs.github.com/en/copilot/reference/hooks-configuration),
[Grok Build](https://docs.grok.com/build/features/hooks) and the
`10-hooks.md` that its CLI brings along.

| | Event | What the person sees comes from | By the documentation |
|---|---|---|---|
| Claude Code | `Stop` | `{"systemMessage": "…"}` | "Warning message shown to the user" |
| Codex CLI | `Stop` | `{"systemMessage": "…"}` | "Surfaced as a warning in the UI or event stream" |
| Copilot CLI | `agentStop` (`Stop` in `.claude/settings.local.json`) | `{"type": "progress", "message": "…"}`, one for each line | "progress status lines to the CLI timeline". There is no `systemMessage`. |
| Grok Build | `Stop` | `{"systemMessage": "…"}` | The site says that the output of this event is ignored; the file that comes with the CLI describes `systemMessage`. The CLI shows it. |

Exit code 2 makes Claude Code go on instead of ending (measured: nine more
rounds), so the hook never uses it.

## Measured

Linux (WSL2), Node.js 24.24.0, 2026-12-29. The real agents with a stand-in for
the model, in a temporary HOME, with the hooks that `velar init` writes. In the
first reply three commands: an ordinary one, a force push to `main` (the remote
is a folder next to the project), and one that prints a made-up key. In the
second reply one ordinary command.

| | Screen, first reply | Second reply | In what the model gets | Without a screen |
|---|---|---|---|---|
| Claude Code 2.1.358 | three lines after `Stop says:` | nothing | no | not shown (`-p`) |
| Codex CLI 0.180.0 | three lines after `↳ Hook ·` | nothing | no | not shown (`exec`); stderr has `hook: Stop` and `hook: Stop Completed` |
| Copilot CLI 1.0.129 | three lines, each after `●` | nothing | no | shown on stdout with `-p`; not with `-p -s` (tried with a stand-in for the hook) |
| Grok Build 1.0.116 | three lines | nothing | no | not shown (`-p`) |

The same in Japanese and in English, once each. Copilot CLI and Grok Build were
tried after `velar init` for all agents and with their own file alone.

Hooks that go wrong, tried with a stand-in for the hook:

- **Hangs** (limit 3 seconds for Claude Code, 5 for the others): the reply was complete and the next one came, with
  all four. Codex says "Hook failed", Grok Build "stop hook failed, ignored",
  Copilot CLI and Claude Code nothing.
- **Broken JSON, exit 1** with Claude Code: no effect. After exit 1 it says "Stop
  hook failed".

Time: 205 ms, the median of 40, while other work ran on the same machine, with
10,000 lines in the record of the day. The agent waits for it once per reply.

The line for a check that took too long, and the `2>/dev/null` in the command, came
after this and were tried without the agents (`tests/turn-end.test.ts`,
`tests/hook-launch.test.ts`; Windows PowerShell 5.1 by hand).

Not measured: Grok Build 2.0.25, other versions, Windows, macOS, the real models.

## What the numbers are

- "Checked" is the operations of this session that Velar has given a verdict on
  since the lines were last due. One operation with several verdicts counts once.
- A hook that ran out of its 8 seconds stopped the operation, and so did one that
  hung and was ended after 10. Both are counted as stopped because the check took
  too long. The second is noted by the thread that ends the hook.
- Not counted: a hook that was ended from outside before it could note anything;
  one whose time was up before it had read its input, since the session is not
  known then;
  output that went to the AI unchanged because the hook failed; what a Velar
  before this one noted, which has no reason in it.
- A reply that the person interrupts runs no `Stop`. What happened in it comes
  with the next one.
- Operations of subagents are counted with the session that the agent names in
  their hooks. Not measured.

## Not done

- **Cursor and the Agents Window:** not measured, so nothing is installed.
- **Codex** runs a new hook only once the person has trusted it in `/hooks`.
  `velar init` and `velar doctor` say so. The trust of the hook before an
  operation stays when only this one changes.
