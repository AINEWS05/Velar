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

## 使えるエージェント

| エージェント | 状態 | |
|---|---|---|
| Claude Code | 対応 | 止めた操作は実行されない |
| Codex CLI | プレビュー | 0.180.0 の Linux(WSL2)で実測。止めた操作は実行されなかった。古い版の Windows では、止めても実行された |
| GitHub Copilot CLI | プレビュー | 1.0.129 の Linux(WSL2)で実測。止めた操作は実行されなかった |
| Grok Build(端末) | プレビュー | 1.0.116 の Linux(WSL2)で実測。止めた操作は実行されなかった |
| Grok Build の画面版(旧 Cursor) | 準備中 | 未測定 |

ほかの版と OS は未測定です。[詳しく](./docs/limits.ja.md#エージェントごとの違い)

```bash
npx @usevelar/cli codex-init              # Codex CLI
npx @usevelar/cli init --target copilot   # Claude Code を使わず、Copilot CLI だけの時
npx @usevelar/cli init --target grok      # Claude Code を使わず、Grok Build だけの時
```

Copilot CLI と Grok Build は、`init` が Claude Code の設定に書いたフックも読みます。

## できないこと

- サンドボックスではありません。コマンドの文字を読むだけで、実行した後にプログラムが何をするかは見えません。
- スクリプトの中身は開きません(`bash ./cleanup.sh`、`npm run clean`)。
- エージェントがフックを呼ばなければ、何もできません。
- 間違えることがあります。私たちの操作 2,939 件のうち、問題のない 54 件(1.8%)を止めました。[測ったこと](./docs/measured.ja.md)

[ほかにできないこと](./docs/limits.ja.md)

## もっと詳しく

- [止めるもの](./docs/what-it-stops.ja.md)、[測ったこと](./docs/measured.ja.md)、[送るデータ](./docs/data.ja.md)、[できないこと](./docs/limits.ja.md)、[`@velar-dev` からの移り方](./docs/moving.ja.md)
- [例](./examples): 偽のバックアップのページ、チームのリポジトリ、CI での確認
- [試験の一覧の JSON](./conformance): ほかの道具でも使えます
- [間違った判定を知らせる](https://github.com/AINEWS05/Velar/issues/new/choose)、[セキュリティの問題を知らせる](./SECURITY.md)、[1行で貢献する](./CONTRIBUTING.md#1行で貢献する)

MIT ライセンス。[LICENSE](./LICENSE) を見てください。
