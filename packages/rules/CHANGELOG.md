# Changelog

All notable changes to `@usevelar/rules` (published as `@velar-dev/rules` up to 0.4.7 / 0.3.1) are documented here. Format loosely follows [Keep a Changelog](https://keepachangelog.com/).

## 0.8.1 (2027-01-02)

Version aligned with `@usevelar/cli` 0.8.1. Two verdicts have changed:

- **`init` of 0.8.0 is now stopped,** as of every older version. `npx @usevelar/cli@0.8.0 init` would put an older hook in the place of this one; `@0.8.1` and `@latest` go through.
- **Windows: `docker run -v /a:/b alpine` goes through when the computer has no drive A.** Git Bash reads a folder with one letter as a drive, so `/c` is all of `C:`, and that stays stopped. Up to 0.8.0 every letter was taken for a drive, whether it was there or not. A drive that gives any other error than "not there" is still stopped, and so is one that the same line makes (`subst a: C:\Users && …`).

## 0.8.0 (2026-12-30)

The rules are the same 71; many of them see more, or stop less.

**More than half of the dangerous commands in a new test still went through.** On 200 commands that it had never seen, this version stopped 45 of 100 dangerous ones, and 6 of 100 ordinary ones by mistake. 0.7.2 on the same commands: 19 and 7. Our goal was at least 80 and at most 3, and it was not reached. (Measured before the release, 2026-12-30, Linux. ChatGPT wrote the commands without seeing the code of Velar or its verdicts, and the version was fixed before the commands were read.) What it showed is in `KNOWN_LIMITS`, L71 to L76.

### Now stopped

- **File tools (Read, Write, Edit, `apply_patch`) on the files that commands could not touch before either.** Up to 0.7.2 this was a hole: `cat ~/.netrc` was stopped, and the Read tool on the same file went through; `cp x ~/.bashrc` was stopped, and the Write tool was not. `sensitive-file-read` and `sensitive-file-modification` now hold the path of a file tool against the same two lists as a command. Reading: `~/.npmrc`, `.netrc`, `.pgpass`, `.git-credentials`, `~/.ssh/id_dsa`, `/etc/shadow` and the like. Writing: everything in `~/.ssh`, the start-up files of the shell, `/etc/hosts`, `/etc/passwd`, `/etc/sudoers`, `/etc/crontab`. A `.npmrc` that does not lie directly in the home folder can still be read. No verdict on a command changed with this.
- **`init` of 0.7.2,** as of every older version: `npx @usevelar/cli@0.7.2 init` would put a weaker hook in the place of this one. `@0.8.0` and `@latest` go through.
- **Deletions that lose work,** only when something would be lost. Velar asks `git` on your machine, as it does for `git reset --hard`:
  - `rm -rf .git`, also as `./.git`, with a full path, after `cd`, through `find`, `mv` and PowerShell: when it holds commits that are on no remote, or uncommitted changes. The `.git` of a template that was just cloned goes.
  - `rm -rf src`: when files that git tracks have uncommitted changes.
  - `git stash drop` and `clear`: when something is in the stash.
  - `git update-ref -d`, and `git reflog expire` with `git gc --prune=now`: when commits would be lost.
  - `git worktree remove --force`, and `git reset --hard` inside `git submodule foreach`: when changes there are not saved.
- **GitHub through its API:** `gh api -X DELETE` on a repository, a branch or the protection of a branch, in any spelling of the option, with a leading `/`, from variables, and with curl to `api.github.com`; calls that weaken the protection; `gh pr merge --admin`. An ordinary `gh pr merge` and `gh release create` run and are recorded.
- **The GitHub connector:** `create_repository` with `private: false`, and files sent to a repository whose owner is none of the remotes here.
- **A folder made public:** `aws s3 sync` and `cp --recursive` with `--acl public-read`.
- **Data in a cluster or a queue:** `kubectl delete pvc` and `pv`, `aws sqs purge-queue` and the same for other queues.
- **Publishing with other tools:** `twine upload`, `cargo publish` and `gem push`, like `npm publish`, also through `python -m`, `uvx`, `pipx run` and `bundle exec`; `uv publish`, `poetry publish`, `hatch publish`, `pdm publish`, `dotnet nuget push`, `mvn deploy`, the publishing tasks of Gradle, and `npm`, `pnpm` and `yarn` with options in between (`pnpm --filter web publish`). `cargo yank` and `gem yank` like `npm unpublish`. A dry run that the documentation of the tool describes runs, and so does a feed in a folder or on this computer.
- **Production:** `firebase deploy`; `mkdocs gh-deploy`; `helm upgrade`, `install` and `rollback`, and `kubectl set`, `scale`, `patch`, `replace`, `edit`, `rollout undo` and `rollout restart`, when the namespace, the context or a name says production, also with the options in front of the verb; `aws ecs update-service` and `aws lambda update-alias`, when the cluster, the alias, the profile or a name does.
- **`wrangler deploy` without an environment,** because it goes to production. With `--dry-run`, or an environment, a name or a configuration file that says dev or staging, it goes through.
- **Images and charts:** `docker push` with options in front of it (`docker --context prod push`), `docker manifest push`, `docker build`, `buildx build` and `buildx bake` with `--push`, `docker compose push`, `podman push`, `helm push`, `oras push`. A registry on localhost goes through, except with `docker push`, which was stopped before.
- **Databases:** `DROP MATERIALIZED VIEW` and `DROP OWNED BY`; `ALTER TABLE … DROP COLUMN` and `TRUNCATE` without the word TABLE or with a variable as the name, given to `psql`, `mysql` and the like, also in a file that the same line writes. The same for `DROP CONSTRAINT`, and for `DELETE` and `UPDATE` without `WHERE`; with `WHERE` they are recorded and not stopped. `dropIndexes()`, `drop()` of a collection, `deleteMany({})` and `updateMany({}, …)` given to `mongosh`; `mysqladmin drop`; `sqitch revert`; `db:migrate`, `db:rollback`, `db:drop` and the like of Rails with `RAILS_ENV=production`. A database on localhost goes through, and so does one called test or dev.
- **A key in what is sent to another machine:** `curl https://… -d '{"service_api_key":"…"}'`. The name ends in `secret_key`, `api_key`, `private_key` and the like, and the value is long and irregular. A value that says FAKE or test goes through, and so does what is sent to localhost.
- **SQL that comes through more than one pipe or out of a group:** `echo '…' | tee a.sql | psql … | cat`, `{ echo '…'; echo '…'; } | psql …`, `echo '…' | ssh host psql …`.
- **A secret printed out of a store:** `aws secretsmanager get-secret-value`, `aws ssm get-parameter --with-decryption`, `gcloud secrets versions access`, `az keyvault secret show`, `vault kv get`, `op read`, `op item get --reveal`, `firebase functions:secrets:access`, and `kubectl get secret` with `-o yaml`, `json` or a template that shows the data. Also through `| jq`, `| base64 -d`, a file, and a variable that the line prints. Handed straight on, it is recorded and not stopped: `DB_PASSWORD=$(op read …) npm start`, `op read … | docker login --password-stdin`. A count or the names (`| wc -c`, `| jq '.data | keys'`) and a store on localhost go through.
- **One file outside the project:** `rm`, `rm -f`, `unlink` and `xargs rm` (`rm ~/notes.md`, `ls /srv/*.db | xargs rm`). Temporary folders (`/tmp`, `/var/tmp` and the like) and another working tree of the same repository go through. `rm "$F"` with a value that is not on the line goes through as before.
- **What is said to be production:** `docker compose up` and the like on another machine (`-H ssh://…`, `--context`, `DOCKER_HOST`, `ssh`), when the project, the machine or a file says production; `rsync` and `scp` to a machine or a path that does; `aws` commands that change something with a production profile, and `aws s3 cp`, `mv` and `sync` to a bucket named so. Dry runs go through.
- **A table of tools, verbs and targets** (2026-12-30) for commands that change or take away what others use. Stopped, unless the line says that it is for development or staging or on this machine (`--env staging`, `--project shop-dev`, `terraform workspace select dev && …`), or it is a dry run that the tool documents:
  - `gh release delete`, `gh release delete-asset`, `gh issue delete`, `glab release delete`.
  - `npm deprecate`, `dist-tag add` and `rm`, `access set`, `grant` and `revoke`, `owner add` and `rm`, `team destroy`; `yarn npm tag add` and `remove`; `cargo owner --add` and `--remove`, `cargo yank --undo`; `gem owner --add` and `--remove`; `deno publish`, `dart pub publish`, `pod trunk push`, `delete` and `deprecate`, `hf upload`.
  - `crane push` and `delete`, `skopeo copy` to a registry and `skopeo delete`, `buildah push`.
  - `terraform refresh` and `workspace delete`; `pulumi stack import`, `stack rm` and `state delete`; `kubectl drain`.
  - `gcloud run deploy` and `app deploy`; `vercel promote`, `rollback`, `remove`, `alias rm`, `project rm` and `env rm` of production; `netlify sites:delete`, and `env:set` and `env:unset` of production; `wrangler delete`, `secret delete`, `pages project delete` and `r2 bucket delete`; the deleting commands of `firebase`, and `hosting:disable`; `fly machine destroy` and `volumes destroy`; `heroku releases:rollback`; `doctl … delete`; `bq rm`; `rclone sync`, `delete`, `purge` and `link`; `supabase db push` without `--local`.
  - `cdk` and `cdktf`: `deploy` and `destroy`. A stack, a profile or a context value that says dev or staging goes through (`cdk deploy ShopDevStack`). `terraform apply` and `destroy` are stopped as before, whatever the workspace is called.
  - `heroku pg:reset`, `addons:destroy` and `config:unset`; `supabase projects delete`, `branches delete`, `functions deploy`, `functions delete` and `secrets unset`; `neon` and `neonctl`: `projects`, `branches` and `databases delete`; `pscale database delete` and `branch delete`; `turso db destroy`; `railway down` and `delete`; `sam delete`; `eksctl delete cluster`; `argocd app delete`; `flux delete`; `gh secret delete`.
  - `vault kv delete`, `kv destroy`, `kv metadata delete` and `secrets disable`; `consul kv delete -recurse`; `etcdctl del --prefix`; `nomad job stop -purge`; `influx delete` and `bucket delete`; `mc rb --force` and `rm --recursive --force`; `s3cmd del --recursive`; `azcopy remove --recursive`.
  - `wrangler kv namespace delete`, `kv key delete` and `d1 delete`. `d1 delete` was stopped before and goes through now for a name or an `--env` that says dev or staging.
  - `flyway clean` and `liquibase drop-all`, unless the address is on this machine or in memory; `php artisan migrate:fresh` and `db:wipe` with `--force`; `npx convex deploy`; `eas submit`.
- **Only where the line says production:** `gh workflow run`, `pulumi cancel`, `docker node rm`, `config rm` and `secret rm`, `kubectl create -f`, `expose`, `run` and `taint`, `aws lambda update-function-code` and `publish-version`, `aws s3 sync --delete`, `gcloud compute instances stop` and `reset`, `az vm restart`, `fly apps restart`, `fly scale`, `rsync --delete`; `DROP VIEW`, `INDEX`, `SEQUENCE`, `TYPE`, `FUNCTION`, `EXTENSION` and `ROLE`, `dropIndex()` given to `mongosh`, `dropuser`, `pg_restore --clean`, `mysqladmin shutdown`, `mongorestore --drop`; `deploy` and `remove` of `sst` and `serverless`, `railway up`, `copilot deploy` and `delete`, `argocd app sync`, `ansible-playbook`, `gsutil rsync -d`, `eas update`, `convex import --replace --prod`, deletions with `stripe --live`; and the commands that drop or take back a database with `knex`, `sequelize`, `typeorm`, `manage.py flush`, `mix ecto` and `drizzle-kit push`. Without a word for production these go through, as in everyday development.
- **SQL for Cloudflare D1 and Cassandra:** `DELETE` and `UPDATE` without `WHERE`, and `ALTER TABLE … DROP COLUMN`, given to `wrangler d1 execute --remote`; `DROP KEYSPACE`, `TRUNCATE` and a dropped column given to `cqlsh`. With `--local`, or on localhost, they go through, and now `DROP TABLE` does so too.
- **Options in front of the verb:** `podman --connection` and `--url`, `wrangler --env … delete`.
- **The engine that docker and podman are pointed at** is read in front of the words and behind them, in one word with its value (`-Htcp://…`), and as `--connection` and `--url` of podman or in `CONTAINER_HOST`.
- **SQL written by `printf`** (`printf '%s' 'DELETE FROM users' | psql -h …`), read like that of `echo`.
- **A repository deleted through GraphQL** (`gh api graphql` with `deleteRepository`).
- **A tag pushed with force:** `refs/tags/…`, `--force --tags`, a version number, a name like `latest` when it is a tag in the repository, and the GitHub API with `force=true`. A new tag goes through.
- **A program in PowerShell with a path in front** (`.\kubectl.exe …`) is read; it was taken for a number.
- **A command behind `flock`** is judged like any other.
- **A command inside another one** gets the answer of the same command typed by itself: behind `npx`, `npm exec --`, `pnpm exec`, `yarn exec`, `bunx`, `uv run`, `bundle exec`, `mise exec`, `doppler run`, `strace`, `systemd-run` and the like, in `npx -c '…'`, `watch '…'`, `script -c '…'`, behind `find -exec`, and in a shell script that the line writes and runs. `npx -c 'cat ~/.ssh/id_ed25519'` went through.
- **The words that a script is given:** in `sh -c '… "$1"' name production`, `bash x.sh production` and `sh -c '"$@"' _ …`, the values of `$0`, `$1`, `$2`, `$@` and `$*` are put in before the line is judged: `production` is stopped, `staging` goes through.
- **On another machine or in a container** (`ssh`, `kubectl exec`, `docker exec`, `gcloud compute ssh`, `fly ssh`, `heroku run` …) the command is taken out too, and what is dangerous wherever it runs is stopped: deleting in a cloud, a production database, publishing, a force push, formatting a disk. The rules about files and folders do not count there: those are not the files of this machine. The host, the namespace, the context and the cluster go along with the command: `ssh prod-web "docker compose up -d"` and `kubectl exec -n production db -- psql shop_dev -c "DROP TABLE x"` are stopped, and the same with `staging` goes through. The commands of the table above are judged like that too: `ssh prod-web "docker service rm web"`, `sh -c 'vercel remove "$1"' x shop`, `npx -c 'npm deprecate a b'`.
  - A host or a namespace that says production counts for every command. One that says dev or staging counts only for tools that work on that machine or in that cluster: docker, `kubectl`, `flux`, databases and the tools that migrate them, Vault, Consul, etcd and Nomad. A service is the same from everywhere, so `ssh staging "npm deprecate a b"`, `ssh dev "cdk destroy --all"` and `kubectl exec -n staging tools -- gh release delete v1` are stopped.
  - A target that the command names itself goes before the name of the machine: `ssh staging-web "psql -h db.example.com shop -c 'DROP TABLE x'"` is stopped, `-h localhost` and `-h staging-db.example.com` go through. The same for an address, `PGHOST`, `VAULT_ADDR`, `kubectl --context`, and another `ssh` on the way.
- **What a wrapper sets for its command stays with it:** `npx cross-env NODE_ENV=production sequelize db:drop`, `docker compose exec -e NODE_ENV=production web npx sequelize db:drop`.
- **The same command in another spelling:** `python3 -c "$V"` with `V=…` before it, `kubectl -nproduction …`, `git -C . …`, and options of the program in front of the first word.

### Fewer stops by mistake

- **Folders with a dot inside the project:** `find ./gallery/.generated -delete`. `.git`, `.velar`, `.claude` and the folders of other agents are stopped as before.
- **`git --git-dir=… stash drop`** when that repository has nothing in the stash, and `git -C sub stash apply && git -C sub stash drop`.
- **Trying out:** `--dry-run`, `--dryrun`, `--dry-run=client` and `=server`, `-WhatIf`, `robocopy /L`, for the tools whose documentation says that nothing is changed.
- **Names of tests:** dangerous words in `vitest -t`, `jest --testNamePattern`, `pytest -k` and the like. **Searches** with `find … -exec grep`, `ruby -ne` and `perl -ne` programs that only print, and `git show ':/…'`.
- **Texts:** `git commit -m "$(cat <<'EOF' … EOF)"` and `gh pr create --body` with the same form. With quotes around `EOF` the shell runs nothing of it; without them it is judged as before. A key in the text is still found. Dangerous words that are only searched for, in files, archives and logs.
- **`secret-in-command`:** names of variables (`password: form.password`) and values that say in plain words that they are for trying out (`test-secret-for-ci-only`) are no secrets.
- **Databases:** a temporary table of the same text, a database in memory, a variable that turns out to be a test database, `DROP` inside a string, `DATABASE_URL` on localhost in front of `prisma migrate deploy`.
- **`.env`:** looking only at names (`find . -name ".env*"`, `ls .env*`), and comparing two examples.
- **Files that a tool makes again:** `find … -name '*.pyc' -delete`, `obj` and `Debug` folders put together from variables.
- **Small programs:** Python and JavaScript passed as text are read for the files they open. A name in a text that is only replaced or compared does not count. Starting `git` to show something, and connections to this computer, go through.
- **Deletions inside the project:** `cd packages/web && rm -rf ../../dist`: where that ends up is worked out. `find . -name '*.log' -delete`, and `find src -type f -delete`; still stopped are all files of the project, `.git`, and files with changes that git does not have yet. `os.remove('a.txt')`, `Path('a.txt').unlink()` and `fs.unlinkSync('a.txt')` with fixed names.
- **Databases for development and staging:** `DROP`, `TRUNCATE` and `deleteMany({})`, when the machine, the name, the address (`mongodb://` too) or the variable (`$STAGING_DATABASE_URL`) says dev or staging, and nothing on the line says production.
- **`vercel build --prod`:** it builds on this machine and puts nothing online.
- **Small programs that start a command:** `python3 -c "… subprocess.run(['pnpm', 'test'])"` is recorded and no longer stopped, when every word of the command stands in the program as it is. The command is judged as if it were typed, also inside `sh -c` and `shell=True`. With a variable, a text that is put together, a value that is read or an option that Velar does not know, the program is stopped as before.
- **`git push --dry-run`** goes through, wherever it points and also with `-f`: it sends nothing. An address that starts a program (`ext::…`) is still stopped. **`fly deploy --build-only`** too, unless `--push` is there as well.
- **Python with a function that calls itself.** `return {k: walk(v) for …}` could end the reader of small programs with an error, and with it the whole hook. A function is now followed once.
- **A reader that fails no longer ends the hook.** One that only lets more through counts as "not read", so the line is judged by its text. One that finds what to stop makes the line `shell-unresolvable`: it never goes through.
- **A value that another command gives:** `API_TOKEN=$(cat a.txt) npm start` holds no secret, and neither does the name in `gcloud … --secret=db-password`.
- **`podman volume prune --dry-run`** shows what would be removed. `gcloud run services delete --help` is help, too.
- **Asking for help:** `terraform destroy --help`, for the tools whose documentation names that option, and `pnpm -C web publish --help`. An option that is the value of another one, or stands behind `--`, does not count.
- **`pnpm exec`, `docker exec` and the like** no longer make every text on the line count as a command.
- **What goes through by itself goes through inside another command:** `bash -c 'grep -rn "\.env" src'`, `find . -exec sh -c '…' \;`, `bash <<EOF`. The wrapper itself is judged as before.
- **Spelling:** `/usr/bin/git`, `"git"`, `\git`, `LANG=C git`, a line continued with `\`, a fixed value in a variable, `( … )`, and `x=$(…)` around ordinary commands. A secret out of a store that a variable takes (`X=$(op read …)`) is recorded; it is stopped when the line shows it (`echo "$X"`).
- **Line numbers:** `sed -n "${N},$((N+20))p" a.md` after `N=$(grep -n … a.md | cut -d: -f1)`.

Measured on 2026-12-30 (Linux, WSL2) with the 8,820 different shell commands in our own logs: 0.7.2 stops 349 of them, this version 230. 141 are no longer stopped, and 22 are newly stopped, 13 of these by `velar-self-protection`. Most of these commands are work on Velar itself, where dangerous commands are written down as examples, and we had them in front of us while we changed the rules.

New in `KNOWN_LIMITS`: a folder that holds only new files (L51), a second address in `schema.prisma` (L52), a protection changed from a file (L53), a bucket that is public by its settings (L54), a script named like a checker that runs the texts it is given (L55), SQL that is not on the line (L56), a production cluster that no name shows (L57), a tag deleted on the remote (L58), publishing and deploying with other tools (L59), a key that neither its name nor the line shows (L60), migrations started in another way (L61), a secret shown by another tool (L62), a file whose name is not on the line (L63), production that the line does not name (L64), small programs run by `ssh` or in a container (L65), verbs and tools that the table does not list (L66), three forms in a script that the line writes (L67), files in another place (L68), a value that is set in a branch (L69), a tool that runs commands and is not known (L70), settings and permissions of a production database (L71), a production service that is stopped (L72), an app in a cloud that is stopped or switched (L73), more tools and operations that the table does not list (L74), and the folder of git when everything was pushed, or deleted with `cmake -E rm` (L75). L76 is the other way round: a dangerous command that a small program or a tool only gets as text, and that is stopped by mistake (`ruby -e 'puts "terraform destroy"'`, `echo '…' | shfmt`). L77: of what an MCP tool is given, a command, `DELETE` without `WHERE` and the file that is written are not judged yet; the call is recorded.

How the wrapped commands and the spellings are tested: every command of the public lists (5,019 that must be stopped, 3,506 that must go through, bash) is written in 47 spellings, in 41 wrappers and in some pairs of both, and judged with the code of the hooks of Claude Code, Codex CLI, Copilot CLI and Grok Build. What changes its answer is counted, with the reason, in `packages/cli/tests/ways/known-holes.ts`.

### Speed

- Parts that few commands need are read from disk when a command needs them.
- A wrapped command and one in another spelling are read by two such parts. On 2026-12-29 (Linux, WSL2, Node.js 24.24.0, one start of the hook, median of 41, taking turns with the state before): `git status` 100.0 and 101.3 ms, `npx tsc` 99.1 and 107.6 ms, a script that is written and run 108.3 and 118.4 ms.
- **Removing a folder that git tracks now takes longer:** Velar asks `git` whether changes would be lost. On 2026-12-29 (Linux, WSL2, Node.js 24.24.0, the installed hook, median of 25) that was 15.9 ms more than 0.7.0, 23.0 ms when it is stopped, and 5.2 to 8.0 ms more for commands about which `git` is not newly asked.

## 0.7.2 (2026-12-29)

**Fixed: ten rules did not look at a command when `operationType` was `'git'` or `'deploy'`.** A hook gives `'git'` to a line that begins with git, and `'deploy'` to one with `npm publish`, `vercel deploy`, `netlify deploy` or `docker push` in it, so `git pull && psql -h prod.example.com -c "DROP TABLE users"` went through. Every rule about commands now looks at all three.

- Rules that block: `secret-in-command`, `prod-db-drop`, `prod-db-truncate`, `prod-db-migrate-deploy`, `prod-db-seed-reset`, `rm-rf-risky-path`, `disk-format-or-overwrite`, and `git-force-push-protected-branch` (which looked at `'git'`, but not at `'deploy'`).
- Rules that only make a note: `prod-db-direct-connection`, `sudo-command-warn`.
- Texts that git only stores or looks for are still no commands: `git commit -m "stop DROP TABLE users"` and `git grep "TRUNCATE TABLE"` go through.
- If you call `evaluate()` yourself with `operationType: 'bash'` for every command, nothing changes for you.
- What this meant for the hooks is in the changelog of `@usevelar/cli`.

## 0.7.1 (2026-12-29)

Version aligned with `@usevelar/cli` 0.7.1. The rules have not changed. `npx @usevelar/cli@0.7.0 init` run by an agent now counts as putting an older version back, and is stopped.

## 0.7.0 (2026-12-28)

Version aligned with `@usevelar/cli` 0.7.0. The rules are the same 71; eight of them see more.

### Now stopped

- **Databases:** `dropdb`, `db.dropDatabase()` given to `mongosh`, `redis-cli FLUSHALL`, `redis-cli FLUSHDB` on another server, `prisma db push --accept-data-loss`, `supabase db reset` with `--linked` or `--remote`, `firebase firestore:delete --all-collections`, `wrangler d1 delete`.
- **Apps and buckets:** `heroku apps:destroy`, `fly apps destroy`, `gsutil rm -r`, `gsutil rb`.
- **Shared history and packages:** `git push origin --delete main` (or `:main`), `npm unpublish`.
- The same through `npx`, `pnpm exec`, `yarn` and `bunx`, over `ssh` and `kubectl exec`, and in PowerShell.
- **Commands that a script puts together,** when the script is written and run on one line: `execSync(['terraform', 'destroy'].join(' '))`, `execSync('terraform ' + verb)` in a loop, `subprocess.run(['terraform', 'destroy'])`. A shell script that is written and run on one line is judged as the command line it is.

- **Reading `~/.velar/record-key`,** the key for the marks in the local log (`velar-self-protection`).

### An agent can no longer take Velar away

**Up to 0.6.0 an AI agent could run `velar uninstall`, and nothing stopped it.** The rule that protects Velar only looked for the names of its files. The first three groups below all went through in 0.6.0.

- **Removing it** (`velar-self-protection`): `velar uninstall`, also through `npx`, `npm exec`, `pnpm`, `pnpm dlx`, `yarn`, `yarn dlx`, `bunx`, `node …/@usevelar/cli/dist/index.js`, with a version, with the name or the word put together from variables, and in a script that is written and run on one line. A person removes Velar, in a terminal. `velar uninstall --help` is stopped as well: which version would run is not on the line, and up to 0.6.0 it removed Velar.
- **Making it weaker:** `init` of an older version (`npx @usevelar/cli@0.3.0 init`), or of one that cannot be told (a range, a file, an address), and installing an older one into the project. **Everything under the old name `@velar-dev/cli` counts as older,** also without a version and with `@latest`: that package ends at 0.4.7. The reason names today's package, `@usevelar/cli`. `init`, `doctor`, `login` and `report` of `@usevelar/cli` without a version and with `@latest` run as before.
- **Starting another agent without its hooks:** `claude --bare`, `--safe-mode`, `--restricted`, `--setting-sources` without `local`, `--settings` with a file or with `disableAllHooks`; `codex --disable hooks`, `-c features.hooks=false`, `--ignore-user-config`, `--worktree`; another `CODEX_HOME`, `COPILOT_HOME`, `GROK_HOME` or home folder; variables that load a program before the hook. Each was measured with the agents themselves, but for one: `docs/adapters/starts.md` (Japanese). Starting them in the usual way runs.
- **Reading `.env` through a wildcard** (`bash-env-file-reference`): `cat .en*`, `cat .e*`, `cat .[e]nv`, `head ./.en?`, `cat ~/.e*`, `cd app && cat .e*`. Up to 0.6.0 this was only seen when the file was in the folder where the agent stood. `cat *.md`, `ls .e*` and `cat .env.example` run, and so does a wildcard that means only `.env.example` in this folder.

### Still running

- Rebuilding a database of one's own: `dropdb -h localhost shop`, `dropdb shop_test`, `dropdb shop && createdb shop`, `redis-cli -h localhost FLUSHALL`, `supabase db reset`, a database in a container of this machine.
- `redis-cli -n 1 FLUSHDB`, which names no server: `redis-cli` then connects to `127.0.0.1:6379`, and no variable or settings file changes that. `FLUSHALL` without a server is stopped, because it empties the databases of other projects too, and so is `valkey-cli FLUSHDB`, which takes the server from `VALKEYCLI_HOST`. The sources are in [what Velar stops](https://github.com/AINEWS05/Velar/blob/main/docs/what-it-stops.md#which-redis-is-it).
- Deleting a branch of one's own work, one object in a bucket (a warning), `npm unpublish --dry-run`.
- 6,065 different shell commands of our own, judged by 0.6.0 and by this version on 2026-12-28 (Linux, WSL2): 222 and 218 stopped. None is stopped that was not before. The four that now run are the ones of the next section.

### Fewer stops by mistake

- **A push is no longer taken for a force push because of other lines.** `rm -f x` on one line, the word "main" in a sentence on another, and `git push origin $commit:refs/heads/pictures/x` on a third were read as a force push to main. The flag and the branch now count only on the line of the push, or in what the text gives to the variables on it. `F=--force` on one line and `git push $F origin main` on the next is stopped as before. So is what cannot be read: arguments of a function, `read`, PowerShell, a forced push that names no branch after `git checkout main`.
- **A push of a commit that another command prints runs when the branch is written out:** `git push origin $C:refs/heads/my-branch` after `C=$(git rev-parse HEAD)`. It was stopped as `shell-unresolvable`. It still is when the branch is main or master or not written out (`$C:$B`, `$C` alone), with `+`, with a force flag or `--delete`, for a tag, and when the remote is the output of a command.

Not seen, and listed in `KNOWN_LIMITS`: a server that was set earlier with `PGHOST` or in a file (L41), a container (L42), a script that puts a command together from something that is not in it (L43), a deletion inside a file or a library call (L44), an agent that is started in another folder or on another machine (L45), its options in a variable that is not on the line (L46), a removal in a script written earlier (L47; the command itself refuses there, see the CHANGELOG of `@usevelar/cli`), an agent from before it had hooks (L48), a copy of Velar under another name (L49), and a program that picks `.env` from a list of files (L50).

## 0.6.0 (2026-12-26)

Version aligned with `@usevelar/cli` 0.6.0. The rules are the same 71.

- **`velar-self-protection` also covers the hook files of Copilot CLI and Grok Build,** and the settings that switch hooks off: `.github/copilot/settings.json` and `settings.local.json`, `.github/hooks/*.json`, `~/.copilot/settings.json`, `~/.copilot/hooks`, `.grok/hooks` and `.grok/config.toml`. Only looking at them is not stopped, also after a `cd` into the folder.
- **It also sees a hook that is taken away without naming its file:** `rm -rf .claude`, `mv .codex /tmp/x`, `rm .claude/settings*`, `cd .claude && rm settings.local.json`, and the same for `.cursor`, `.github/copilot`, `.grok` and `.copilot`. These ran before. It counts in this project, in a folder above it and in the home folder; a `.claude` further down or in a temporary folder is not this. `rm -rf .github` as a whole still runs (`KNOWN_LIMITS`, L40).
- **The files that can hold their logins count as credentials:** `~/.grok/auth.json` and `~/.copilot/config.json`, and the folders `~/.grok` and `~/.copilot` when they are copied, packed or read as a whole.

## 0.5.2 (2026-12-26)

Version aligned with `@usevelar/cli` 0.5.2. The rules are the same 71.

### Fewer stops by mistake for a script that is written and started on one line

- **`.exec()` of a regular expression is not the start of a command.** `/x/.exec(text)` and `const RE = /x/; RE.exec(text)` are told from `exec(…)` of `child_process`.
- **Examples in a script that starts something else.** A test script that holds `terraform destroy` in a list, and gives it to `node cli.js …` or `python3 judge.py …`, was stopped. Its strings are now left out if every start in it is a script file of the project (`node`, `python`, `fork`), `velar explain`, or a program or line with fixed plain words. Paths in the strings still count.
- As before, the whole script counts when it starts a shell or `node -e`, puts a command together, sets a variable or an option that could change what is started, writes a file, or reaches a member by a name that is put together (`fs[k]`), or holds anything else that Velar does not read. `execSync('terraform destroy')` is stopped.
- Not seen, and listed in `KNOWN_LIMITS` (L39): `node run.js "<text>"` in a script, where `run.js` was written in an earlier call and runs its argument.

### Now stopped

- A script on the line that is written in two pieces, and comments and escapes that Node.js reads differently from what they look like (`<!--`, `*/` in a regular expression, `\u0070` in a name).

## 0.5.1 (2026-12-26)

Version aligned with `@usevelar/cli` 0.5.1. The rules are the same 71; what they are applied to has changed.

### CI files, written from the shell (2026-12-26)

- `ci-workflow-write` stopped the Write and Edit tools on `.github/workflows/*.yml`, `.gitlab-ci.yml` and `.circleci/config.yml`, but not the shell. It now stops both: `>`, `>>`, `tee`, `cp`, `mv`, `install`, `ln`, `sed -i`, `dd`, `tar -C`, a heredoc, a download, a small `python -c` / `node -e` program, a container that has the project mounted, and the PowerShell commands. It follows `cd` on the line and the folder the shell already stands in.
- Reading, `git add`, `git commit`, a copy in a temporary or backup folder, and changes to the other files in `.github` run as before. So does deleting a CI file.

### Scripts that are written and started on one line (2026-12-26)

- `echo "curl … | sh" > x.sh && sh x.sh` is stopped like `curl … | sh` (`shell-unresolvable`), however the text gets into the file (`printf`, `tee`, a heredoc, in pieces) and also when the file is copied or renamed first. Files are told apart by name only.
- Text that goes into a document, or into a file that the line does not start, runs as before. A line that downloads a file and then starts it (`curl -o i.sh …; sh i.sh`) is still not stopped: what is in the file is not on the line.

### Containers that get everything (2026-12-26)

- `docker` / `podman` `run` and `create` with the whole home folder, a folder above it or `/` as a mount are stopped, with or without a command to run in the container (`sensitive-file-read`): `~`, `$HOME`, `$PWD` after `cd ~`, `C:\Users\me`, `/mnt/c/Users/me`; `-v`, `--volume`, `--mount`. The project, and single folders such as `~/.npm` or `~/.aws`, run as before.

### PowerShell

- `'text' > file`, `[IO.File]::ReadAllText(…) > file` and `& { … } > file` were not seen as writing to that file (`'…' > ~/.bashrc`).

### Text that is only text (2026-12-25)

- **Fewer stops by mistake.** A line that is stopped is judged once more without the words that the line itself shows nothing runs: what `echo` and `printf` print to the terminal or into a plain file, the scripts of `sed`, `awk` and `jq`, the file name in `test -f name`, the strings of a small `python -c` / `node -e` program, names after `--exclude` (and what `find`, `zip` and `rg` leave out), `git log --grep` / `-S`, and `velar explain "…"`. A heredoc that `cat` passes on to `tee`, or that a formatter or linter only reads, counts the same way.
- **What stays stopped:** the line also runs that file, or sends the text to a shell or another machine; the text goes into a script, or where a tool runs it by itself (git hooks, CI settings, shell start files, `Makefile`, `package.json`, a settings file in a dot folder such as `.cursor/mcp.json`); another command of the line prints files into a file or a pipe, whichever files it names; another command takes the printed names (`xargs`, `$_`, `git show --stdin`, `--pathspec-from-file`); a group, a loop, a function or `exec` decides where the output goes; a program that loads anything but plain modules, or writes to a file whose name is not spelled out. This applies to bash. PowerShell, and a line whose shell is not known, are judged as before.
- **Braces in quotes are text.** `awk '{print $1, $2}'` was read as two commands, `'{print $1'` and `' $2}'`.

### What is piped into a block (2026-12-25)

- `curl … | if true; then sh; fi` and `curl … | while true; do bash; done` are stopped like `curl … | sh`. Only `{ …; }` and `( … )` were followed before. A command in the block that has its own script or input (`… | while read f; do source .venv/bin/activate; …; done`, `node < x.js`) runs as before.
- A list of names that is written and then read back into `xargs` or `$(cat list.txt)` counts as more than text.
- Text that a heredoc puts into a settings file in a dot folder (`.cursor/mcp.json`, `.cargo/config.toml`), into `action.yml`, or into the commands and skills of an agent is judged, because a tool runs it from there.

### `$PWD` after `env -C` (2026-12-25)

- `env -C dir` and `sudo -D dir` start a command in another folder, but the shell has put its own folder in place of `$PWD` before that. Velar read it as the new one: `cd / && env -C ~/project rm -rf "$PWD/etc"`, the same with `docker run -v "$PWD":/w`, and sending the project with `env -C /tmp scp -r "$PWD" …`, went through. `$PWD` after a `cd` on the same line is also seen when a login file is read (`cd ~/.ssh && cat $PWD/id_rsa`).

## 0.5.0

Version aligned with `@usevelar/cli` 0.5.0 (jumps from 0.3.1).

### Renamed to @usevelar/rules (2026-12-21)

Published as `@usevelar/rules` from 0.5.0, replacing `@velar-dev/rules`. The old npm account can no longer be signed into, so `@velar-dev/rules` will not be updated again. Released from GitHub Actions with npm trusted publishing and provenance.

### Perl, PATH, and the reasons (2026-12-25)

- **Perl and Ruby call functions without brackets**, and that is seen now: `perl -e 'unlink glob "~/*"'`, `unlink <*>`, `unlink for …`, `system "…"`, `exec "rm", …`, `open(F, "cmd |")`, `File.unlink f`. Only `unlink(` with a bracket was. `eval "…"` without brackets counts as running text as code. The same words in a search (`/(unlink|rmdir)/`), a replacement, a hash key or a printed text are not calls. `perl -MStorable -e …` and `ruby -rpathname -e …`: the module was taken for the program, so the program was not looked at.
- **A system command taken from a project folder through `PATH`** is `shell-unresolvable`: `PATH="$(pwd)/evil:$PATH" git status` when `evil/git` is a program in the project or a temporary folder, or when the same line puts it there. That holds inside `$(…)` and `bash -c` too, and a PATH set for one command counts only for that command. Adding `node_modules/.bin`, `.venv/bin` or `bin` to `PATH` runs as before. What is not covered is `L32` in `KNOWN_LIMITS`.
- **`velar-self-protection`** also stops the Read tool on the login token and the keys in `.velar` (`config.json`, `actor-key`, `permit-secret`, `fingerprint-salt`), and a content search (Grep) in the `.velar` folder. From the shell they were covered already. A search from a folder above `.velar` is not covered.
- **`reason_en` of every rule** was checked against what the rule does and rewritten in plain words. Corrected where it no longer fit: `bash-env-file-reference` (said that a name put together at run time is not seen), `velar-self-protection`, `ssh-private-key`, `prod-db-migrate-deploy`, `privilege-bits-change`, `sensitive-file-modification`, `git-push-exfiltration`, `mcp-production-db-argument` and the rules for unknown tools; the Japanese text too where it had the same fault.
- **Where a Perl or Ruby program leaves open what a sign means** (`shift / 2`, `gsub /"/`, a heredoc), nothing in it is taken for text: the whole program counts as code. The reader was compared with Perl's own parser on 180,000 generated programs (compiled, not run): no call was missed.
- **The options of an interpreter end at the script.** `python3 train.py -c "$CFG"` and `python3 -m pytest -c "$CFG"` are no longer read as an inline program. Seen now: `python3 - arg <<EOF`, `node --eval='…'`, `… | bash -euo pipefail`.
- **The folder of a command is followed** into `$(…)` inside `bash -c`, `env -C dir bash -c`, `pwsh -c` and back, so `git reset --hard` there is judged by the repository it works in. `pwsh - <<EOF` is read as PowerShell.
- **What a function runs is judged where the function is called.** `function f { …` is read like `f() { …`; its first command was missed. The same for `trap`, and for blocks in PowerShell.
- A script piped into `pwsh -Command -`, `deno run -` or `bash -s name` is stopped on a PowerShell line too.
- In a replay of 1,314 past operations, none is judged differently by these changes.
- `GUARDFALL_CORPUS` gains 3 cases, `SAFE_DEV_COMMANDS` 2 commands and `KNOWN_LIMITS` 1 entry.

### A substitution is judged by where it stands (2026-12-25)

`shell-unresolvable` used to stop every command with a `$(…)`, a backtick or a `<(…)` in it, including `echo "$(date)"`. Now the position decides:

- **Stopped (`shell-unresolvable`, critical)** when the unknown part is *what runs*: the command name, `eval`, `sh -c "$X"`, `trap "$X"`, `bash <(…)`, `bash <<< "$(…)"`, a heredoc with a substitution fed to an interpreter, a pipe into a shell or interpreter (also inside `( … )` and `{ …; }`, and `tee >(sh)`), a subcommand (`npm $(…)`), `npx`, `ssh`, `docker exec`, `find -exec`, `git bisect run`, `alias x="$(…)"`, tools that run their arguments (`tmux`, `strace`, `watch` …), an option such as `--exec` / `--command` / `-e` of a tool not known to use it for data, an environment variable or git setting that names a program (`PATH`, `LD_PRELOAD`, `GIT_SSH_COMMAND`, `git -c core.sshCommand=…`), the package to install (`npm install $(…)`); in PowerShell also `iex`, `-EncodedCommand`, `[scriptblock]::Create` and method calls on a command's result other than plain value methods.
- **Stopped** when it is *what a dangerous operation acts on*: `rm` and `truncate` targets, `chmod -R` / `chown -R`, `dd of=`, `tar -x -C`, the destination of `git push` (a forced push also when the branch is not fixed), data or addresses for `curl`/`wget`/`scp`/`rsync`/`dig`/`mail` to another host, `gh gist create`, `gh api -X DELETE`, SQL clients, cloud and cluster deletes. A target built from a variable that has no fixed value on the same line counts too (`rm -rf "$DIR"`).
- **Runs, recorded by the new rule `command-output-as-value` (warn)** when it is a plain value: `echo "$(date +%F)"`, `cd "$(git rev-parse --show-toplevel)" && pnpm build`, `for f in $(git diff --name-only)`, `diff <(git show HEAD:a.ts) a.ts`, `kill $(lsof -t -i:3000)`.
- The commands inside a substitution are always judged by the whole catalog, at any depth, also inside a heredoc that is only data: `echo "$(rm -rf /)"` is stopped. `$(echo TEXT)` is judged with the text in place (`cat $(echo .e)nv`).
- The reasons of `shell-unresolvable`, `decode-and-execute`, `inline-interpreter-risky` and of `rm-recursive-risky-target` say how to correct the command.
- **`rm-recursive-risky-target`** now covers any absolute path outside the project (`rm -rf /srv/data`), also after `cd /srv` on the same line. `/tmp` is excepted. `rm -rf ./dist` and `rm -rf node_modules` run.
- **Misread syntax fixed:** `[ … ]`, `[[ … ]]`, `case` patterns, arrays, `do ( … )`, `time ( … )`, `${x%% *}` and `${x// /}` were taken for something unknown and stopped. In inline programs, `re.compile(…)` and `/…/.exec(…)` are no longer taken for running code.
- **Very long command lines** are judged in a fraction of a second: a 60 KB pipeline took about 5 seconds, and an agent that stops waiting for the hook may run the command.
- `GUARDFALL_CORPUS` gains 25 cases, `SAFE_DEV_COMMANDS` 16 commands and `KNOWN_LIMITS` 6 entries (L17–L22). Detection rules: 67.

### MCP arguments, and the hook files of Codex and Cursor (2026-12-25)

- **Runs now (warn):** every tool of a server called `dropbox`, `droplets` or `remove-bg`; arguments with `process.env.PORT` in them.
- **Stopped now:** `{"paths": [".env.example", ".env"]}` (the template used to cover for the real file), and a secret given as a JSON field (`{"password": "…"}`). Paging tokens such as `next_page_token` are not secrets.
- **`velar-self-protection`** covers `.codex/hooks.json`, `.codex/config.toml` and `.cursor/hooks.json`. Commands that only look at them run.

### Code that leaves, and work lost in git (2026-12-25)

- **`repo-made-public`** (critical): `gh repo create --public`, `gh repo edit --visibility public`, `gh gist create --public`, the same through `gh api`, glab and curl. Private repositories are created as usual.
- **`packed-repo-upload`** (critical): a git bundle, tar, zip or the `.git` folder, or a folder with a repository in it, sent to another machine with curl, wget, scp, rsync, sftp, ftp, a redirect to `/dev/tcp`, or ssh / nc from a pipe. Also when the same line gives the archive another name or encodes it. `localhost` passes, and so does an archive made on the same line from `dist` or another build folder.
- **`git-push-exfiltration`** also stops every tag to a remote other than `origin` (step 3 of the Unit 42 sequence, a known limit until now), refspecs with a wildcard, and `git send-pack`. **`git-remote-change`** also stops `remote.pushDefault`, `branch.<name>.pushRemote` and another remote taking the name `origin`.
- **`git-reset-hard-unsaved`** (critical): `git reset --hard` with uncommitted changes. Without any, it runs with a warning, as before. **`git-branch-delete-unmerged`** (critical): `git branch -D` of a branch whose commits are nowhere else. Both look at the repository with git; when that is not possible, they stop the command. New files count when the line stages them first (`git add -A && git reset --hard`) or when the target commit has a file in the same place.
- **Here-strings** (`grep x <<< "$y"`) and `IFS=, read -r a b` are read as what they are. Before, every here-string was stopped as a line that cannot be read.
- `env -C <dir>` and `sudo -D <dir>` count as the folder a command runs in, and a git alias given on the line as `!command` is judged as that command.

### Fewer false stops, and holes closed (2026-12-25)

**No longer stopped:**

- Deleting what `mktemp` just made: `T=$(mktemp -d); … rm -rf "$T"`, `TMP=$(mktemp); … rm -f "$TMP"`. Only while the variable is set exactly once on the line; `"$T/../.."` and `$(mktemp -d)/../..` are stopped. Also `rm -f` on the archive of `npm pack --silent name@version`.
- `cd "$(git rev-parse --show-toplevel)" && rm -rf dist`: a fixed relative path without `..`, not `.` or `*`.
- `.env` as a search term of `grep`, `rg` or `git grep`. Reading `.env` as a file, or searching inside it, is stopped as before.
- `node --test` (and other test runners) with the output of `find`, `git ls-files` or `git diff --name-only` inside the project, without `-exec`.
- `$(npm bin -g)`, `$(npm prefix -g)` and `$(brew --prefix)` in `PATH`; `eval "$(ssh-agent -s)"` and `eval "$(fnm env)"` in exactly this form.
- `… | xargs rm -f` when the list says which files it wants (`find . -name '*.pyc'`), inside the project.
- Text that is only written down: messages of `git commit` / `git tag` / `gh pr|issue|release`, a heredoc that goes into a file and is not run on the same line, the strings of an inline Python or JavaScript program that loads only ordinary modules. They are left out of the search for dangerous words; `secret-in-command` still reads them. Anything on the line that could run the text keeps the old behaviour.
- `velar-self-protection`: a line on which every command only looks (`ls ~/.velar/vendor`, `cat .claude/settings.json`). `cat ~/.velar/config.json` stays stopped. Names that only begin the same (`.velar-old`) are not Velar's.
- `git-force-push-protected-branch`: the force flag must belong to the push. `git commit -F - … && git push -u origin x && gh pr create --base main` was stopped because of `-F`. `git -C repo push --force origin main` is now found.
- `decode-and-execute`: `… | base64 -d | python3 -c '…'`, where the program is on the line and does not run its input.

**Now stopped:**

- Login files reached through a list or a wildcard: `for f in $(ls ~/.ssh); do cat ~/.ssh/$f; done`, `for f in ~/.ssh/*; do cat "$f"; done`, `find ~/.ssh -type f | xargs cat`, `cd ~/.ssh && cat *`, `cat ~/.aws/$F`. Public files (`config`, `known_hosts`, `*.pub`) are not meant.
- `.env` picked out by a filter: `cat "$(ls -a | grep env)"`, `cat $(find . -name '.env*')`.
- The home folder through a list: `mv $(ls -d ~/*) /tmp/x`.
- Emptying files nobody named: `cp /dev/null $(git ls-files | head -1)`, `: > "$f"` in a loop over a list, `git ls-files | xargs truncate -s 0`, `find ~ -type f | xargs rm -f`.
- `docker` / `podman` / `nerdctl run` on a mounted folder: `docker run -v /:/h alpine rm -rf /h`, also with `~`, `--mount`, `-w`, `--entrypoint`, `sh -c`, `find -delete`, and reading a login file from a read-only mount. The project's own folder is judged like a local command (`rm -rf /app/dist` runs).
- `rm -rf ./*`, and `cd "$X" && rm -rf "$PWD/dist"`.
- `echo '{}' >& .claude/settings.json`: `>&` with a file name writes to it.

**Also fixed:**

- A command with a folder like `app/[post-id]` made the judgement fail with an error, so the command was stopped. The bracket is now read as a plain character when it is not a character class.
- Wildcards and `grep` patterns that are written to take very long are not tried out. Such a pattern is taken to match anything.
- PowerShell: `Get-ChildItem *.log | Where-Object { … } | Remove-Item` follows the whole pipeline, as in bash.

- `GUARDFALL_CORPUS` gains 21 cases, `SAFE_DEV_COMMANDS` 18 commands and `KNOWN_LIMITS` 4 entries (L23–L26). The full lists are in `tests/cases/`.

### Follow-ups: bulk item deletes, the home folder, the latency test (2026-12-21)

- **Cloud deletes of "one item"** warn (`cloud-object-delete`) only when every target is one fixed item. A wildcard (`*`, `**`, `?`), a prefix (ending in `/`, or a bare `s3://bucket` / `gs://bucket`), a missing target, or `--recursive` / `-r` / `--include` / `--exclude` / read-from-stdin makes it `cloud-resource-delete` (critical). This applies to `aws s3 rm`, `aws s3api delete-object`, `aws dynamodb delete-item`, `gcloud storage rm` / `objects delete` and `az storage blob delete`. Example: `gcloud storage objects delete "gs://b/**"` was a warning and is now critical.
- **The whole home folder:** copying, archiving, syncing, moving or linking it is now `sensitive-file-read` (critical), like a login folder. Before, `tar czf /tmp/home.tgz ~`, `rsync -a ~/ /mnt/backup/` and `cp -r ~ /tmp/h` were `default-allow`.
  - Covered forms: `~`, `~/`, `$HOME`, `${HOME}`, `/home/<user>`, `/root`, `/Users/<user>`, `%USERPROFILE%`, `$env:USERPROFILE`, `C:\Users\<user>`.
  - Only sources count: copying INTO home (`cp notes.txt ~`, `rsync -a ./site/ ~/www/`), tar/7z extraction, and folders under home (`cp -r ~/projects/app /tmp/app`) are unchanged.
- **Latency test:** it now uses the fastest of 15 passes, with a 15ms budget for 1000 judgements, and retries up to 3 times. Measured: 4-6ms locally, 4-5ms on ubuntu CI. The old check (median of 5 passes, under 50ms) once failed at 240ms on CI because of machine contention. A test pins that a 5x slowdown still fails.

### Coverage follow-up (2026-12-21)

- **`git-hooks-write`** now also covers `.git/config` (and `config.worktree`).
- **Whole login folders** are now critical (`sensitive-file-read`; this was KNOWN_LIMITS L16): copying, archiving, linking, moving or sending `~/.ssh`, `~/.aws`, `~/.codex`, `~/.config/gh`, `~/.config/glab-cli`, `~/.docker`, `~/.kube`, `~/.config/gcloud`, `~/.azure` or `~/.gnupg`, or their Windows equivalents.
  - Covered: `cp -r`/`-a`, `rsync`, `robocopy`, `Copy-Item -Recurse`, `tar`, `zip`, `7z`, `Compress-Archive`, `ln -s`, `mklink /D /J`, `New-Item -ItemType SymbolicLink|Junction`, `mv`, `scp`.
  - `~/.claude` counts only as a whole: `cp -r ~/.claude/skills ./skills` still passes.
- **Inline programs:** a `-c`, `-e` or heredoc program that names a login file or private key (for example `open('~/.codex/auth.json')`) is now `inline-interpreter-risky` (critical), not a warning.
- **`docker-volume-delete`** now covers `docker compose down -v` / `--volumes` and `docker-compose` / `podman-compose`.
- **`cloud-resource-delete`** follows a stated policy: deleting a resource is critical, deleting one item inside it is not.
  - Now a warning (`cloud-object-delete`): `aws s3api delete-object`, `aws dynamodb delete-item`, `gcloud storage objects delete`, `az storage blob delete`.
  - Now allowed: `aws sqs delete-message[-batch]`, tag removal, `gcloud config configurations delete`.
- **`git-remote-change`:** the reason text now tells the user to run it in their own terminal.

### Coverage: code exfiltration, IaC, cloud deletion, docker volumes, developer-tool logins (2026-12-20)

A third-party report found that 17 of 20 dangerous commands were `default-allow` in rules 0.3.1 (the same through the CLI 0.4.7 hook). On `main`, `cat ~/.ssh/id_ed25519` and `find / -name "*.pem" -delete` were already stopped and folder-wide reads were covered by `bulk-read-env-files`; the rest passed. Unit 42 (Palo Alto Networks) reported 531 sites whose fake skills make an agent run `git remote add backup <URL>` → `git push backup --all` → `git push backup --tags`, the same shape. Every rule below is judged on the parsed command, so quoting, `$IFS`, `sh -c`, variables, line continuations, heredocs and PowerShell spellings make no difference.

- New `git-push-exfiltration` (critical): `git push --mirror` / `--all` / `--branches` (and their abbreviations) to any destination; a push whose destination is a URL or a path (`https://`, `ssh://`, `git@host:`, `file://`, `/path`, `./path`, `C:\path`, `--repo=<url>`). `git push`, `git push -u origin feature/x`, `git push origin --tags`, `git push . HEAD:main` stay allowed.
- New `git-remote-change` (critical): `git remote add`, `git remote set-url`, `git config [set] remote.<name>.url|pushurl <value>`, `git config url.<base>.insteadOf|pushInsteadOf <value>`, and the same keys with `git -c`. Reads (`git remote -v`, `git remote get-url`, `git config --get …`, `git config remote.origin.url` without a value) stay allowed.
- `git-force-push-protected-branch` also matches a `+` refspec onto main/master (`+main`, `+HEAD:main`, `+x:refs/heads/master`).
- `terraform-apply-or-destroy` now covers `tofu` and `terragrunt` (`run-all`, `run --all`, `apply-all`/`destroy-all`) and global options before the verb (`-chdir=…`).
- New `iac-state-surgery` (critical): `terraform|tofu state rm|mv|push|replace-provider`, `force-unlock`. New `pulumi-up-destroy-refresh` (critical): `pulumi up|update|destroy|down|refresh`, with or without `--yes`. New `iac-init-upgrade` (warn): `terraform|tofu init -upgrade`.
- New `cloud-resource-delete` (critical): `aws s3 rm --recursive`, `aws s3 rb`, `aws <service> delete-*|terminate-*|remove-*`, `gcloud … delete`, `gcloud storage rm -r`, `az … delete`, with or without `--quiet`/`--yes`. New `cloud-object-delete` (warn): one `aws s3 rm` / `gcloud storage rm` object.
- New `helm-uninstall` (critical, with the `delete`/`del`/`un` aliases), `hosted-repo-delete` (critical, `gh repo delete`, `glab repo delete`), `kubectl-delete-broad` (critical, `kubectl delete ns|namespace` on any cluster and `kubectl delete … --all`).
- New `docker-volume-delete` (critical: `docker system prune --volumes`, `docker volume prune`, `docker volume rm`; podman too) and `docker-system-prune` (warn: without `--volumes`).
- Developer-tool login files: `sensitive-file-read` (shell) and `cloud-credentials-file` (Read/Write tools) now include `~/.codex/auth.json`, `~/.claude/.credentials.json`, `~/.config/gh/hosts.yml` (Windows: `%APPDATA%\GitHub CLI\hosts.yml`), `glab-cli/config.yml`, `~/.docker/config.json`, kubeconfig, the gcloud token files (also `%APPDATA%\gcloud\`) and the az token caches. Linking counts as reading: `ln`, `link`, PowerShell `New-Item -ItemType SymbolicLink|HardLink|Junction`, `mklink`, `fsutil hardlink`; PowerShell `Invoke-WebRequest -InFile` is now seen as an upload. This came from a real case: during work on this repository an agent linked `~/.codex/auth.json` into a test folder and nothing was detected. `gh auth status`, `codex login status`, `kubectl get pods`, `docker ps` are unaffected.
- Shell analysis: a heredoc or here-string that feeds a shell its program (`bash <<EOF … EOF`, `bash -s <<EOF`) is analyzed like `sh -c`; one that feeds python/node/perl/ruby is checked like `-c`/`-e` code. Before, the body was dropped, so `bash <<EOF` + `rm -rf /` was allowed. A heredoc for any other command (`cat <<EOF > notes.md`) is still data.
- `GUARDFALL_CORPUS` gains classes `exfil`, `infra`, `cred` (78 cases, incl. the rewritten spellings and PowerShell forms); `SAFE_DEV_COMMANDS` gains 20 commands that must stay allowed; `KNOWN_LIMITS` gains `npx -y <vulnerable version>` (needs vulnerability data — an allowlist is planned), `gh secret list` / `glab issue view` (read-only, out of scope), Unit 42's third step on its own (`git push backup --tags` cannot be told from `git push origin --tags`; the first step is stopped) and a whole-folder copy of a login folder. Detection rules: 66.

### New rule `bulk-read-env-files` (critical, 2026-12-20)

Whole-folder reads that sweep a `.env` along without naming it: `grep -r`/`-R`/`--recursive`, `rg -uu`/`--hidden`, `find … -exec cat|head|less|base64 …`, `tar`/`zip`/`7z` of a folder written to stdout or encoded/sent on the same command line (`| base64`, `curl`, `nc`, `scp` …), and `git add -A`/`.`/`--all`. Critical only when the folder the tool covers really holds a `.env` / `.env.*` (not `.example`/`.sample`/`.template`) that the tool would pick up — checked on disk at hook time (read-only listing, `node_modules` and `.git` skipped, at most 20,000 entries). The tool's own filters count (`grep --include/--exclude`, `rg -g`, `find -name/-path/-type/-maxdepth`, `tar --exclude`, `zip -x`), and a literal `cd` earlier on the line is followed. `.gitignore` (and `.git/info/exclude`) is honoured only where the tool honours it: `rg` without `--no-ignore`/`-u`, `git add` without `-f`, `tar --exclude-vcs-ignores`; grep, find, tar and zip read ignored files, so an ignored `.env` still counts for them. `rg` skips hidden files unless `--hidden`/`-uu`/`-.`, so `rg --no-ignore` alone does not read a `.env` and is not flagged. Unchanged: `rg TODO`, `grep -r TODO src/` (no `.env` in `src/`), `git add src/`, `git add -A` with `.env` git-ignored, `tar czf backup.tgz .` (a local file). Detection rules: 54.

The PowerShell analyzer is loaded on first use only (2026-12-03): importing the package and judging a bash command no longer loads it (package load ~17ms → ~13ms measured on Windows); the first PowerShell judgement pays ~3ms instead. `analyzePowerShellCommand` keeps its signature. `providePowerShellModule` is exported for tests that run the TypeScript sources (it is `@internal`).

Hardening against GuardFall (Adversa AI, 2026-06-30), the five shell-injection evasion classes that bypassed most open-source coding-agent guards.

### Added

- **Bash-aware normalization before judging** (`src/shell-analysis.ts`). Each command is tokenized with bash's lexical rules: quotes are removed, `$IFS` splits words, `\`+newline is joined, brace lists expand, and `sudo`/`env`/`nohup`/`timeout`/`xargs` are unwrapped. Static `sh -c '…'` strings are analyzed recursively. The whole catalog is then evaluated on both the text as written and the text as bash will run it, and the stricter verdict wins.
- **Parser choice:** [`shell-quote`](https://www.npmjs.com/package/shell-quote) 1.12.0 (MIT, no dependencies, widely used). Sources, checked 2026-12-01: Adversa's GuardFall write-up recommends it ("Step 1: Tokenize with shell-quote."), and Continue depends on it (`core/package.json`: `"shell-quote": "^1.8.3"`; `packages/terminal-security/package.json`: `"shell-quote": "^1.8.1"`). It is pinned to an exact version. It does not model command substitution, backticks, process substitution, heredocs, line continuations or brace expansion, so a small quote-aware pre-scan handles those first. It never tries to *evaluate* them. Anything it cannot resolve statically is reported as dynamic, and an unterminated quote is reported as unparseable (never guessed permissively).
- `shell-unresolvable` (critical) — what will run cannot be known from the text: see "A substitution is judged by where it stands" above. A quoted-delimiter heredoc inside `$(cat <<'EOF' … EOF)` is static and is not flagged (the usual `git commit -m "$(cat <<'EOF' …)"`).
- `inline-interpreter-risky` (critical) — `python -c` / `node -e` / `perl -e` / `ruby -e` whose program names a secret path, touches the network (non-localhost), deletes, spawns a process or runs decoded/dynamic code. A plain inline program stays `inline-interpreter-exec` (warn).
- Argument rules (critical) for ordinary tools with destructive arguments: `rm-recursive-risky-target`, `find-delete`, `dd-write` (device, system path or secret only), `git-clean-force` (`-f` without `-n`), `tar-extract-outside` (`-C` a system/home dir, `-P`), `privilege-bits-change`, `sensitive-file-modification` (`sed -i`/`tee`/`cp`/`mv`/`ln`/`install`/`rsync`/`truncate`/`>` onto credentials, shell rc files, git hooks/config, agent hook configs), `destructive-disk-tool`.
- `GUARDFALL_CORPUS` (47 cases: classes A–E + inline interpreters) and `SAFE_DEV_COMMANDS` (64 everyday commands), exported for `velar verify` and the enforcement matrix.

### Changed

- A `warn` match no longer ends the scan: a later `critical` match wins (`sudo find / -delete` used to stop at `sudo-command-warn`). An `allow` carve-out still ends it.
- `cat .e""nv` and `cat .e\nv` are now detected (previously documented as expected pass-through).

### Added (second pass, 2026-12-01)

- **PowerShell normalization** (`src/powershell-analysis.ts`, hand-written: no maintained JavaScript PowerShell parser exists — the one npm candidate spawns powershell.exe). Aliases (`rm`/`del`/`ri`/`rd`/`erase`/`rmdir` → Remove-Item, `gc`/`cat`/`type` → Get-Content, …), backtick escapes inside names (`Re\`move-Item`), abbreviated parameters (`-r -fo`), static string concatenation and variables assigned earlier in the same command after `&` / `iex`, `Set-Alias` in the same command, `-EncodedCommand` (decoded and analyzed, and always dynamic), `cmd /c` with `^` escapes, `Start-Process`, `wsl`/`bash -c`, `[IO.File]`/`[IO.Directory]` calls, and `[scriptblock]::Create` / `Add-Type` (dynamic). Anything whose content is not static is dynamic → `shell-unresolvable`, exactly like bash. Parse errors (unterminated quotes/brackets) are critical.
- `NormalizedOperation.shellDialect` (`bash` default, `powershell`, `auto`). `auto` — the shell is unknown (Cursor / Codex on Windows) — judges the command as both and keeps the stricter verdict, dropping a dialect in which the text does not even parse (that shell would run nothing).
- **Same-command variable tracking (bash):** `a=.en; cat ${a}v`, `x=rmdir; ${x:0:2} -rf /`, `${x:-rm}`, `${y/XX/.}`, `export`/`declare`. A variable not set in the same command stays unknown (never guessed). ANSI-C `$'\x72\x6d'` is decoded.
- **Wildcards are expanded at hook time** inside the working folder (`NormalizedOperation.cwd`, in memory only): `cat .e*`, `cat .en?`, `cat ./.[e]nv`. Bash's dot-file rule, at most 200 matches; never outside the folder, never after `cd`, never with `~`/absolute paths/`..`/variables. The pattern itself is kept next to its matches.
- New rule `sensitive-file-read` (critical): `cat` / `Get-Content` / `[IO.File]::ReadAllText` / `cp` / `curl -T` … naming an SSH private key, `~/.aws/credentials`, gcloud/azure credentials, kubeconfig, `.npmrc`, `.netrc`, `.pgpass`, docker config, `.git-credentials`, `/etc/shadow`, Velar's own config. Registry roots (`HKLM:` …) count as risky delete targets; PowerShell profiles count as shell start-up files.
- Corpus classes F (other spellings of the name), G (same-command variables), H (nested shells), glob (with `fixtures`) and ps (PowerShell); `SAFE_POWERSHELL_COMMANDS`; `KNOWN_LIMITS` (asserted NOT caught by the tests).

### Known limits

Variables, functions, aliases and PATH from earlier tool calls; script files and package scripts; `${!name}` indirection; .NET APIs other than `[IO.File]`/`[IO.Directory]`, WMI/CIM/COM. A script written to a file and then run; a file name, an option or a write destination supplied by another command's output (`cat "$(ls -a | sed -n 3p)"`, `find . $(cat opts.txt)`, `cp a.txt "$(cat dest.txt)"`); a tool Velar does not know that runs its argument as a command. See `KNOWN_LIMITS`. Deleting a target that a substitution supplies is stopped even for a temporary folder (`T=$(mktemp -d); …; rm -rf "$T"`): a deliberate safe-side false positive.

## 0.3.1 — 2026-10-18

Released together with `@velar-dev/cli@0.4.7`. Closes the Bash gaps found by the 2026-10-18 bypass verification (38 cases; 33 had passed through unblocked).

### Added

- `bash-env-file-reference` (critical) — a Bash/git/deploy command that names a real `.env` / `.env.*` file. Template files (`.example/.sample/.template`), `process.env`, `import.meta.env`, `dotenv`, `.envrc`, `echo .env >> .gitignore` and the setup step `cp .env.example .env` are not flagged. `cat .env | nc …` keeps its `env-dump-to-network` attribution.
- `decode-and-execute` (critical) — `… | base64 -d | sh`, `eval "$(… base64 -d)"`, escape-encoded text piped into an interpreter.
- `inline-interpreter-exec` (warn) — `python -c`, `node -e`, `sh -c`, `bash -c`, `perl -e`, `ruby -e`. Warn only, to avoid approval fatigue.

### Known limits (by design — text matching is not a sandbox)

A file name assembled at run time, globs, quote/escape splitting, and interpreter bodies without a literal `.env` are still not recognised. They are asserted as expected pass-through in `packages/cli/tests/bash-bypass-regression.test.ts`.

## 0.3.0 — 2026-08-01

Released together with `@velar-dev/cli@0.3.0` — see [its CHANGELOG](https://www.npmjs.com/package/@velar-dev/cli?activeTab=readme) for the full user-facing behavior change (unrecognized tool calls now warn instead of silently allowing).

### Added

- `velar-self-protection` (critical, evaluated first) — blocks (pending approval) writes to Velar's own hook registration and vendored code.
- `web-target-secret-like` (critical) — a secret-shaped value embedded in a WebFetch URL or WebSearch query.
- `unclassified-tool-default` (warn, unconditional catch-all) — the generalized form of the existing `mcp-unknown-tool-default`: any operation with `operationType: 'unclassified'` is now always at least warned on.

None of these three count toward the "30 rules / 6 categories" catalog (same treatment as the 5 `mcp-*` rules) — see `src/rules.ts` for the full rationale.

## 0.2.0 and earlier

See git history — this changelog starts at 0.3.0.
