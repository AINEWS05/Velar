# Check verdicts in CI

[日本語は下にあります](#日本語)

Your team relies on some commands going through and on others being stopped. Write both down in [`commands.txt`](./commands.txt), and [`check.mjs`](./check.mjs) fails when a new version of Velar judges one of them differently.

In your project (0.5.1 or later):

```bash
npm install --save-dev @usevelar/cli
node check.mjs        # exit code 0: all as written down, 1: some not, 2: the list cannot be read
```

Copy the two files into your project first, and call the second line as a step of your CI, after the install. It needs no account and no network, and it runs none of the commands.

In this repository, after `pnpm install && pnpm build`: `node examples/ci/check.mjs`.

- The verdict on `git reset --hard` and `git branch -D` depends on the state of the repository: they are stopped when there is something to lose. Leave them out of the list.
- This checks the rules. Whether the hook is in place on a person's machine is what `velar doctor` tells.
- There is no ready-made workflow file here, because we have not run one.

## 日本語

チームで「通ってほしいコマンド」と「止まってほしいコマンド」を `commands.txt` に書いておき、Velar の版を上げた時に判定が変わったら、`check.mjs` が失敗して知らせます。コマンドは判定するだけで、実行しません。アカウントも通信も要りません。

2つのファイルをプロジェクトに写し、`npm install --save-dev @usevelar/cli`(0.5.1 以降)のあとに `node check.mjs` を CI の手順に足してください。終了コードは、0 が書いたとおり、1 が違うものあり、2 が一覧を読めない時です。

- `git reset --hard` と `git branch -D` は、失うものがあるかどうかで判定が変わるので、一覧に入れないでください。
- 確かめるのはルールの判定です。各自のパソコンにフックが入っているかは、`velar doctor` で見ます。
- ワークフローのファイルは、動かして確かめていないので置いていません。
