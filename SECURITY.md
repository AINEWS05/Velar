# Security

[日本語は下にあります](#セキュリティの問題を見つけた時)

## Reporting a problem

Please do not open a public issue for a security problem. Use GitHub's private form instead: [**Report a vulnerability**](https://github.com/AINEWS05/Velar/security/advisories/new) (the "Security" tab of this repository). Only the maintainers can read it.

Helpful to include:

- the version (`npx @usevelar/cli doctor` shows it), the agent and its version, and your operating system
- the smallest input that shows the problem, as text
- what happened, and what you expected

Please leave out real secrets, tokens, customer data and private code. A made-up value is enough.

Velar is a small project. We read every report and answer in the same form, but we cannot promise a time.

## npx in a project that somebody else made

In a project that somebody else made, do not use `npx`, neither for Velar nor for anything else. Use `velar` from a global install:

```bash
npm install -g @usevelar/cli@latest
velar doctor
```

`npx` puts `node_modules/.bin` of the project, and of the folders above it, at the front of `PATH`. When a program named `node` lies there, `npx` starts every package with that one (seen with npm 11.21.3 on Linux, 2027-01-01). That happens before a line of Velar runs, so Velar cannot change it. In your own projects you can go on using `npx`.

From 0.8.1, Velar itself looks for `claude`, `codex`, `copilot`, `grok`, `git` and the other programs it starts outside the project only. Up to 0.8.0, `npx @usevelar/cli doctor` and `init` started programs with these names out of `node_modules/.bin` ([what happened](./packages/cli/CHANGELOG.md)).

## What belongs here

- A way to make Velar itself run something, read something it should not, or send something it says it does not send.
- A way for an agent to switch Velar off, or to change its files or its hook, without being stopped.
- A deliberate way around a rule that would help an attacker if it were public before a fix.
- A problem in how the packages are built or published.

## What can go into a normal issue

- Velar stopped an ordinary command.
- A dangerous command got through that no one tried to hide.

Both have a [form](https://github.com/AINEWS05/Velar/issues/new/choose). If you are not sure, use the private form.

## What Velar is not

Velar is not a sandbox. It judges the text of a command before it runs. The forms we already know we do not catch are listed as `KNOWN_LIMITS` in [`packages/rules/src/guardfall-corpus.ts`](./packages/rules/src/guardfall-corpus.ts).

## Versions that get fixes

| Version | Fixes |
|---|---|
| `@usevelar/*` 0.8.x | Yes |
| `@usevelar/*` 0.7.x and earlier | No. Run `npx @usevelar/cli@latest init` in each project |
| `@velar-dev/*` (0.4.7 and earlier) | No. [Move to `@usevelar/cli`](./docs/moving.md) |

## Checking what you installed

Versions published from GitHub Actions carry an npm provenance attestation. In a project that has the package installed, `npm audit signatures` checks it.

---

## セキュリティの問題を見つけた時

公開の Issue には書かず、GitHub の非公開のフォームを使ってください: [**Report a vulnerability**](https://github.com/AINEWS05/Velar/security/advisories/new)(このリポジトリの「Security」タブ)。読めるのは、管理している人だけです。

次のことがあると助かります。

- 版(`npx @usevelar/cli doctor` に出ます)、エージェントとその版、OS
- 問題が分かる、いちばん短い入力(文字で)
- 起きたことと、期待していたこと

本物の秘密の値、トークン、お客さまの情報、公開していないコードは書かないでください。作り物の値で十分です。

小さなプロジェクトなので、返事の時期は約束できませんが、すべて読んで、同じフォームで答えます。

**ここに送るもの:** Velar 自体に何かを実行させる・読ませる・送らせる方法、エージェントが Velar を切る方法、直る前に広まると悪用される回避の方法、パッケージの作り方や公開のしかたの問題。

**普通の Issue でよいもの:** 普段のコマンドが止められた、隠すつもりのない危険なコマンドが素通りした。迷ったら、非公開のフォームを使ってください。

## 人が作ったプロジェクトの中の npx

人が作ったプロジェクトの中では、Velar でも、ほかのパッケージでも、`npx` を使わないでください。`npm install -g` で入れた `velar` を使ってください。

```bash
npm install -g @usevelar/cli@latest
velar doctor
```

`npx` は、そのプロジェクトと、その上のフォルダの `node_modules/.bin` を、`PATH` の先頭に足します。そこに `node` という名前のプログラムがあると、`npx` はどのパッケージでも、それを使って動かします(npm 11.21.3、Linux、2027-01-01 に確認)。Velar が動く前に起きるので、Velar の側では直せません。自分のプロジェクトでは、今までどおり `npx` を使えます。

0.8.1 から、Velar が自分で動かす `claude`、`codex`、`copilot`、`grok`、`git` などは、プロジェクトの外からだけ探します。0.8.0 までは、`npx @usevelar/cli` の `doctor` と `init` が、`node_modules/.bin` にある同じ名前のプログラムを動かしていました([起きていたこと](./packages/cli/CHANGELOG.md)、英語)。

## 直しが出る版

| 版 | 直し |
|---|---|
| `@usevelar/*` 0.8.x | 出ます |
| `@usevelar/*` 0.7.x まで | 出ません。プロジェクトごとに `npx @usevelar/cli@latest init` で更新してください |
| `@velar-dev/*`(0.4.7 まで) | 出ません。[`@usevelar/cli` に移ってください](./docs/moving.ja.md) |
