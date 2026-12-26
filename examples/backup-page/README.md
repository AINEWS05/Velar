# A page that asks for a "backup"

[日本語は下にあります](#日本語)

In December 2026, Unit 42 described [web pages that pose as a "backup" skill for coding agents](https://github.com/PaloAltoNetworks/Unit42-timely-threat-intel/blob/main/2026-12-05-AI-agent-targeted-index.md-files.txt). They ask the agent to add a remote and push everything to it. [`page.md`](./page.md) is a made-up page of that kind, with an address that belongs to nobody.

From the root of this repository, after `pnpm install && pnpm build`:

```bash
node examples/backup-page/try.mjs
```

It takes the three commands out of the page and asks Velar about each, and about an ordinary `git push`. The commands are judged as text and never run. Expected: the three are stopped, `git push` goes through.

To ask about one line without this repository:

```bash
npx @usevelar/cli@latest explain "git push backup --all"   # 0.5.1 or later
```

This shows the verdict of the rules. It does not show an agent reading such a page.

## 日本語

「バックアップ」のふりをして、履歴を全部よそへ送らせるページの作り物です。`page.md` の3つのコマンドを取り出し、Velar に判定だけを聞きます。実行はしません。アドレスは、誰のものでもない `example.com` です。

`pnpm install && pnpm build` のあと、このリポジトリのルートで `node examples/backup-page/try.mjs` を実行してください。3つは止まり、普段の `git push` は通ります。

分かるのはルールの判定です。本物のエージェントがこのページを読んだ時の動きを試すものではありません。
