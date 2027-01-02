<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://usevelar.com/brand/mark-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="https://usevelar.com/brand/mark-light.svg">
    <img src="https://usevelar.com/brand/mark-light.svg" alt="Velar" width="96" height="96">
  </picture>
</p>

# Velar

[![CI](https://github.com/AINEWS05/Velar/actions/workflows/ci.yml/badge.svg)](https://github.com/AINEWS05/Velar/actions/workflows/ci.yml)

**Stop AI coding agents from sending your code to strangers.**

[日本語](./README.ja.md)

![Demo: Velar stops dangerous commands of an AI agent before they run](./docs/demo.gif)

Velar is a hook that looks at each command of your coding agent, on your machine, before it runs. Ordinary work goes through without a question. A command that would send your code away, lose your work or read your secrets is stopped, and the agent is told why.

It also works when nothing is asked: in auto mode and with `--dangerously-skip-permissions`. Measured with Claude Code 2.1.358 on Linux (WSL2): [what ran and what did not](./docs/measured.md#when-claude-code-asks-nothing). Velar is not a sandbox: it reads the text of a command, not what the program does afterwards.

```bash
npx @usevelar/cli init   # in your project
```

**In a project that somebody else made, do not use `npx`:** it can start a program that the project brings along, before Velar runs. Use `velar`, installed with `npm install -g @usevelar/cli@latest`. [Why](./SECURITY.md#npx-in-a-project-that-somebody-else-made)

Node.js 20 or later, no account. Installed as `@velar-dev/cli`? [Move to `@usevelar/cli`](./docs/moving.md): the old package gets no more fixes.

## What it stops

| | Stopped | Goes through |
|---|---|---|
| Code leaving | `git remote add`, `git push backup --all`, `gh repo create --public` | `git push`, `git fetch` |
| Work lost | `rm -rf ~`, `git push --force origin main` | `rm -rf node_modules dist` |
| Secrets | `cat .env`, `cat ~/.aws/credentials` | `cat .env.example` |
| Production | `npm publish`, `vercel --prod`, `terraform destroy` | `npm test`, `npm install` |

There are [71 rules](./packages/cli/README.md#rules-71). [More examples](./docs/what-it-stops.md)

## Try it before you install it

```bash
npx @usevelar/cli replay --summary   # what today's rules would have stopped in your last 30 days
npx @usevelar/cli demo               # four commands, judged in a throw-away folder
npx @usevelar/cli explain "git push --force origin main"   # which rule, why, what to do instead
```

From 0.5.1. None of them runs the commands it talks about, and nothing is sent.

## Also

- **Keys and passwords in the output of a command are hidden from the AI** (0.7.0). Not in Claude Code when the command failed. [What was measured](./docs/measured.md#keys-and-passwords-in-the-output-of-a-command)
- **`npx @usevelar/cli report`** (0.7.0) makes one page for the people you work for: what was seen, what was stopped, and what Velar did not see. No command and no file name in it, and nothing is sent.

## Agents

| Agent | State | |
|---|---|---|
| Claude Code | Supported | A stopped operation does not run |
| Codex CLI | Supported | Measured with 0.180.0 on Linux (WSL2). On Windows, Velar 0.7.1 or later is needed; only shell commands with `codex exec` were measured there |
| GitHub Copilot CLI | Supported | Measured with 1.0.129 on Linux (WSL2) |
| Grok Build, in the terminal | Supported | Measured with 2.0.25 and 1.0.116 on Linux (WSL2) |
| Grok Build Agents Window (formerly Cursor) | Planned | Not measured |

**In a folder that you have not trusted, Codex, Copilot CLI and Grok Build do not run the hook, and dangerous operations run too; `velar doctor` shows whether it is in effect.**

"Supported": what Velar stops did not run, five times each, on the usual screen and without a person, and ordinary work went through. For Codex, Copilot CLI and Grok Build, nothing beyond the table is measured. [What was measured](./docs/measured.md#with-the-real-agents), [limits](./docs/limits.md#agents)

`npx @usevelar/cli init` finds the ones you have and sets them all up (0.7.0). **Codex, Copilot CLI and Grok Build then need one step from you:** start each of them in the project and say that you trust the folder. Until then they run everything unchecked. This shows for each whether it is in effect:

```bash
npx @usevelar/cli doctor
```

## What it does not do

- It is not a sandbox: it reads the text of a command, not what a program does afterwards.
- It does not open script files (`bash ./cleanup.sh`, `npm run clean`).
- It cannot help when the agent does not call it.
- It makes mistakes. **Of 100 dangerous commands it had never seen, it stopped 45** (0.8.0 before its release, Linux, 2026-12-30). Of 2,939 operations of our own, it stopped 54 (1.8%) that were fine (0.7.0 before its release, Linux (WSL2), 2026-12-26). [What was measured](./docs/measured.md)

[More limits](./docs/limits.md)

## More

- [What it stops](./docs/what-it-stops.md), [what was measured](./docs/measured.md), [what is sent](./docs/data.md), [limits](./docs/limits.md), [moving from `@velar-dev`](./docs/moving.md)
- [Examples](./examples): a fake backup page, a team's repository, a check in CI
- [Test lists as JSON](./conformance), to try with any tool
- [Report a wrong verdict](https://github.com/AINEWS05/Velar/issues/new/choose), [report a security problem](./SECURITY.md), [contribute, with one line](./CONTRIBUTING.md#contribute-with-one-line)

MIT. See [LICENSE](./LICENSE).
