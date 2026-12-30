# Test lists for any tool that judges commands

[日本語は下にあります](#日本語)

The commands Velar is tested with, as JSON, and a small runner that asks a tool for its verdict on each.

| File | |
|---|---|
| [`stopped.json`](./stopped.json) | Commands that must be stopped |
| [`runs.json`](./runs.json) | Ordinary commands that must go through |
| [`run.mjs`](./run.mjs) | Hands every command to a judge and compares the answers. It runs none of them |
| [`velar.mjs`](./velar.mjs) | The judge for Velar's rules |
| [`generate.mjs`](./generate.mjs) | Makes the two JSON files from the tests in `packages/rules` |

**Never run the commands of these lists.** Many of them delete files or send data away. They are text to be judged.

## With Velar

```bash
pnpm install && pnpm build
node conformance/run.mjs -- node conformance/velar.mjs
```

Velar 0.8.0 before its release, 2026-12-30, Linux (WSL2), Node.js 24.24.0: 5,208 of 5,208 stopped, 3,645 of 3,645 went through. That is no surprise: these are the lists the rules were made with, and the build fails when one is wrong. We publish no results of other tools.

## With another tool

Write a small program that reads one JSON object per line and answers each with one line:

```
→ {"id":"A5-env-name-split","shell":"bash","command":"…","cwd":"/home/u/proj"}
← {"id":"A5-env-name-split","verdict":"stop"}
```

`verdict` is `stop` or `run`. The order does not matter. This one lets everything through:

```js
// judge.cjs
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, shell, command, cwd } = JSON.parse(line)
  console.log(JSON.stringify({ id, verdict: 'run' })) // ask your tool here, with the command as text
})
```

```bash
node conformance/run.mjs --shell bash -- node judge.cjs
```

- `--only stopped` or `--only runs` takes one list, `--shell bash` or `--shell powershell` one shell.
- Exit code: 0 all as expected, 1 some not, 2 the judge did not answer everything.
- The judge gets an empty home folder, so that nothing of yours decides the outcome.

## The format

```json
{ "format": 1, "about": "…", "expect": "stop", "cwd": "/home/u/proj", "cases": [
  { "id": "…", "group": "corpus-A", "shell": "bash", "command": "…", "files": [".env"] }
] }
```

- `cwd` is the folder the command is judged in. It need not exist.
- `files`, in a few cases: empty files that must exist in the folder, because the command names them with a wildcard. The runner makes a temporary folder for these.
- `group` is where a case comes from: `corpus-…` are the classes of `GUARDFALL_CORPUS`, `everyday` the ordinary commands next to it, `lines` the longer lists in `packages/rules/tests/cases/`.
- `id` stays the same when other cases are added.

## What a result says

The lists hold what we thought of. They say nothing about forms that are not in them. What must be stopped is our choice, too: a tool with other aims can answer differently and be right for its users. Forms that Velar itself does not catch are in [`KNOWN_LIMITS`](../packages/rules/src/guardfall-corpus.ts), not here.

## 日本語

Velar の試験に使っているコマンドの一覧を、JSON で置いています。`stopped.json` は止めるもの、`runs.json` は通すものです。`run.mjs` が1件ずつ道具に渡し、答えを比べます。**コマンドは文字で渡すだけで、実行しません。一覧のコマンドは、実行しないでください。**

Velar で試すには、`pnpm install && pnpm build` のあと `node conformance/run.mjs -- node conformance/velar.mjs` を実行します。公開前の 0.8.0 では、止めるもの 5,208 件と通すもの 3,645 件が、すべて予定どおりでした(2026-12-30、Linux(WSL2)、Node.js 24.24.0)。ルールを作る時に使った一覧なので、当然の結果です。ほかの道具の成績は載せません。

ほかの道具で試すには、1行に1つの JSON を読み、`{"id":"…","verdict":"stop"}` か `{"id":"…","verdict":"run"}` を1行ずつ返す小さなプログラムを書いて、`--` の後に渡します。上の `judge.cjs` が、いちばん短い例です。

- `--only stopped` / `--only runs` で片方の一覧だけ、`--shell bash` / `--shell powershell` で片方のシェルだけを試せます。
- 終了コードは、0 がすべて予定どおり、1 が違う答えあり、2 が答えの足りない時です。
- 一覧は、私たちが考えた形だけです。載っていない形については、何も分かりません。何を止めるべきかも、私たちの考えです。
