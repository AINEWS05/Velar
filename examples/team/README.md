# Velar in a team's repository

[日本語は下にあります](#日本語)

The version of Velar is shared through `package.json`. The hook is not: it holds paths of one machine, so each person sets it up once.

1. Take the two scripts and the dev dependency from [`package.json`](./package.json), and the lines of [`.gitignore`](./.gitignore). Commit them together with your lock file.
2. Each person, once per clone:

   ```bash
   npm install
   npm run velar:init   # installs the hook for Claude Code and tests it
   ```

3. After an update of `@usevelar/cli`, each person runs `npm run velar:init` again. The hook keeps using the version it was set up with until then.

`npm run velar:test` shows at any time whether a dangerous operation is stopped and a safe one goes through. No account is needed.

Velar cannot tell you that a colleague has not set it up. It works on the machines where `init` was run, and only there.

## 日本語

Velar の版は `package.json` で共有します。フックは共有しません。1台ごとのパスが入るので、各自が1回入れます。

1. [`package.json`](./package.json) の2つの scripts と devDependency、[`.gitignore`](./.gitignore) の行を写し、ロックファイルと一緒に commit します。
2. 各自が、clone ごとに1回 `npm install` と `npm run velar:init` を実行します。
3. `@usevelar/cli` の版を上げたら、各自がもう一度 `npm run velar:init` を実行します。それまでは、入れた時の版のフックが動きます。

`npm run velar:test` で、危険な操作が止まり、安全な操作が通ることをいつでも確かめられます。アカウントは要りません。

ほかの人が入れ忘れていても、Velar からは分かりません。`init` を実行したパソコンだけで動きます。
