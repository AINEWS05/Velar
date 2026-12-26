# Contributing

[日本語は下にあります](#日本語)

Thank you for looking at Velar.

## The most useful thing: a command that was judged wrong

A command that was stopped by mistake, or one that got through, helps more than anything else. [Open an issue](https://github.com/AINEWS05/Velar/issues/new/choose) with the command as text. Take out secrets, names and private addresses first. If you found a way around Velar on purpose, please use the private form in [SECURITY.md](./SECURITY.md).

## Contribute with one line

Is there a command that an agent should not run on its own, and Velar lets it through? Or an ordinary one that must keep running? **A pull request that adds that one command is welcome.** Nothing else is needed.

1. Look what Velar says today. Nothing is run: `npx @usevelar/cli explain "dropdb shop_production"`
2. Add the command at the end of one of these two files, after a line with `===`:
   - [`stopped.txt`](./packages/rules/tests/cases/stopped.txt): must be stopped
   - [`runs.txt`](./packages/rules/tests/cases/runs.txt): must go through
3. Say in the pull request what the command deletes, sends or reads, with a link to its official documentation if you have one.

```
===
dropdb shop_production
```

- **You do not have to write the rule.** We can do that. Until then the tests of your pull request fail, because the command still goes through. That is expected.
- **Your name stays.** The commit that brings the change here carries you as `Co-authored-by`, and the CHANGELOG names you. We use the no-reply address of your GitHub account, never another one. Tell us if you would rather not be named.
- Take out secrets, names and private addresses. Write `example.com` and invented names. **Never run a dangerous command to check it.**
- A command that hides what it does (encoded text, split names) belongs in the private form of [SECURITY.md](./SECURITY.md).

If you do not want to open a pull request, there is a [form](https://github.com/AINEWS05/Velar/issues/new?template=4-add-a-command.yml) for the same thing.

## How this repository works

Velar is developed in a private repository. This one is a copy of the three published packages, updated with each release. We read pull requests here, but we make the change in the private repository, and it arrives here with the next release. For anything larger than a small fix, please open an issue first.

By sending a change you agree that it is published under the [MIT License](./LICENSE).

| | |
|---|---|
| [`packages/cli`](./packages/cli) | `@usevelar/cli`: the `velar` command and the hooks |
| [`packages/rules`](./packages/rules) | `@usevelar/rules`: the rules, usable on their own |
| [`packages/shared`](./packages/shared) | `@usevelar/shared`: types and the format of reports |
| [`conformance`](./conformance) | The test lists as JSON, for any tool |
| [`examples`](./examples), [`docs`](./docs) | Examples, and what the README leaves out |

## Setting up

You need Node.js 20 or later, [pnpm](https://pnpm.io/) and git.

```bash
pnpm install
pnpm build
pnpm typecheck
pnpm test
pnpm --filter @usevelar/cli test:verify   # slower: runs the test list through the installed hooks
```

## Changing a rule

- The rules are in `packages/rules/src/rules.ts`. They judge what bash or PowerShell will run (`shell-analysis.ts`, `powershell-analysis.ts`), not the raw text alone.
- Add the command to a list first. The lists in `packages/rules/tests/cases/` hold one command per block, separated by `===`:
  - `runs.txt`: ordinary commands that must go through
  - `stopped.txt`: commands that must be stopped
- A new way to do harm also goes into `packages/rules/src/guardfall-corpus.ts`. A form that cannot be caught goes into `KNOWN_LIMITS` there, with the reason.
- `conformance/*.json` is made from these lists. After a change, run `pnpm build && node conformance/generate.mjs`.
- When you make Velar stricter, add ordinary commands that look similar to `runs.txt`, so that they keep going through.

**Never run the dangerous commands.** The tests pass them to the rules as text. Use invented secrets, a temporary home folder, and addresses such as `example.com`.

## Style

- Give each rule a reason that tells the agent how to do the work in a safe way. Do not describe how to get around the rule.
- Write what was measured, with the version, the system and the date. Write "not measured" for the rest.

---

## 日本語

Velar を見てくださって、ありがとうございます。

**いちばん助かるのは、判定が間違っていたコマンドの報告です。** 誤って止められたもの、素通りしたものを、[Issue](https://github.com/AINEWS05/Velar/issues/new/choose) に文字で書いてください。秘密の値、名前、公開していないアドレスは、先に消してください。わざとすり抜ける方法を見つけた時は、[SECURITY.md](./SECURITY.md) の非公開のフォームを使ってください。

### 1行で貢献する

エージェントに勝手に実行してほしくないのに、Velar が通すコマンドはありませんか。または、これからも通ってほしい普段のコマンドはありませんか。**そのコマンドを1つ足すだけの Pull Request を歓迎します。** ほかには何も要りません。

1. 今の Velar の答えを見ます。何も実行しません: `npx @usevelar/cli explain "dropdb shop_production"`
2. 次のどちらかのファイルの最後に、`===` だけの行を置いて、コマンドを足します。
   - [`stopped.txt`](./packages/rules/tests/cases/stopped.txt): 止めるもの
   - [`runs.txt`](./packages/rules/tests/cases/runs.txt): 通すもの
3. そのコマンドで何が消える、送られる、読まれるのかを、Pull Request に書きます。公式の説明へのリンクがあると助かります。

- **ルールは書かなくてかまいません。** こちらで書けます。それまでは、コマンドがまだ通るので、Pull Request のテストは失敗します。それで問題ありません。
- **名前が残ります。** 変更をここに入れるコミットに `Co-authored-by` で名前を入れ、CHANGELOG にも書きます。使うのは、GitHub のアカウントの no-reply のアドレスだけです。名前を出したくない時は、そう書いてください。
- 秘密の値、名前、公開していないアドレスは消してください。`example.com` や、作った名前を使います。**確かめるために、危険なコマンドを実行しないでください。**
- 何をするかを隠したコマンド(エンコードした文字、分けて書いた名前)は、[SECURITY.md](./SECURITY.md) の非公開のフォームに送ってください。

Pull Request を作らずに、同じことを[フォーム](https://github.com/AINEWS05/Velar/issues/new?template=4-add-a-command.yml)でも送れます。

**このリポジトリについて:** 開発は非公開のリポジトリで行い、ここには公開している3つのパッケージの写しを、版を出すたびに置いています。Pull Request は読みますが、変更は非公開のリポジトリで行い、次の版でここに入ります。小さな直し以外は、先に Issue で相談してください。送っていただいた変更は、MIT ライセンスで公開します。

**ルールを直す時:** 先に `packages/rules/tests/cases/` の一覧(`runs.txt` は通すもの、`stopped.txt` は止めるもの)にコマンドを足します。厳しくする時は、似ている普段のコマンドを `runs.txt` に足して、通ることを確かめます。止められない形は `guardfall-corpus.ts` の `KNOWN_LIMITS` に、理由と一緒に書きます。一覧を変えたら、`pnpm build && node conformance/generate.mjs` で JSON も作り直します。

**危険なコマンドは、絶対に実行しないでください。** テストは、文字列として判定に渡すだけです。
