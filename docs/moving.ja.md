# `@velar-dev/cli` からの移り方

[English](./moving.md) · [README に戻る](../README.ja.md)

0.5.0 から、Velar は `@usevelar/cli`(と `@usevelar/rules`、`@usevelar/shared`)として公開します。`@velar-dev` を持つ npm アカウントに入れなくなったため、旧パッケージの更新(セキュリティの直しも)も、非推奨の印を付けることもできません。

使っているプロジェクトごとに、次を実行してください。

```bash
npx @usevelar/cli@latest init            # Claude Code
npx @usevelar/cli@latest codex-init      # Codex を使っている場合
```

新しい CLI が、旧パッケージのフックを見つけて置き換えます。そのあと `npx @usevelar/cli@latest doctor` で「旧パッケージ @velar-dev/cli を使っています」と出なければ、切り替えは終わりです。

0.7.0 からは、AI が昔の名前で `init` を打つと、版の指定があってもなくても止めます。0.4.7 以前の古いフックに戻ってしまうためです。

設定、`velar` コマンド、`~/.velar/` フォルダはそのままです。`~/.velar/vendor/` の下の古い版は、自動では消しません。使うプロジェクトが無くなったら、消してかまいません。

新しい版は、GitHub Actions から npm の trusted publishing で公開します。各版には、このリポジトリから作られたことを示す provenance が付きます。
