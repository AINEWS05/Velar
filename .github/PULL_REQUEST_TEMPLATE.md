<!--
This repository is a copy. We read pull requests here, make the change in the
private repository, and it arrives here with the next release (CONTRIBUTING.md).
このリポジトリは写しです。変更は非公開のリポジトリで行い、次の版でここに入ります。

Adding one command to stopped.txt or runs.txt? Then the command and what it does
are enough. The tests may fail until we write the rule.
stopped.txt か runs.txt に1つ足すだけなら、コマンドと、何が起きるかだけで十分です。
こちらでルールを書くまで、テストは失敗することがあります。
-->

## What changes, and why / 何を、なぜ変えるか

## Commands that are judged differently / 判定が変わるコマンド

<!-- As text. Never run a dangerous one to check. / 文字で。確かめるために、危険なコマンドを実行しないでください -->

| Command | Before | After |
|---|---|---|
| | | |

## Checked / 確かめたこと

- [ ] `pnpm typecheck`, `pnpm build` and `pnpm test` pass / 3つとも通った
- [ ] New verdicts are in `packages/rules/tests/cases/`, with similar ordinary commands in `runs.txt` / 判定の例を足した。似ている普段のコマンドも `runs.txt` に足した
- [ ] No real secrets, names or private addresses / 本物の秘密の値、名前、公開していないアドレスは入っていない
