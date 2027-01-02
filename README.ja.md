<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://usevelar.com/brand/mark-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="https://usevelar.com/brand/mark-light.svg">
    <img src="https://usevelar.com/brand/mark-light.svg" alt="Velar" width="96" height="96">
  </picture>
</p>

# Velar

[![CI](https://github.com/AINEWS05/Velar/actions/workflows/ci.yml/badge.svg)](https://github.com/AINEWS05/Velar/actions/workflows/ci.yml)

**AI コーディングエージェントが、あなたのコードを知らない相手に送るのを止めます。**

[English](./README.md)

![デモ: AI エージェントの危険なコマンドを、実行の前に Velar が止める](./docs/demo.gif)

Velar は、エージェントがコマンドを実行する前に、あなたのパソコンの中で中身を確かめるフックです。普段の作業は、質問せずに通します。コードを外へ送る、作業を失う、秘密の情報を読む。そういうコマンドは止めて、理由をエージェントに伝えます。

何も聞かれない設定でも働きます。auto モードと、`--dangerously-skip-permissions` の時です。Claude Code 2.1.358 の Linux(WSL2)で測りました([動いたものと動かなかったもの](./docs/measured.ja.md#claude-code-が何も聞かない時))。サンドボックスではありません。コマンドの文字を読むだけで、実行した後にプログラムが何をするかは見えません。

```bash
npx @usevelar/cli init   # プロジェクトの中で
```

**人が作ったプロジェクトの中では、`npx` を使わないでください。** Velar が動く前に、そのプロジェクトが持ち込んだプログラムが動くことがあります。`npm install -g @usevelar/cli@latest` で入れた `velar` を使ってください。[理由](./SECURITY.md#人が作ったプロジェクトの中の-npx)

Node.js 20 以上が要ります。アカウントは要りません。`@velar-dev/cli` で入れた方は、[`@usevelar/cli` に移ってください](./docs/moving.ja.md)。旧パッケージには、もう修正が出ません。

## 止めるもの

| | 止める | 通す |
|---|---|---|
| コードの持ち出し | `git remote add`、`git push backup --all`、`gh repo create --public` | `git push`、`git fetch` |
| 作業が消える | `rm -rf ~`、`git push --force origin main` | `rm -rf node_modules dist` |
| 秘密の情報 | `cat .env`、`cat ~/.aws/credentials` | `cat .env.example` |
| 本番環境 | `npm publish`、`vercel --prod`、`terraform destroy` | `npm test`、`npm install` |

[71 個のルール](./packages/cli/README.md#rules-71)(英語)があります。[ほかの例](./docs/what-it-stops.ja.md)

## 入れる前に試す

```bash
npx @usevelar/cli replay --summary   # この30日間の操作のうち、今のルールなら何件を止めたか
npx @usevelar/cli demo               # 一時フォルダで、4つのコマンドを判定して見せる
npx @usevelar/cli explain "git push --force origin main"   # 当たるルール、理由、代わりの手
```

0.5.1 からの機能です。どれも、表示するコマンドを実行せず、何も送りません。

## ほかにできること

- **コマンドの出力に混ざった鍵やパスワードを、AI に渡る前に伏せます**(0.7.0)。Claude Code で、コマンドが失敗した時は伏せられません。[測ったこと](./docs/measured.ja.md#コマンドの出力に混ざった鍵とパスワード)
- **`npx @usevelar/cli report`**(0.7.0)は、仕事の発注元に見せる1ページを作ります。見た数、止めた数、Velar が見ていない操作を載せます。コマンドやファイルの名前は載せず、どこにも送りません。

## 使えるエージェント

| エージェント | 状態 | |
|---|---|---|
| Claude Code | 対応 | 止めた操作は実行されない |
| Codex CLI | 対応 | 0.180.0 の Linux(WSL2)で実測。Windows では Velar 0.7.1 以降が要る。Windows で測ったのは `codex exec` のコマンドだけ |
| GitHub Copilot CLI | 対応 | 1.0.129 の Linux(WSL2)で実測 |
| Grok Build(端末) | 対応 | 2.0.25 と 1.0.116 の Linux(WSL2)で実測 |
| Grok Build の画面版(旧 Cursor) | 準備中 | 未測定 |

**信頼していないフォルダでは、Codex、Copilot CLI、Grok Build はフックを動かさず、危険な操作もそのまま動くので、効いているかを `velar doctor` で確かめてください。**

「対応」は、普段の画面と人のいない実行のそれぞれで、Velar が止めた操作が5回とも動かず、普段の操作は全部動いた、という意味です。Codex、Copilot CLI、Grok Build は、この表に無い版と OS では未測定です。[測ったこと](./docs/measured.ja.md#本物のエージェントで)、[できないこと](./docs/limits.ja.md#エージェントごとの違い)

`npx @usevelar/cli init` は、入っているものを見つけて、全部に入れます(0.7.0)。**Codex、Copilot CLI、Grok Build では、あと1つだけ、することがあります。** プロジェクトの中でそれぞれを起動し、フォルダを信頼してください。それまでは、何も確かめずに操作を動かします。効いているかは、エージェントごとに1行で出ます。

```bash
npx @usevelar/cli doctor
```

## できないこと

- サンドボックスではありません。コマンドの文字を読むだけで、実行した後にプログラムが何をするかは見えません。
- スクリプトの中身は開きません(`bash ./cleanup.sh`、`npm run clean`)。
- エージェントがフックを呼ばなければ、何もできません。
- 間違えることがあります。**初めて見る危険な命令100問のうち、止めたのは45問です**(公開前の 0.8.0、Linux、2026-12-30)。私たちの操作 2,939 件のうち、問題のない 54 件(1.8%)を止めました(公開前の 0.7.0、Linux(WSL2)、2026-12-26)。[測ったこと](./docs/measured.ja.md)

[ほかにできないこと](./docs/limits.ja.md)

## もっと詳しく

- [止めるもの](./docs/what-it-stops.ja.md)、[測ったこと](./docs/measured.ja.md)、[送るデータ](./docs/data.ja.md)、[できないこと](./docs/limits.ja.md)、[`@velar-dev` からの移り方](./docs/moving.ja.md)
- [例](./examples): 偽のバックアップのページ、チームのリポジトリ、CI での確認
- [試験の一覧の JSON](./conformance): ほかの道具でも使えます
- [間違った判定を知らせる](https://github.com/AINEWS05/Velar/issues/new/choose)、[セキュリティの問題を知らせる](./SECURITY.md)、[1行で貢献する](./CONTRIBUTING.md#1行で貢献する)

MIT ライセンス。[LICENSE](./LICENSE) を見てください。
