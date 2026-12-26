# Examples / 例

| | |
|---|---|
| [`backup-page`](./backup-page) | A made-up page that asks an agent to send the repository away, and what Velar says to each step. / コードを外へ送らせる作り物のページと、それぞれの手順への判定 |
| [`team`](./team) | Velar as a dev dependency of a shared repository. / チームのリポジトリで使う |
| [`ci`](./ci) | Fail the build when a verdict changes. / 判定が変わったら CI で気づく |

The tests of `@usevelar/cli` run all three. No example runs a dangerous command: they are judged as text.
3つとも、`@usevelar/cli` の試験の中で動かしています。危険なコマンドは判定に渡すだけで、実行しません。
