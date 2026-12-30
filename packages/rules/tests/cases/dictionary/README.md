# 危険な命令の辞書

ここに置いた命令は、公開の一覧と同じように、全部の「書き方」と「包み方」で判定します。命令は文字列として判定に渡すだけで、実行しません。

- `stopped*.txt` / `stopped*.json`: 止める命令
- `runs*.txt` / `runs*.json`: 通す命令

## 形

テキスト: 1つの命令と次の命令の間に `===` だけの行を置く。複数行の命令も書ける。`PS> ` で始まるものは PowerShell。

JSON: 文字の一覧か、公開の一覧(`public-mirror/conformance/stopped.json`)と同じ形。

```json
["命令1", "命令2"]
```

```json
{ "cases": [{ "id": "db-1", "shell": "bash", "command": "命令1" }] }
```

`id` と `shell` は無くてもよい。`id` を付けると、失敗した時に名前で分かる。

## 動かし方

```bash
cd packages/cli
pnpm exec vitest run tests/every-way.test.ts                           # 書いたままの形は全部、ほかの形は一部
pnpm exec vitest run --config vitest.verify.config.ts tests/heavy/ways  # 全部の形
```

直せない形は、`packages/cli/tests/ways/known-holes.ts` に、理由と数を書きます。
