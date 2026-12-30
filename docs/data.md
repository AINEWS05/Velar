# What leaves your machine

[日本語](./data.ja.md) · [Back to the README](../README.md)

**Without an account, the hook sends nothing.** It judges on your machine and writes a local log.

**With an account,** each decision is reported: the rule, the risk level, the kind of operation, the outcome, the time and the versions, with hashes that stand for the project, the target and you.

| Sent, with an account | Never sent |
|---|---|
| The rule, the risk level, the kind of operation (`bash`, `git`, …) and the outcome | File contents |
| The time, how long the check took, the versions of the CLI and the rules | Prompts |
| Hashes that stand for the project, the target and you | Commands, their arguments, and paths |
| Your organization's ID, random IDs of the reports, and a few milestones such as "hook installed" | Environment variables and secret values |

The hash that stands for you is made with a random key that stays on your machine, so nobody can check a guess against it. The [list of every field](../packages/cli/README.md#what-velar-sends-vs-never-sends) says how each hash is made.

## Commands that use the network

- **`login`** opens usevelar.com in your browser and asks it whether you have approved the connection. It sends the name of your computer only if you write one yourself, with `--device-name`.
- **`doctor`** asks the npm registry for the newest version. It also says how many records wait to be sent, and how many the server refused.
- **`npx`** itself downloads the package from npm the first time, and asks before it does.

`init`, `replay`, `demo`, `explain`, `coverage` and `report` use no network. To see the records in the Velar dashboard, run `npx @usevelar/cli login`; stopping operations works without it.

## What is kept on your machine

- `.velar/` in your project and `~/.velar/`: the settings, a log of the decisions, the records that wait to be sent, the ids of those that the server refused, the random keys, and a copy of the CLI that the hook runs. From 0.8.0 also what Node.js has compiled of that copy (`~/.velar/compile-cache/`): it makes the hook faster, holds nothing of your work, and can be deleted at any time. With an account also from 0.8.0: when a record was last sent and what came of it (one word or the HTTP number), and how many records were discarded because more than 1000 were waiting.
- From 0.5.1, `~/.velar/judged/`: time, agent, ids and verdict of each operation, and nothing of the operation itself. `coverage` needs it. It is deleted after 30 days.
- From 0.7.0, a note of each key or password that was hidden in the output of a command: time, agent, kind and number, and never the value. It is not sent. The pages that `report` makes are only on your machine too.
