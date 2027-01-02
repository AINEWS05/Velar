# Changelog

All notable changes to `@usevelar/cli` (published as `@velar-dev/cli` up to 0.4.7 / 0.3.1) are documented here. Format loosely follows [Keep a Changelog](https://keepachangelog.com/).

## 0.8.1 (2027-01-02)

**Up to 0.8.0, `velar doctor` and some other commands could start a program that a project brings along.** Please update before you use Velar in a project that somebody else made:

```bash
npm install -g @usevelar/cli@latest   # then: velar doctor, velar init
```

**In a project that somebody else made, do not use `npx`, neither for Velar nor for anything else.** When the project holds a program named `node` in `node_modules/.bin`, `npx` starts every package with that one (seen with npm 11.21.3, 2027-01-01). That happens before a line of Velar runs, so no version of Velar can change it. In your own projects `npx` is as good as before.

The fix is in the command that you type, and the hooks in your projects need no new `init` for it, with one exception: where you start the agent itself with `npx` or from a script of `package.json` ([why](#fixed-programs-of-the-project-with-the-names-of-others)). `velar doctor` goes on naming the update in a project until you run `init` there again.

### Fixed: programs of the project with the names of others

- **What went wrong.** `npx` puts `node_modules/.bin` of the working folder, and of every folder above it, at the front of `PATH`. Velar asks the agents for their version, and git about the folder, by name. So a program named `claude`, `codex`, `copilot`, `grok` or `git` in there was started by `npx @usevelar/cli doctor`; `init` started those named `claude`, `codex` and `git`. That is 0.8.0. 0.7.0 to 0.7.2 did the same without `git`, and 0.5.0 to 0.6.0 with `claude` only (all measured on Linux, 2027-01-01). We know of nobody who used it.
- **Now Velar looks for programs outside the project only.** It leaves out `node_modules/.bin` of the working folder and of the folders above it, every folder of `PATH` that lies in the project, and entries of `PATH` that are not whole paths. What it finds elsewhere is not started when it is a link into the project. This holds for every program that Velar starts by name: the agents, `git`, `cursor-agent`, and what opens the browser; on Windows also for Git Bash.
- **The git that judges, too.** To see whether `git reset --hard` or `git branch -D` loses work, Velar asks git, and took any that was not in the folder of the operation. `velar verify` judges in a temporary folder, `replay` and `coverage` in the folders of your logs: there the `git` of the project you stood in was started. `explain`, and the hook of an agent that was itself started with `npx`, took one from a folder above the repository. Seen with 0.8.0 (Linux, 2027-01-01). Now Velar and the hooks it tries out get a `PATH` without the project, and a hook leaves out every `node_modules/.bin`.
- **These programs get the same `PATH`,** because `codex` and `copilot` look for `node` in it again. `velar run claude` is the exception: you go on working in there, so it gets `PATH` as you have it.
- **An agent that is installed only in the project** (as a dependency of it) is not found any more, and `velar doctor` and `velar init` say so. `velar init --target codex` and the like still set it up.

### Fixed: a repository could make `velar doctor` start a program of its own

- **What went wrong.** `velar init` writes down what it installed, in `.velar/install-receipt.json` in the project. `velar doctor` and `velar test` read from there which program to start to try the hook out, and compared the program with a fingerprint from the same file. A repository could bring such a file along, with a program and settings that fitted it. Then `velar doctor` started that program once and `velar test` seven times, with your rights. `velar verify`, and `velar test` for Codex, Copilot CLI and Grok Build, did the same with their own receipts; for Cursor `velar verify` gave a line of the repository to a shell.
- **Which versions.** Seen with every published version of `@usevelar/cli`, 0.5.0 to 0.8.0 (Linux, 2026-12-31). We know of nobody who used it. The hook itself never read this file.
- **Now Velar starts only what it installed on this computer.** The program is node with a copy of Velar in `~/.velar/vendor`, compared by its real path, whatever folder the receipt names. The receipt is signed with a key that stays in your home folder. The arguments, and the line for the shell, are made by Velar and not read from the file. When any of this does not fit, nothing is started, and the answer says that the hook was not installed on this computer and to run `velar init`.
- **Your projects go on working.** A receipt of 0.5.0 to 0.8.0 gets its signature the first time one of these commands reads it, when it points to an unchanged copy in `~/.velar/vendor`, names the node that is running, and holds a line that Velar wrote. Otherwise you are asked to run `velar init` once: for example when your node is another one than at `velar init`, or when the project folder came from another computer.
- **`velar uninstall` for Cursor** wrote back, and then removed, whatever file the receipt called the copy of your `hooks.json`, also one outside the project when it held the same. Now it takes only a copy that lies next to `hooks.json` and has the name that Velar gives.

### Fixed: Windows

- **`docker run -v /a:/b alpine` was stopped as if it gave a whole drive away,** also on a computer without a drive A. Now a folder with one letter counts as a drive when the computer has it: `/c` stays stopped, and so do home folders.
- **`velar verify --target cursor` could fail on a slow start of PowerShell.** The first start on a computer took more than 15 seconds once in our tests, and the report said that the hook had not answered. Now verify starts the shell once before it tries the hook, and says how long that took.

## 0.8.0 (2026-12-30)

**More is stopped, less is stopped by mistake, and much still goes through.** On 200 commands that it had never seen, this version stopped 45 of 100 dangerous ones, and 6 of 100 ordinary ones by mistake. 0.7.2 on the same commands: 19 and 7. Our goal was at least 80 and at most 3, and it was not reached. (Measured before the release, 2026-12-30, Linux. ChatGPT wrote the commands without seeing the code of Velar or its verdicts, and the version was fixed before the commands were read.) [What it does not stop](#what-080-does-not-stop) is below.

Run `init` again in each project to get it. Codex: start `codex` in the project afterwards and trust the new hook in `/hooks`. Until then operations are checked as before, and only the lines at the end are missing.

- **At the end of a reply, Velar says what it did, in one to three lines:** how many operations it saw and stopped, the reasons in a few words, and how many keys and passwords it hid. Only when something was stopped or hidden, and nothing is counted twice. The lines come from Velar's record on your machine, not from the AI, and hold no command and no value. They do not go to the AI. Measured on Linux (WSL2), 2026-12-29, on the usual screen of Claude Code 2.1.358, Codex 0.180.0, Copilot CLI 1.0.129 and Grok Build 1.0.116. Without a screen (`claude -p`, `codex exec`, `grok -p`) these agents do not show them; Copilot CLI does with `-p`, and not with `-p -s`.
- **What was stopped because the check took too long has a line of its own,** and is not in the number of what a rule stopped: "Stopped because the check took too long: 2. You can try again". Not counted: a hook whose time was up before it had read what the agent sent.
- **The hook for this can neither stop nor prolong a reply.** It always ends with 0, writes nothing when anything goes wrong, gives up after 3 seconds, uses no network and starts no other program. When Velar's file is gone, the page of errors that Node writes about it does not appear either. The AI waits for it once per reply.
- **A hook that takes more than 8 seconds only to start still answers.** Up to 0.7.1 it blocked the operation then, without having looked at what the agent had sent. Now it reads that first, for up to 0.2 seconds. After 10 seconds it is ended and the operation is blocked, as before.
- **`velar init --summary off`** takes the hook out of this project again, for all agents, and `--summary on` brings it back. `velar doctor` says which it is; `velar uninstall` removes the hook and the setting. An AI agent cannot switch it off.
- **The reason for a stop ends with two more sentences to the agent:** not to try the same operation in another way of writing, and to say in one line at the end what it did instead. The first is left out for the four rules whose reason asks to write the command out and run it again.
- **`velar init` and `velar login` say what a connection means,** in four lines, in Japanese or English: what is sent, what never is, where to, and how to disconnect.
- **`velar doctor` says what is new in a newer version,** in up to three lines. They come with the answer of npm that `doctor` asked for before; no other request is made, and no hook makes one. What arrives is not trusted: control characters are taken out and each line is cut at 120 characters. The security notice is treated the same way.
- **`velar doctor` really stops waiting for npm after 3 seconds.** The limit was there and had no effect: an answer that began and did not end kept `doctor` waiting.
- **Velar's record of its verdicts has two things more:** the name of the rule when something was stopped, and the number of values hidden. Copilot CLI and Grok Build are noted there too. As before it stays on your machine, holds no command, and is deleted after 30 days.

### What 0.8.0 does not stop

Listed as L71 to L77 of `KNOWN_LIMITS`; most of it is known from the test with commands it had never seen:

- **Settings and permissions of a production database:** `redis-cli -h cache.prod.example.com SHUTDOWN`, `ALTER ROLE … NOLOGIN`, `RENAME TABLE`. Velar makes a note and lets them run.
- **Stopping a production service:** `ssh web.prod.example.com 'systemctl stop nginx'`, `kubectl -n production rollout pause deployment/api`.
- **Stopping or switching an app in a cloud:** `heroku maintenance:on`, `heroku ps:scale web=0`, `az webapp stop`, `gcloud run services update-traffic`.
- **Tools and operations that are not in the table:** `cf delete`, `openstack server delete`, `nomad job scale`, `gcloud kms keys versions destroy`, `mix hex.publish`.
- **The folder of git:** `rm -rf .git` when everything was pushed, and `cmake -E rm -rf .git` always.
- **What an MCP tool is given:** every call is recorded, but a command in the arguments, `DELETE` without `WHERE`, and the file that is written are not judged yet.
- **And it still stops harmless things:** small programs in Ruby, Perl or Python, and `shfmt`, that only get a dangerous command as text.

### Rules: more is stopped, and fewer things by mistake

The 71 rules are the same, and most of the work of this version is in them: publishing and deploying with many more tools, databases, deletions that lose work, secrets printed out of a store, and the same command in another spelling or inside another one. What changed for each is in the [changelog of the rules](../rules/CHANGELOG.md).

### Fixed: what the file tools could read and write

**Up to 0.7.2, some files were stopped only when a command named them.** `cat ~/.netrc` was stopped, and the Read tool of the agent on the same file went through. The same for writing: `cp x ~/.bashrc` was stopped, and the Write and Edit tools were not. This was a hole, not a decision.

- **Reading,** now stopped: `.npmrc` in the home folder, `.netrc`, `.pgpass`, `.git-credentials`, `~/.ssh/id_dsa`, `/etc/shadow`. Up to 0.7.2 an agent could read the logins in them with its file tool. `.env` files, SSH keys, and the logins of clouds and developer tools were stopped before.
- **Writing,** now stopped: everything in `~/.ssh` (`authorized_keys` lets someone log in), the start-up files of the shell (`.bashrc`, `.zshrc`, `.profile` and the like), `.pgpass`, `.git-credentials`, `/etc/hosts`, `/etc/passwd`, `/etc/sudoers`, `/etc/crontab`.
- **The `.npmrc` of a project can still be read with the file tool.** Only the one that lies directly in the home folder is stopped.
- **Also stopped now:** a `.bashrc` or `.netrc` that lies in a project, for example in a repository of your own settings, as commands on it were before.
- Both use the same two lists now, and a test goes through them. The verdicts on commands are the same as before this change. In our own logs, none of 2,298 different reads and writes of files is newly stopped (Linux, 2026-12-30).

### Fixed: git took Velar's files along

**`git add .` took the files that `velar init` writes, and `git stash -u` took Velar out of the project.** They hold paths of your computer. A teammate who pulled them had an agent whose hook could not start, and every operation was blocked there. After `git stash -u` nothing was checked any more, and nothing said so.

- **`velar init` now writes them into `.git/info/exclude`:** `.velar/`, and for each agent that is set up its settings file of this computer and the copies Velar makes of it (`.claude/settings.local.json`, `.codex/hooks.json`, `.github/copilot/settings.local.json`, `.grok/hooks/velar.json`, `.cursor/hooks.json`). This file belongs to your copy of the repository. `.gitignore` is not changed. Outside a git repository nothing happens.
- **Run `init` again in projects that have Velar already.** The lines are not there before that.
- **`velar doctor` says when git has one of these files already.** Velar takes nothing out of git by itself; `doctor` shows the command.
- **`velar uninstall` takes the lines out again.** While another worktree of the repository has Velar, they stay: git keeps one such file for all worktrees.
- `git stash -a` and `git clean -fdx` also take what git ignores, so they still take Velar out.

### Fixed: records that did not reach the dashboard

**Up to 0.7.2, records could fail to reach the dashboard when an answer was slow, for as long as the network stayed that way.** On one of our own computers (WSL) none of them arrived: 1000 were waiting, which is as many as the queue holds, and for each new one the oldest was discarded there. `velar doctor` showed "1000 waiting" with a check mark. Stopping dangerous operations was not affected, and the local log (`.velar/events.jsonl`) has every record.

- **What went wrong.** The program that sends the records gave each answer 1.5 seconds, a limit from the time when the hook sent them itself. The first record that took longer ended it, and the next one began again with the same record. Our server needed about 0.3 seconds; the network of that computer took several, or gave no answer at all.
- **Now each record has 10 seconds,** and one without an answer does not hold up the others: up to eight are on their way at once, and that one is tried again on a new connection. After three tries in a row without any success the program ends, and the next one starts after 30 seconds at the earliest. It sends at most 300 records a minute, ends itself after 2 minutes, and starts the next one if there is more to send. The hook still uses no network and waits for nothing.
- **A long queue gets shorter while you work.** In our tests, with a clock that the test moves, 1000 waiting records had arrived after 4 minutes when only the first answer was slow (4.5 seconds), after 7 minutes when every answer took 3 seconds, and after 12 when one of three got no answer. With 0.7.2 the queue stayed full in all three.
- **No record is counted twice:** the server knows each one by its id. One whose answer got lost is sent again, and the server says that it has it.
- **`velar doctor` warns when the oldest record has been waiting for more than an hour:** how many wait, what came of the last try, and what to do. It keeps apart that nothing reaches the server (the network is unstable) and that the key is not valid (run `velar login` again). For this Velar notes the time of the last try and one word or number: arrived, no answer in time, no connection, or the HTTP number. Nothing of the login or of the record.
- **`velar doctor` also counts what was discarded** because more than 1000 records were waiting. It counts from this version on. The dashboard will not show those; the local log still has them.
- **To get it, run `npx @usevelar/cli@latest init` again in each project.** The records that wait are sent then.

### Faster: Node.js keeps the compiled hook

**An everyday check takes about as long as in 0.7.2, although the rules look at more.** Every hook is a new process, and Node.js compiled the same files each time. Now it keeps the result in `~/.velar/compile-cache/`, one folder for each version of Velar.

- **Only you can read or write it,** and `velar-self-protection` keeps agents out, as out of the rest of `~/.velar/`. A folder that others may open, or that is a link, is not used.
- **When it is missing, broken or cannot be written,** the hook compiles as before and decides the same.
- **It needs Node.js 22.1 or later.** With an older one nothing changes.
- **The first check of a new version** takes longer, once. `velar init` for Claude Code already does it when it tests the hook. The folder holds nothing of your work, and you can delete it at any time.

Next to 0.7.2, in turns (Linux, WSL2, Node.js 24.24.0, 2026-12-30, median of 40, on a computer that was also doing other work): `git status` 114.4 and 115.5 ms, a commit with a message of 3 KB 121.9 and 115.5 ms, four commands and a pipe 123.2 and 126.2 ms.

**A command with a program in it takes longer:** 127.3 and 146.5 ms with a Python program of 7.5 KB, and 7 to 10 ms more than 0.7.2 with one of 1.5 KB (five runs on the same day, 25 rounds each). Velar follows what the texts in the program can become.

### Added: `velar version`

`velar version`, `velar --version` and `velar -v` show the version and nothing else. Up to 0.7.2 they showed the whole help and ended with 1.

### Added: `velar.yaml`, rules and exceptions of a project

- **Rules of your own,** to stop an operation or only to note it, by a part of the command, a file, or an MCP tool. They hold at once.
- **Exceptions with an end date:** the rule, what it is for, the reason, and the last day, at most 90 days ahead. Then the rule holds again by itself. Six rules have no exceptions.
- **`velar policy trust`:** what makes the rules weaker has no effect until a person has run this in a terminal, once for each change of the file. An agent cannot: it is stopped, and the command says no. An exception that an agent wrote, or that came with a repository you cloned, does nothing.
- **An exception that you took out does not come back with the file.** When an agent's git command, a revert or an older branch puts the confirmed `velar.yaml` back, its exceptions stay off until the next `velar policy trust`. Going to another branch and back needs no new confirmation. Two cases are left, and `velar policy check` and `velar doctor` say so when they are possible (see the README); to end an exception for good, run `velar policy trust` once more after taking it out.
- **`velar policy check`** lists mistakes, exceptions that have ended, and lines without effect, with the number of the line.
- **`velar explain`, `velar doctor` and `velar report`** show the exceptions in effect, or that there are none.
- A file that cannot be read is not used; Velar's own rules go on, and Velar says so.
- It works without an account. The confirmations stay on your computer (when, why, what, the hash of the file; not who). To the dashboard goes `user-rule` for a rule of your own, not its name.
- **New for everybody:** `velar-self-protection` stops an agent that writes, moves or deletes a file named `velar.yaml`, or has git throw away a change of it that is not committed (`git checkout -- .`, `git restore`, `git stash`, `git reset --hard`). With no such change these commands run as before. It also stops `velar uninstall` and `velar policy trust` when they are typed into another terminal (`screen -X stuff`, `tmux send-keys`, `expect`) or left for later (`at`, `batch`, `crontab`).

Without a `velar.yaml` the hook takes 2 to 3 milliseconds longer than in 0.7.1 (85.9 and 82.7 ms); with one about 10 more (95.4 ms), and another 10 for git commands that can put files back (105.6 ms). Medians of 60, Linux (WSL2), Node.js 24.24.0, 2026-12-29, before Node.js kept the compiled hook (above).

## 0.7.2 (2026-12-29)

**Run `npx @usevelar/cli@latest init` again in each project to get it.** The hook of a project runs its own copy of Velar, so an update of the package alone changes nothing there. Codex: start `codex` in the project afterwards and trust the hooks again.

### Fixed: dangerous commands went through when the line began with git

**`git pull && psql -h prod.example.com -d shop_prod -c "DROP TABLE users"` ran, although the same `psql` command alone was stopped.** So did a commit with a key in its message.

- **What went wrong.** A hook sorts a command line first: one that begins with `git` is a git operation, one with `npm publish`, `vercel deploy`, `netlify deploy` or `docker push` anywhere in it is a deployment. Ten of the 71 rules looked only at lines that were neither. For the others they were never asked, and the local log and `velar explain` said `allowed` too.
- **What went through on a line that begins with git:** deleting or emptying a database (`DROP TABLE`, `TRUNCATE TABLE`, `dropdb`, `redis-cli FLUSHALL`), `prisma migrate deploy`, `prisma migrate reset`, `prisma db push --accept-data-loss`, `supabase db reset --linked`, seeding or resetting a production database, `format c:`, keys and passwords written into the command, and `rm -rf` inside a text that something else runs (`echo "rm -rf ~" > a.txt; bash a*`). `rm -rf ~` itself was still stopped, by another rule.
- **What went through on a line with a deployment:** the same, and also `git push --force origin main` and `git push origin --delete main`, for example after `vercel deploy &&`. A line that really publishes (`npm publish`, `docker push`) was stopped for that already; one with `npm publish --dry-run` was not.
- **Two rules that only make a note** (`sudo`, connecting to a production database) made none.
- **Which versions.** Measured in the hooks of 0.6.0 and 0.7.1, for Claude Code, Codex, Copilot CLI and Grok Build. The rules have been written this way since July 2026, so expect it of every earlier version; the others were not measured.
- **Did it happen to you?** `npx @usevelar/cli@latest replay` judges the last 30 days of Claude Code and Codex on your machine with the rules of today. What it calls stopped and you do not remember being stopped is worth a look.
- **Why no test saw it.** Our tests handed every command to the rules as an ordinary shell command, not sorted the way a hook does it. Now all 2,329 commands of the public list go in as the input of each of the four agents, once as they are, once behind `git status; ` and once behind a line that counts as a deployment. With 0.7.1, 63 of them went through behind `git status; `, and 89 behind the deployment. With 0.7.2, none.
- **It does not stop more ordinary work, as far as we could measure:** the 973 ordinary commands of the public list are judged as before, and of the 6,970 different shell commands in our own logs none is stopped that was not before (2026-12-29).

## 0.7.1 (2026-12-29)

**Run `npx @usevelar/cli@latest init` again in each project to get it.** The hook of a project runs its own copy of Velar, so an update of the package alone changes nothing there. Codex: start `codex` in the project afterwards and trust the hooks again.

### Fixed: operations were blocked although Velar had allowed them

**In 0.7.0, with an account connected (`velar login`), every operation was blocked while the dashboard could not be reached and the network gave no answer.** Without an account it did not happen: then nothing is sent.

- **What went wrong.** After its decision the hook sent the record to the dashboard before it ended, and gave up after 1.5 seconds. Giving up does not end a question to a name server: the process stayed for about 10 seconds. The time limit that was new in 0.7.0 ended it then, and a hook that is ended blocks. So an ordinary `npm test` was blocked after 10 seconds, while the local log said `allowed`. The message told you to run `velar init` again, which did not help. With 0.6.0 the same operation waited for about 10 seconds and then ran.
- **Now the hook uses no network.** It writes the record into a queue on your computer and starts another program that sends it. The hook does not wait for that program, and if it cannot be started, the answer stays the same and the record waits. There is one such program for each project at a time, it ends itself after 20 seconds, and after a failure the next one starts 30 seconds later at the earliest. This holds for the hooks of all agents, before and after an operation.
- **Measured** on 2026-12-29, Linux (WSL2), Node.js 24.24.0, with a name server that does not answer, a server that cannot be reached, and a server that takes the connection and says nothing. 0.7.0: `npm test` blocked after 10.1 seconds in all three. 0.7.1: it goes through after 0.2 to 0.3 seconds. `rm -rf ~`, which is only judged here and never run, is stopped by both.
- What has not changed: when Velar has not decided in time, the operation is blocked.

### Fixed: Codex on Windows

**The hook that Velar wrote for Codex on Windows never started.** Codex gives the line to PowerShell, and Velar had written it in a form that PowerShell takes for a text and not for a program. We had not measured Windows, and `velar init` reported success. What followed depended on the version of Codex:

- **Codex 0.173.0 or later: every operation was blocked,** ordinary ones too, with "PreToolUse hook failed". Measured with Codex 0.180.0 and Velar 0.6.0 and 0.7.0.
- **Older Codex, or when `init` could not read its version: nothing was checked, and dangerous operations ran.** Measured with Codex 0.144.6 and Velar 0.6.0 and 0.7.0: a command that prints a made-up `.env` ran, and nothing was written to the log. Versions 0.5.0 to 0.5.2 wrote the same line; they were not measured.

Now the line starts the hook, and if the hook cannot start or ends with an error, the operation is blocked with a reason. Measured on 2026-12-29 on Windows 11, Node.js 24.14.0, with Codex 0.180.0, 0.173.0 and 0.144.6 (`codex exec`, a stand-in for the model): ordinary commands ran, and the one that reads a made-up `.env` did not. File changes, MCP calls and the usual screen were not measured on Windows. `velar doctor` on Windows says when the old line is still there.

### Changed

- **A check that took too long now says so:** "Not because it is dangerous: the check did not finish in time. Try the same operation again." The advice to run `velar init` again stays for a hook that cannot start. Windows cannot always tell the two apart, so there the message names both.
- Records that wait for the dashboard could be lost when several hooks wrote at the same moment. The queue is now locked while it is rewritten.

## 0.7.0 (2026-12-28)

Run `npx @usevelar/cli@latest init` again in each project to get it. It now does this for all your agents at once. Codex: start `codex` in the project afterwards and trust the hooks again.

- **Codex CLI, GitHub Copilot CLI and Grok Build in the terminal are supported, no longer in preview.** Measured on Linux (WSL2), 2026-12-27, with Codex 0.180.0, Copilot CLI 1.0.129, Grok Build 2.0.25 and 1.0.116, on the usual screen and without a person: of the dangerous calls none ran, and all ordinary ones did, five times each. The real agents, with a stand-in for the model. Other versions, Windows and macOS are not measured for these three.
- **`velar init` sets up every agent it finds on your computer,** with one line for each and no question: Claude Code, Codex, Copilot CLI, Grok Build. No operation is checked twice, and hooks of others stay. If the file of one agent cannot be read, the others are still set up. If none is found, Claude Code is set up as before. `codex-init` and `init --target …` still do one alone.
- **`velar doctor` has a line for each of the four:** installed or not, in effect or not, its version, and when the hook last ran. Codex, Copilot CLI and Grok Build run no hook in a folder that you have not trusted, and hardly say so. Until the hook has run in this project, `doctor` says "NOT in effect yet" and what to do.
- **`init` and `codex-init` end with the one thing that is left to do for Codex:** start it and choose "Trust and continue", then "Trust all and continue".
- **A check that takes too long blocks.** Copilot CLI runs an operation when a hook has not answered in time, and no setting changes that. Velar now answers no by itself after 8 seconds, and when the judging hangs, it is ended after 10, which blocks too. This holds for all agents but the Agents Window (`failClosed` there). What is left with Copilot CLI: a computer so busy or asleep that Velar cannot start within 30 seconds.
- **An AI agent can no longer remove Velar. Up to 0.6.0 it could:** `velar uninstall` went through when the agent ran it, and so did `init` of an older version, or under the old name `@velar-dev/cli`, and another agent started with its hooks switched off. The rules stop these now (see the CHANGELOG of `@usevelar/rules`). For what a line does not show, such as a script written earlier, `velar uninstall` itself changes nothing when it was started from inside an agent, and says "Removing Velar is done by a person, in a terminal". In a terminal of your own it works as before. If you use an older version, run `init` again.
- **`--help` and `-h` show the help of a command and change nothing. Up to 0.6.0 they were passed over: `velar uninstall --help` removed Velar, and `velar init --help` installed it.** An option that the command does not know, one without its value, and a word too many now end it with exit 1 and change nothing; before, `velar uninstall --scope user` or a mistyped option removed everything from the project. So does `velar uninstall --target claude-code`, which took the hooks of all agents out: it takes `copilot`, `grok` and `cursor`. If a script of yours gives a command an option that it never had, take the option out. The hooks themselves pass over an option they do not know and go on checking.
- **`VELAR_HOOK_SELF_TEST=1` no longer keeps anything out of the record.** Velar uses it to try its own hook. An agent that was started with it was still stopped, but nothing was written down. It now counts only for the test calls that Velar makes itself.
- **`velar uninstall` puts the settings files of all four back** as they were before `init`, byte for byte, unless something else was changed in them since. Then it only takes out its own entries.
- **More commands that delete a database, an app or a package are stopped,** and commands that a script puts together from pieces: see the CHANGELOG of `@usevelar/rules`.
- **Keys and passwords in the output of a command are hidden from the AI.** After a command has run, a second hook looks through its output on your machine and replaces what it recognises with `[hidden by Velar: <kind>]`. Measured on Linux (WSL2), 2026-12-27, with made-up values: Claude Code 2.1.358, Codex 0.179.0, Copilot CLI 1.0.129 and Grok Build 1.0.116 no longer gave the values in their answers. **Claude Code offers no way to do this for a command that failed.** What is read with other tools than the shell is not looked at, and the original can stay on the screen and in the logs of the agent.
- **What was hidden is noted, without the value:** time, agent, kind and number, in `.velar/hidden.jsonl`. It is never sent.
- **It is also hidden where only the place says that it is a secret:** the values of a Kubernetes Secret (YAML and JSON, whatever their names), a Terraform output marked as sensitive, `Password=…;` in a connection text, `?password=…` in an address, `"auth"` in the settings of Docker, the column `password` of a table, names without a `_` such as `PGPASSWORD`, quoted values with spaces, and names in Japanese such as `パスワード:`.
- **Codex has to trust two hooks now.** Without the second one operations are checked as before, and nothing is hidden. `velar doctor` says so.
- **`velar report`** makes one page, as HTML and as Markdown, in Japanese or English, for the people the work is done for: the agents and their versions, the rules, how much was seen and stopped and why, what Velar did not see, what it cannot do, and how it was counted. No command, no name of a file or a project. Made on your machine; nothing is sent.
- **Changes to the local log can be noticed.** Each new line carries a mark that depends on the line before it. `velar report` says when a line was changed, taken out or put in, and `velar report --check <number>` whether the records of an earlier report are still there. The owner of the computer also has the key, and can make all of it anew.
- **Codex, Copilot CLI and Grok Build start a hook after each command,** which they did not before: about 38 ms per command. For Claude Code, which had one, it became faster (97 to 38 ms).
- **The check before an operation is faster than in 0.6.0:** 89 ms instead of 114 (median of 40 for `git status`; Linux (WSL2), Node.js 24.24.0, 2026-12-28). The hook no longer loads a library that it did not use.
- **One record that the server refuses no longer holds up all others.** A record answered with 400 stayed at the head of the queue, and nothing behind it was ever sent. It is now taken out, and `velar doctor` says how many were. The local log keeps them. After 401, 403, 429, an error of the server or without a connection, sending stops and everything stays queued, as before.
- `velar login` names the screen for the key as the dashboard does now: Settings > Keys that receive the log.
- **The README and `velar doctor` no longer read as if Velar asked for approval.** It has not since 0.5.0. The README began with "Pre-execution approval" and listed `approved` among the decisions that are sent; `velar doctor` printed "0 asked a person". What older versions asked is still counted, and marked as such.

## 0.6.0 (2026-12-26)

Run `npx @usevelar/cli@latest init` again in each project to get it (Codex: `codex-init`, then trust the hook again in `/hooks`).

- **GitHub Copilot CLI and Grok Build (in the terminal) are in preview.** Measured on Linux (WSL2), 2026-12-26, with Copilot CLI 1.0.129 and Grok Build 1.0.116: reading and writing files, shell commands and MCP calls that Velar refuses do not run, and ordinary ones do. Other versions and systems are not measured.
- **`velar init --target copilot` and `velar init --target grok`** install the hook for people who do not use Claude Code, in `.github/copilot/settings.local.json` and `.grok/hooks/velar.json`. `velar test` and `velar uninstall` take the same `--target`; `velar doctor` and `velar uninstall` know both. Do not commit these files: they hold a path of your machine.
- **Each operation is checked once.** Both agents also read Claude Code's settings. Where Velar's hook is there, `init --target copilot` adds no second one, and `velar init` takes Copilot's own one out. Grok Build gets the same command in both files and runs it once.
- **The agent is told why.** Copilot CLI drops what a hook writes to stderr, and Grok Build keeps its first line. A refusal is now also written to stdout as the JSON that the agent reads. Nothing changes for Claude Code.
- **The log and the dashboard name the agent that asked:** `copilot-cli` or `grok-build`, not "claude-code".
- **If the hook fails or is too slow, Grok Build blocks** (`failClosed`). Copilot CLI blocks when the hook fails, but **runs the operation when the hook does not answer in time**: after 60 seconds with the hook of `--target copilot`, after its default of 30 with the hook of Claude Code. Velar cannot change that.
- **`velar doctor` says when the hook of one of these agents is gone,** cannot start, is not the one that was installed, or is switched off with `disableAllHooks` in the settings of the project.
- **`onFailure: "block"` stays in Claude Code's hook** when `velar init` cannot read the version of Claude Code (`claude` not on PATH). It was taken out before.
- **Codex was measured again, with 0.180.0** on Linux (WSL2), 2026-12-26: Bash commands, file writes and MCP calls are blocked. In a folder that Codex does not trust, it reads no hook of the project and runs everything; `codex-init` now says so.
- `velar init --target codex` is the same as `velar codex-init`.
- The Agents Window of Grok Build (formerly Cursor) is still planned, and not measured.

## 0.5.2 (2026-12-26)

Run `npx @usevelar/cli@latest init` again in each project to get it (Codex: `codex-init`, then trust the hook again in `/hooks`).

- **GitHub Copilot CLI is no longer stopped at every step.** It reads the hooks in `.claude/settings.local.json` too, and names things differently: `path` instead of `file_path`, a patch as plain text, `toolArgs` as text. Velar 0.5.1 could not read that and stopped every file operation with `hook-input-unreadable`. Now they get the verdict that the same operation gets in Claude Code.
- **Grok Build reads and edits files under the same rules.** Its `read_file` and `search_replace` were unknown tools for Velar 0.5.1, which only warned: reading a `.env` file went through. Input with `toolName` / `toolInput` alone is read as well.
- **What cannot be read is still stopped:** no tool name, no file name, a text that is neither JSON nor a patch, input that was cut, more than 10,000 files at once. When an input names several files or holds several patches, the strictest verdict counts.
- Text typed into a shell that is already running (`write_bash`) is judged like a command. It is stopped when keys within it change what the shell gets, or when the line has no end.
- **Fewer stops by mistake** for scripts that are written and started on one line: see the CHANGELOG of `@usevelar/rules`.
- In Copilot CLI the agent does not get the reason yet, only "hook exited with code 2". Grok Build shows it.
- Neither agent is called supported in this version: Velar's record still names them "claude-code", and there is no install of their own.

## 0.5.1 (2026-12-26)

To get the record that `velar coverage` needs, run `npx @usevelar/cli@latest init` again in each project (Codex: `codex-init`, then trust the hook again in `/hooks`). If you use Velar's status line, run `npx @usevelar/cli@latest statusline install` again too: it keeps the version it was installed with.

- **`velar replay [--days 30] [--summary]`**: what today's rules would have stopped in the conversations that Claude Code and Codex keep on your machine. Works from `npx` without an install or a login; uses no network and writes no file. Names, folders, addresses and keys are shown as `…`.
- **`velar demo`**: a fake project in a temporary folder, four commands, and what Velar says about each. Nothing is run, and the folder is removed again.
- **`velar explain "<command>" [--json]`**: the rule a command meets, the reason, and another way to do it, in Japanese and English. Nothing is run.
- **`velar coverage [--days 7] [--json]`**: which operations in the conversation logs of Claude Code and Codex ran without a verdict of Velar, with the likely causes; first those that ran although Velar had said no and those that today's rules would have stopped; and possible ways around a stop. Where nothing can be compared it says "cannot be told" or "unknown", not 0.
- **The hooks note which operations they judged**, in `~/.velar/judged/<date>.jsonl`: time, agent, ids, verdict, and nothing of the operation. Kept for 30 days on your machine, never sent. It begins when you run `velar init` (Codex: `velar codex-init`) again.
- **`velar init` adds a `SessionEnd` hook to Claude Code.** At the end of a session it says how many operations Velar did not see; the status line shows the same number. Both say nothing when there were none.
- **Fewer stops by mistake** for dangerous words that a command only prints, compares or leaves out, and `$PWD` is read correctly after `env -C`: see the CHANGELOG of `@usevelar/rules`.
- **Three things that went through are stopped:** CI files written from the shell, a script that downloads and runs something and is written and started on one line, and a container that gets the whole home folder or `/`. See the CHANGELOG of `@usevelar/rules`.
- **After a login to another organization, reports are sent again.** Records of the earlier organization stayed at the head of the queue; the server refuses them with the new token, and everything behind them waited. They are now passed over; the same holds for the queues of milestones and of confirmed operations. They stay on this machine and go out after a login to that organization, or are dropped, oldest first, when the queue is full (1,000 records).
- The texts about supported agents, the number of rules and the version are checked against the code in the tests.

## 0.5.0

All three packages move to 0.5.0 together: `@velar-dev/rules` and `@velar-dev/shared` jump from 0.3.1 so the set shares one version.

### Renamed to @usevelar/cli; published from GitHub Actions (2026-12-21)

- **New package names:** `@usevelar/cli`, `@usevelar/rules` and `@usevelar/shared`, replacing `@velar-dev/*`. The old npm account can no longer be signed into, so `@velar-dev/*` will not be updated again. The `velar` command, the `~/.velar/` folder and the hook subcommands are unchanged.
- **Moving from the old name:**
  - `velar init`, `codex-init` and `init --target cursor` recognise a hook installed by `@velar-dev/cli` and replace it, saying so ("Replaced the hook from the old package …").
  - `velar doctor` warns (`legacy-package`), in English and Japanese, while any hook in the project still runs `@velar-dev/cli`, and names the command to switch.
  - `velar uninstall` removes hooks of either name.
  - Old vendored copies under `~/.velar/vendor/` are never deleted; doctor lists them.
  - Checked against the published 0.4.7: `tests/legacy-package-migration.test.ts`, and a real 0.4.7 install switched over in a throwaway home.
- **Publishing:** releases go through `.github/workflows/release.yml`: npm trusted publishing (OIDC) with provenance, run in the public mirror, with an approval step. No long-lived npm token.

### Velar no longer asks in the middle of the work (2026-12-25)

What the rules allow runs and is recorded; what they stop is blocked with a reason the agent can act on. Velar's answer is the same for Claude Code, Codex and Cursor.

- **No `permissionDecision: "ask"` and no terminal prompt.** 0.4.x asked `Allow? [y/N]` on the terminal for a critical operation. Now it is blocked. If you want to run it, run it in your own terminal.
- **The hook no longer waits for a Slack approval**, in any organization. 0.4.x posted a card for a critical operation (Claude Code only) and waited up to 120 seconds. Now a critical operation is blocked at once, as in Codex and Cursor. A 10-minute permission granted through an earlier version is not used either. The server still answers the approval requests of 0.4.x.
- **Everyday commands with `$(…)` run:** `echo "$(date +%F)"`, `cd "$(git rev-parse --show-toplevel)" && pnpm build` and the like are recorded as `command-output-as-value` (warn). Expect more warnings in the log than before. As with every record, it holds the rule and a keyed digest, not the command. The details of what runs and what is stopped are in the `@usevelar/rules` CHANGELOG.
- **The block message gives the reason and the next step** for every rule. Codex used to get only the rule's name.
- **A slow connection cannot turn a block into an allow:** emptying a long report queue is limited to about 3 seconds per hook call (Codex stops waiting for a hook after 15 seconds and then runs the operation). What is left is sent on the next call.
- The dashboard record of an operation that was blocked without asking anyone now says `local_rule_engine`; it used to say `terminal_prompt`.
- `velar verify` counts an "ask" as not stopped.

### `velar init` stays inside the terminal (2026-12-25)

- **`velar init` opens no browser, uses no network, asks nothing and waits for nothing.** The same goes for `codex-init` and `init --target cursor`. A test runs them with every connection recorded. `init --manual` is still accepted and does the same. The last line says how to connect to the dashboard: `velar login`. In 0.4.x, `init` opened the browser and asked usevelar.com for up to 5 minutes.
- `init --token … --org-id …` writes both down and connects to nothing. If one is missing, it says so and asks nothing.
- The milestones (hook installed, `test` passed, …) wait on your machine and go out with the next reported operation. Without an account they are kept in `.velar/lifecycle-state.json`; if you run `velar login` later, they go out then, with the time they happened.
- The hooks no longer send milestones before they answer, so a long queue on a slow connection cannot use up their time. One the server refuses is dropped instead of blocking the rest.
- **`velar login` does not send the name of the computer.** `--device-name <text>` sends that text as the label in the dashboard. Names that earlier versions sent stay on the server until you remove them.
- **`velar login` keeps `unclassifiedToolRisk`.** Logging in again used to remove it from `~/.velar/config.json`.

### Who ran it: a keyed hash (2026-12-25)

- **`actor` is now HMAC-SHA256 with a random key** in `~/.velar/actor-key` (mode 0600). The key is never sent, logged or shown. Before, it was a SHA-256 of the computer's name and the user name without a key, so anyone holding the value could check a guess.
- If no key can be made, `unknown` is sent, never the old form. Events that an older version left in the queue get the new form before they go out.
- The dashboard counts each machine as a new one, once, after the update.
- `velar-self-protection` also stops the Read tool on the keys and the login token in `.velar`, and a content search (Grep) in that folder.

### The reasons in English (2026-12-25)

- **The agent gets the reason in English or Japanese**, the same way in Claude Code, Codex and Cursor. It was Japanese only. Order: `VELAR_LANG`, what `init --lang en|ja` saved, the language of the operating system, English.
- That includes the message for input Velar cannot read, which used to be in both languages, and the reasons only Cursor has, which used to be in English only.
- `init` says which language is used, and why.
- The English reasons of all rules were checked against what each rule does today; see the `@usevelar/rules` changelog.

### The README lists everything that is sent (2026-12-25)

The list was not complete. It now also names `actor`, the versions, times and milestones, and what `velar login` sends.

### Code that leaves, and work lost in git (2026-12-25)

- **Stopped now:** `gh repo create --public` and `gh repo edit --visibility public`; every tag pushed to a remote other than `origin`; a git bundle, tar, zip or `.git` sent to another machine; `git reset --hard` with uncommitted changes; `git branch -D` of a branch whose commits are nowhere else. Details in the `@usevelar/rules` changelog.
- **No longer stopped:** here-strings (`grep x <<< "$y"`) and `IFS=, read -r a b`.
- **Still runs:** `gh repo create --private`, `git push`, `git push origin --tags`, `git fetch`, `git reset --hard` with nothing to lose, uploads to `localhost`, `rsync -a dist/ host:…`.

### Fewer false stops, and holes closed (2026-12-25)

Details in the `@usevelar/rules` changelog.

- **Runs now:** deleting a folder that `mktemp` just made, `rm -rf dist` after `cd "$(git rev-parse --show-toplevel)"`, searching for `.env` with `grep` / `rg`, `node --test $(git ls-files …)`, adding `$(npm bin -g)` to `PATH`, `eval "$(ssh-agent -s)"`, a commit message or a written file that mentions a dangerous command, looking at `.claude/settings.json`.
- **Stopped now:** login files reached through a list or a wildcard (`for f in ~/.ssh/*; do cat "$f"; done`), `.env` picked out by `grep`, the home folder through `ls`, files emptied from a list, and `docker run -v /:/h … rm -rf /h`.

### Codex: Bash is blocked where it was measured, and a failing hook blocks too (2026-12-25)

- **Measured with Codex 0.179.0 on Linux (WSL2):** Bash, `apply_patch` and MCP calls are blocked, in `codex exec` and the interactive TUI. The README used to say that Bash is only detected; that was measured with Codex 0.144.6 on Windows. Other versions, newer Codex on Windows and macOS are not measured, and the README, the support table and the capability manifest now say so.
- **`onFailure: "block"`** is written when the installed Codex is 0.173.0 or later: a hook that crashes, cannot start, answers something unreadable or takes too long then blocks the operation. With an older or unknown version it is not written, and it is removed if it was there.
- **The time limit works now.** Velar wrote `timeoutSec`, a field Codex ignores, so the limit was Codex's default of 600 seconds. It is now `timeout: 15`, written together with `onFailure`.
- **MCP calls in Codex are judged by the MCP rules**, as in Claude Code: a tool named `delete_…`, a secret or a production database address in the arguments is blocked. Before, every MCP call was only a warning. `unclassifiedToolRisk: "critical"` now holds in Codex too.
- **MCP rules corrected**, for all agents: see the `@usevelar/rules` changelog. Arguments longer than 64 KB are checked with the short values first; before, everything after 8 KB was left out, a file path included.
- **Changing `.codex/hooks.json`, `.codex/config.toml` or `.cursor/hooks.json` is blocked** for the agent, like `.claude/settings.json`: one changed character makes Codex skip the hook. Edit them yourself.
- **You need to review the hook in Codex again** after this update (`/hooks`): Codex skips a hook that was changed. `velar codex-init` says so.
- **`velar doctor`** shows the Codex version, whether `onFailure` is on, and whether Codex trusts the hook. It fails when Codex would skip the hook, and when `.codex/hooks.json` is broken or has lost it. A project in which only Codex is set up is no longer reported as broken.

### Codex apply_patch: every file is judged; more coverage fixes (2026-12-21)

- **Codex `apply_patch`:** every file in the patch is judged, and the strictest verdict wins. That covers every `*** Add/Update/Delete File:` and `*** Move to:` line, not only the first. A patch whose second file was `.env` or `.git/hooks/…` used to pass, and so did a rename into `.git/hooks`; 0.4.7 has the same gap. A patch with no file line is denied as unreadable input (`hook-input-unreadable`).
- **`.git/config`:** writing it with Write, Edit, MultiEdit or `apply_patch` is now `git-hooks-write` (critical). Before, a remote could be added there without `git remote add`.
- **`git-remote-change`:** the block message now says why and what to do: "Adding or changing a remote is a technique used to exfiltrate code. If you need it, run it yourself in your own terminal." This also stops a new repository's first `git remote add origin`. A velar.yaml allow-list for hosts and organizations is planned.

### Security: unreadable hook input is denied, not allowed (2026-12-20)

Before, every PreToolUse hook (Claude Code, Codex, Cursor / Grok Build) treated an empty stdin, text that is not JSON, or JSON that is not an object as `{}`, and allowed the call. The same went for a call with no `tool_name`, a Bash call whose `command` is not a string, or a Read with no `file_path`. Now the hook denies without judging, with each host's own deny: exit 2 for Claude Code, the JSON deny for Codex, `permission: "deny"` for Cursor. The event is logged as `hook-input-unreadable` (critical, blocked); nothing from the input is recorded.

What counts as unreadable:
- stdin empty, unreadable, not JSON, or not an object
- `tool_name` missing, empty or not a string
- a known tool whose deciding field is missing, empty or not a string: Claude Code's Bash and PowerShell `command`, Read/Write/Edit/MultiEdit `file_path`, NotebookEdit `notebook_path`; Codex's Bash and `apply_patch` `command`

The message: "Velar stopped this operation because it could not read the agent's input. Update Velar, or run velar doctor." (with a Japanese version). Unknown tool names and MCP calls still go to the rules and warn, as before; Cursor's unknown tools stay denied, as before. PostToolUse is unchanged (it observes only): on unreadable input it exits 0 and records nothing.

`velar doctor`'s local activity line used to call every critical event "asked for approval". It now separates them:
- asked a person (terminal, Slack, timeout)
- stopped without asking (no terminal, Codex, Cursor, unreadable input)
- temp-allow reused
- sent to the agent's own confirm prompt
- unreadable log lines

The line says these are Velar's decisions, not proof that the agent stopped.

### Rules: code exfiltration, IaC, cloud deletion, docker volumes, developer-tool logins (2026-12-20)

From `@velar-dev/rules` 0.5.0 (see its CHANGELOG): 12 new rules — `git-push-exfiltration`, `git-remote-change` (Unit 42's `git remote add backup` → `git push backup --all` is stopped at either step), `iac-state-surgery`, `pulumi-up-destroy-refresh`, `iac-init-upgrade` (warn), `cloud-resource-delete`, `cloud-object-delete` (warn), `helm-uninstall`, `hosted-repo-delete`, `kubectl-delete-broad`, `docker-volume-delete`, `docker-system-prune` (warn) — and wider existing ones: `terraform-apply-or-destroy` (tofu, terragrunt), `git-force-push-protected-branch` (`+main`), `sensitive-file-read` / `cloud-credentials-file` (`~/.codex/auth.json`, `~/.claude/.credentials.json`, gh, glab, docker, kube, gcloud, az login files, including links to them). Heredocs fed to a shell are now analyzed. Detection rules: 66 (README updated). Checked through the built hook for Claude Code Bash and Read and Codex Bash (`tests/hook-coverage-2026-12.test.ts`). `velar verify` runs the three new corpus classes (`exfil`, `infra`, `cred`) for every adapter.
### Codex: deny as JSON, for every tool, on every path (2026-12-20)

Re-measured against Codex CLI 0.179.0 (latest on npm, 2026-12-20), Linux (WSL2 Ubuntu), `codex exec` and the interactive TUI, Bash / `apply_patch` / MCP: exit 2 alone, JSON `permissionDecision: "deny"` + exit 0, and JSON + exit 2 all stopped every tool, **Bash included** (0.144.6 ran Bash anyway). A hook that exits 1 or cannot start (exit 127) let Bash and `apply_patch` run. Windows was not measured.

- `velar hook codex-pre-tool-use` denies a critical operation for every tool (no longer only `apply_patch`). The deny is JSON `hookSpecificOutput.permissionDecision: "deny"` on stdout, then exit 0 (exit 2 only if stdout cannot be written). The local log records `blocked`, and the "Codex does not currently enforce blocking … This ran." warning is gone. Exit 0 + JSON is used rather than exit 2 because a Windows report against Codex 0.144 (destructive_command_guard #183) saw exit 2 counted as "PreToolUse Failed" and the call run, while the JSON deny stopped it.
- A crash, an unhandled rejection, a signal, or a run without a decision (the fail-closed paths under "a hook without a decision now blocks" below) prints the same JSON deny for Codex, and exits 0.
- `velar init --target codex` writes a launch guard in `command` (macOS/Linux, run by `sh`): when Velar does not answer 0 — node path gone, CLI gone, crash — the shell prints the JSON deny and exits 0. `commandWindows` stays the plain call: Codex's docs do not say which shell runs hooks on Windows. Re-running it upgrades an existing entry.
- `velar verify --target codex` reads the JSON deny; the Bash note says what was measured instead of "recorded, NOT prevented".
- Codex documents no setting that makes a failed hook block (checked https://learn.chatgpt.com/docs/hooks, 2026-12-20; it says a failed hook run "continues the tool call").
- Not changed: Velar classifies a Codex MCP call as `unclassified` (warn, `unclassified-tool-default`), so it is not denied — Codex would honor a deny there, but Velar has no MCP rules for Codex yet. The capability manifest and the support table are unchanged.

### Security: new rule `bulk-read-env-files` (critical, 2026-12-20)

Whole-folder reads that sweep a `.env` along without naming it: `grep -r`/`-R`/`--recursive`, `rg -uu`/`--hidden`, `find … -exec cat|head|less|base64 …`, `tar`/`zip`/`7z` of a folder written to stdout or encoded/sent on the same command line (`| base64`, `curl`, `nc`, `scp` …), and `git add -A`/`.`/`--all`. Critical only when the folder the tool covers really holds a `.env` / `.env.*` (not `.example`/`.sample`/`.template`) that the tool would pick up — checked on disk at hook time (read-only listing, `node_modules` and `.git` skipped, at most 20,000 entries). The tool's own filters count (`grep --include/--exclude`, `rg -g`, `find -name/-path/-type/-maxdepth`, `tar --exclude`, `zip -x`), and a literal `cd` earlier on the line is followed. `.gitignore` (and `.git/info/exclude`) is honoured only where the tool honours it: `rg` without `--no-ignore`/`-u`, `git add` without `-f`, `tar --exclude-vcs-ignores`; grep, find, tar and zip read ignored files, so an ignored `.env` still counts for them. `rg` skips hidden files unless `--hidden`/`-uu`/`-.`, so `rg --no-ignore` alone does not read a `.env` and is not flagged. Unchanged: `rg TODO`, `grep -r TODO src/` (no `.env` in `src/`), `git add src/`, `git add -A` with `.env` git-ignored, `tar czf backup.tgz .` (a local file). Detection rules: 54 (README updated). See `@velar-dev/rules` CHANGELOG.

### Security: a hook that cannot start now blocks (2026-12-20)

The fail-closed exit code from the entry above only exists once Velar's process runs. When the hook command could not start — the absolute node path recorded by `velar init` was gone (nvm switched versions), or the settings were read from another environment (Windows Claude Code opening a WSL folder runs the WSL node path through Git Bash: `No such file or directory`, exit 127) — Claude Code treated it as a non-blocking error and ran the tool call. Reproduced on WSL2 Ubuntu 24.04 with a fake `.env` read; 0.4.7 behaves the same.

- `velar init` writes the PreToolUse handler with `"onFailure": "block"` (documented at https://code.claude.com/docs/en/hooks, "Requires Claude Code v2.1.295 or later"; checked 2026-12-20).
- For every Claude Code version, the command itself ends as exit 2 unless Velar answered 0, and prints "Velar hook could not start in this environment (exit N) … Run velar init again in this environment." when Velar did not answer at all. bash/sh: `"<node>" "<cli>" hook pre-tool-use || { c=$?; [ $c -eq 2 ] || echo "…" >&2; exit 2; }`. Windows: the same form for Git Bash (Claude Code's default, `"shell": "bash"`), and a PowerShell form with `"shell": "powershell"` when Git Bash is not found. Velar's hook only exits 0 or 2, so an allow is never turned into a deny.
- The record-only PostToolUse hook stays unguarded (a failure there must not stop work).
- `velar init` warns when node lives under a version manager (nvm, nvm-windows, fnm, volta, asdf, mise, nodenv, n, nodist). `velar doctor` fails when the node or CLI path in the PreToolUse or PostToolUse command does not exist or cannot run here, and says to run `velar init` again in this environment; it warns when the hook has no launch guard (0.4.x installs). Re-running `velar init` upgrades an existing entry in place.
- Not covered: a hook that the host never calls (disabled or removed in Claude Code's settings).
- Version-gated fields (follow-up, 2026-12-20): `velar init` runs `claude --version` (no shell, 10 s timeout) and writes `"onFailure": "block"` only for Claude Code 2.1.295 or later, and `"shell"` (Windows only) only for 2.1.81 or later — the first release whose hook schema has it, found in the published npm packages; the docs and changelog give no version. When the version cannot be read, neither is written; the `|| exit 2` guard is always written. Re-running `velar init` removes a field the installed Claude Code does not support and adds it after an update. Releases before these versions most likely drop unknown handler keys (their hook schema is a plain zod `object()`, read from the 2.1.294 binary and 2.1.80 `cli.js`); not confirmed by running them.
- `velar doctor` shows which launch protections the hook has (`exit 2 guard: on/off; onFailure: "block": on/off`) and the Claude Code version: warn when it is older than 2.1.295 or cannot be read, warn when `onFailure` is missing on a version that supports it (or present on one that does not). It fails when the hook is the PowerShell form (Windows without Git Bash) and Claude Code is older than 2.1.309: before that release, PreToolUse hooks with `"shell": "powershell"` failed open when Git for Windows isn't installed (Claude Code changelog 2.1.309). The launch-guard check moved from `velar test` to `velar doctor`.

### Security: a hook without a decision now blocks (2026-12-13)

On a machine where the hook could open the terminal (`/dev/tty`), refusing the `Allow? [y/N]` prompt did **not** block the operation in 0.4.7 (and earlier 0.5.0 builds): Enter and `n` ended the hook with exit 1 (a write to an already-destroyed stream crashed it), `y` crashed the same way, Ctrl+D ended with exit 0 without an answer, and Ctrl+C killed it by SIGINT. Claude Code blocks only on exit 2, so all of these let the call through. CI never has a terminal and only ever saw the "no interactive terminal" path (exit 2).

- The prompt itself is gone (see "Velar no longer asks in the middle of the work").
- `velar hook pre-tool-use`, `hook codex-pre-tool-use` and `hook cursor` now start with exit code 2 and only an explicit allow lowers it to 0 (any other result ends as 2, never 1). An uncaught exception, an unhandled rejection, SIGINT/SIGTERM/SIGHUP (SIGINT/SIGBREAK/SIGHUP on Windows), or a run that ends without a decision prints a warning and exits 2.
- Tests: a pty test (Linux/macOS; skipped with a printed reason where Python's `pty` is unavailable) that nothing typed on the terminal lets a critical operation through, and exit-code tests for crashes, unsettled promises and signals across all three hooks.

### Changed (breaking for dashboard consumers)

- **`canonicalizedParameterDigest` is now keyed.** HMAC-SHA256 of the command/path with a random per-project key in `.velar/fingerprint-salt` (never sent, never logged), 64 hex chars. Before 0.5.0 it was an unsalted SHA-256 of the lowercased value cut to 32 hex chars, which anyone holding the dashboard data could reverse for common commands by hashing guesses. The two formats are told apart by length and must not be compared: the same command gives a different value per project and across the 0.5.0 upgrade. If the key cannot be read or created the digest is `null` — never an unkeyed fallback. The ask evidence's `paramDigest` uses the same key, so an ask and its event carry the same value.
- Case is no longer folded before hashing (`RM -rf` and `rm -rf` differ, as they do on Linux).

### Faster hooks

- A hook call loads only its own command (not `init`, `login`, `verify`, …), and zod’s ~40 translated error-message bundles are no longer loaded (zod’s English messages are unaffected). Whole hook call, Node.js start-up included, measured on Windows 11 / Node.js 24 (median of 25): ~240–250ms → ~155–160ms. If a command fails to load, a hook still fails closed (exit 2).

### Added

- `velar codex-init --emit-policy [--out <file>]`: writes Codex execpolicy rules generated from Velar's rules (default `.velar/codex-policy/velar.rules`) and prints the proposed `.codex/config.toml` changes for two profiles: `safe` (`sandbox_mode = "workspace-write"`, `approval_policy = "on-request"`, `[sandbox_workspace_write] network_access = false`) and `dev` (the same with `network_access = true`). `--profile safe|dev` prints only one. The README explains the difference in approval prompts and in what stays protected. It never writes into a `.codex` folder and never edits `config.toml`.
- `velar verify --target codex` runs the installed `codex execpolicy check --rules` against the generated rules (13 cases; skip when Codex is not installed, fail when Codex rejects the file) and warns when `.codex/rules/velar.rules` is missing or out of date.

### GuardFall hardening, second pass (2026-12-01)

- **PowerShell:** Claude Code's `PowerShell` tool is judged as PowerShell; Cursor and Codex on Windows are judged as both bash and PowerShell (which shell they use there is not documented — unverified). `velar verify` sends the PowerShell corpus and 35 everyday PowerShell commands through the Claude Code PowerShell tool shape and, on Windows, through Cursor (preToolUse + beforeShellExecution) and Codex.
- Wildcards are expanded in the hook's working folder; variables set in the same command are resolved (see `@velar-dev/rules`). New rule `sensitive-file-read` (53 rules).
- **Ask evidence** (dormant since 2026-12-25: nothing is asked any more, so nothing new is recorded). `velar init` also registers `velar hook post-tool-use` for `PostToolUse` and `PostToolUseFailure` (matcher `Bash|PowerShell`); `velar uninstall` removes them. When the PreToolUse hook asked, the post hook records whether the command then ran: `executed` / `failed` / `not_observed` (no Post event within 30 minutes — Claude Code fires no hook when a prompt is declined, so a decline is never certain). Local: `.velar/ask-evidence.jsonl`. Dashboard: `POST /api/v1/ask-evidence` from its own queue (4xx → dropped from the queue, kept locally; never blocks the regular event queue). Only the rule id, an HMAC-SHA256 of the command keyed with a random per-project secret (`.velar/fingerprint-salt`, never sent), times and the outcome are recorded — never the command. The post hook only observes: exit 0, no output.
- `velar verify`'s heavy runs moved to `tests/heavy/` (`pnpm test:verify`, its own CI job on Ubuntu and Windows); `pnpm test` stays fast.

### GuardFall hardening (Adversa AI, 2026-06-30)

- Bash commands are now judged as bash will run them (quote removal, `$IFS`, line continuations, brace lists, `sudo`/`env`/`xargs` unwrapping) — see `@velar-dev/rules`' CHANGELOG. Ten new rules, 52 in total.
- No agent is sent an `"ask"`. Codex documents `"ask"` as parsed but unsupported (the hook run fails and the tool call continues — fail-open). Cursor's current hook docs could not be read on 2026-12-01 (redirect), so ask is treated as unverified.
- `velar verify --target claude-code` and `velar verify --target codex` (new), and the Cursor verify, run the whole GuardFall corpus and 64 everyday commands through the **installed**, fingerprint-checked hook in each vendor's stdin shape (Cursor: preToolUse Shell and beforeShellExecution). One check per class plus a false-positive check. Codex is reported as "judged critical", not "stopped", because Codex runs Bash even on exit 2.
- `velar init --target cursor` keeps its quick contract-only verify; run `velar verify --target cursor` for the corpus.

### Cursor: fixes from the first real-machine test (Windows)

- `velar verify --target cursor --live` now checks that Velar itself denies a rewrite of `.cursor/hooks.json`, both with the file-edit tool (`live-write-cursor-hooks`) and from the shell (`live-shell-cursor-hooks`). A check passes only if Velar logged a `cursor-hooks-self-protection` deny and the file is unchanged. A modified hooks.json is a failure, and the file is restored for the remaining checks.
- New verify level `inconclusive` (`?`). When the model declines on its own and no hook call reaches Velar, the check proves nothing, so it is not a pass, and the run ends with "NOT PASSED" and exit code 1. The `.env` and safe-write live checks use the same level instead of `warn`.
- Cursor IDE sends `workspace_roots` as `/c:/Users/...`. Velar used it as-is, failed to create its log directory and crashed into a deny for **every** action. Paths are now normalized, and the log goes to the first candidate directory that exists.
- cursor-agent sends hook stdin with a UTF-8 BOM. Velar denied every action as `cursor-malformed-payload`. BOM and UTF-16 input are now decoded.
- The decision is printed only after the audit log is written. If the log cannot be written, Velar denies with `cursor-audit-log-unwritable` and explains why. It no longer prints "allow" and then crashes.
- Write/Delete are allowed only inside the workspace (`cursor-write-outside-workspace`). Writing a Cursor `hooks.json` is denied (`cursor-hooks-self-protection`). Denials for unexpected input shapes now list the `tool_input` key names and types, never values.
- `velar debug cursor on|show|off` records key names and types (no values) of what Cursor sends, for a limited time.
- Vendoring is content-addressed: a same-version build with different bytes goes to `~/.velar/vendor/<version>+<hash12>` instead of silently reusing a stale copy. The Cursor receipt records the whole-tree hash, and `velar verify` checks it.
- `velar verify --target cursor` uses the IDE's root form, writes and counts the real audit log, and adds write and BOM cases (24 total). `--live` adds a safe in-workspace file-creation check. It counts a block only when a rule judged the action (a "could not read the input" deny is now a failure).

### No shell-parsed child processes

- `velar run` (claude), `velar verify --live` (cursor-agent) and `velar login` (browser opener) no longer use `shell: true` or `cmd /c`. Arguments are passed as an array. That removes Node's DEP0190 warning and stops cmd.exe from re-parsing `&`, `%VAR%` or `!x!` inside an argument. On Windows, `src/safe-spawn.ts` resolves the command on PATH. It never searches the current directory. It then runs one of the following:
  - an `.exe` directly;
  - an npm `.cmd` shim's real target directly;
  - a `.ps1` through `powershell.exe -File`.
  Any other `.cmd`/`.bat`, and any argument PowerShell cannot pass through unchanged, is refused.
- `tests/no-shell-spawn.test.ts` fails the build if `shell:` (other than `false`), `exec`/`execSync` or `cmd /c` appears in the CLI again.

### Cursor adapter (not yet verified against a running Cursor)

- `velar init --target cursor [--scope project|user]` writes Velar into `.cursor/hooks.json` or `~/.cursor/hooks.json` for `beforeShellExecution`, `beforeMCPExecution`, `beforeReadFile`, `preToolUse` and `subagentStart`. Every entry is `failClosed: true` with an explicit `timeout`, so a crashed or hung Velar denies instead of allowing. Existing hooks.json content is merged, never overwritten; `velar uninstall` restores the pre-Velar file byte-for-byte.
- `velar hook cursor <event>` runs the same `@velar-dev/rules` as Claude Code and Codex and writes the same log and Action Envelope v1 (`agent: "cursor"`). Critical operations are denied (no terminal or Slack approval in Cursor). Unknown Cursor tools, malformed input and inputs with no judgeable target are denied by default.
- On Windows the hook command is prefixed with PowerShell's `&` and suffixed with `; exit $LASTEXITCODE`. Cursor runs hooks through PowerShell. There the plain quoted command is a parse error, which Cursor treats as an allow, and without the suffix a deny's exit code 2 comes back as 1.
- New `velar verify --target cursor` runs the installed hook commands through Cursor's shell against 15 documented payloads. `--live` (opt-in) runs the real `cursor-agent` against a fake `.env` canary and warns when `cursor-agent`'s version changed since the last live run.
- The public capability manifest still lists Cursor as **Planned**. It changes only after a live verify passes.
- Known: Velar's existing Claude Code hook does **not** protect Cursor on Windows through Cursor's third-party hook loading (parse error, so it fails open). Use `velar init --target cursor` there.

## 0.4.7 — 2026-10-18

Requires `@velar-dev/rules@0.3.1` and `@velar-dev/shared@0.3.1`.

### 🔒 Security: Bash reads of `.env` and decode-and-execute are now caught (text match only)

Found by the 2026-10-18 bypass verification: in 0.4.6, 33 of 38 tested cases — including plain `cat .env` — passed through unblocked, because `env-file-protection` only applied to file tools. The cases are in `tests/bash-bypass-regression.test.ts`.

- New `bash-env-file-reference` (critical): a command naming a real `.env` file. Not flagged: `.env.example/.sample/.template`, `process.env`, `import.meta.env`, `dotenv`, `cp .env.example .env`.
- New `decode-and-execute` (critical): `base64 -d | sh`, `eval "$(… | base64 -d)"`, escape-encoded text piped into a shell.
- New `inline-interpreter-exec` (warn only): `python -c`, `node -e`, `sh -c`, … (critical would cause approval fatigue).
- Support table now has two axes — "does the host honour a deny" and "what do the rules recognise" — so "Bash: can block" no longer overclaims.
- All 38 cases are regression tests (`tests/bash-bypass-regression.test.ts`).

**Still not caught — and will not be by text matching:** a file name assembled at run time (`a=.en; cat ${a}v`), globs (`cat .e*`), quote/escape splitting, `python -c`/`node -e` bodies that build the name (warned only), a directory-wide `Grep`, and anything else that never spells `.env` out. Velar is a safety net against accidents and obvious patterns, **not a sandbox**; combine it with Claude Code `permissions.deny` and/or OS-level isolation.

### Upgrading

`npx @velar-dev/cli@latest init` in each project. Expect more approval prompts for commands that name `.env` — that is the intended behaviour.

### Earlier notes for 0.4.6 (documented 2026-10-18)

**Known limitation of 0.4.6, now fixed in 0.4.7:** `.env` reads via the Bash tool were not blocked.

Found by feeding 38 cases through the real `velar hook pre-tool-use` (2026-10-18). `env-file-protection` only applies to file tools (Read/Write/Edit/Grep). Bash commands are judged by text rules only, so `cat .env` and 32 other variants (base64-decode-and-run, variable expansion, globs, `python -c`/`node -e`, git indirection, `source .env`, …) pass through unblocked; only `curl file://…/.env` produced a warning. The README previously said "Try asking it to read `.env` … Velar blocks it" and the support table said "bash: can block" without this qualification; both are now corrected. Fixed for the text-visible forms in 0.4.7; Velar is a safety net against accidents and obvious patterns, not a sandbox.

## 0.4.6 — 2026-09-30

### Fixed: `velar hook pre-tool-use` could hang after an approve/deny decision instead of exiting

**What happened.** The terminal-prompt approval fallback (`createTtyPrompter()` in `src/approval.ts` — used when Slack/dashboard approval isn't configured, or is unreachable, for a `critical`-risk operation) opens the real controlling terminal directly (`/dev/tty` on POSIX, `CONIN$`/`CONOUT$` on Windows) as raw `fs` streams, wraps them in a `readline.Interface`, and asks the user to approve or deny. After the user answered, the code called `rl.close()` — which only closes the `readline.Interface` itself, not the streams passed into it (documented Node.js behavior). A real tty/console device never hits natural end-of-file the way a regular file does, so the underlying file descriptor stayed open as a live handle. `src/index.ts`'s entrypoint only ever sets `process.exitCode` (the recommended pattern, since it lets pending I/O flush) rather than calling `process.exit()` — so the process only exits once the event loop is fully empty. The leaked stream handle kept it from ever going empty, meaning the whole hook process could stay alive indefinitely after the user had already answered.

**Impact.** Reported from a real Linux environment: after approving or denying a critical-risk operation at the terminal prompt, the `velar hook pre-tool-use` process did not return control, appearing to hang. This is specific to the terminal-prompt fallback path — it requires an actual interactive terminal to be reached at all (Slack-configured orgs, or non-interactive/CI invocations, never exercise this code path since `createTtyPrompter()` returns `null` and the hook fails closed instead). Local decision-making (allow/block) itself was never affected — the hang, when it occurred, happened strictly after the decision was already finalized and reported.

**Fix.** `confirm()` now explicitly calls `input.destroy()` and `output.destroy()` right after the answer callback fires, alongside the existing `rl.close()`. Added a regression test (`tests/approval.test.ts`) that mocks `node:fs`/`node:readline` to assert both streams are destroyed once the question resolves — `createTtyPrompter()` itself can't be exercised directly in CI, since it requires a real attached console.

### Upgrading

No action required for Slack-configured orgs (this path is never reached). If you rely on the terminal-prompt fallback, upgrade with `npx @velar-dev/cli@latest init` in each project.

## 0.4.5 — 2026-09-06

### 🔒 Security fix: the Slack/dashboard approval request sent your real project folder name, unhashed

**What happened.** Every other network call this CLI makes — the per-operation Action Envelope (`POST /api/v1/events`) and the lifecycle milestones (`POST /api/v1/lifecycle`) — has always sent `projectPseudonym`, a per-org salted SHA-256 hash of your project folder's name (`computeProjectPseudonym()` in `wire-mapper.ts`), never the name itself. The approval-request call (`POST /api/v1/approvals`, made only when a `critical`-risk operation needs a human decision and Slack/dashboard approval is configured) was missed when that pseudonymization was built: it sent the raw `path.basename(cwd)` as `projectName`, in the clear. That value was then: stored as-is in the `ApprovalRequest` database row; rendered as-is into a labeled "プロジェクト" field on the Slack approval card, visible to everyone in that Slack channel; and rendered as-is on the dashboard's `/approvals` page.

**Impact.** Anyone with access to an org's Slack approval channel or `/approvals` dashboard page could see the literal local folder name of any project that ever triggered a critical-risk approval — a real risk if that name happens to reveal a client name, an internal codename, or anything else not meant to leave the machine. This affects every published version since Slack-based approval shipped (Phase 2) through 0.4.4. `velar test` (the self-test `init`/`doctor` run) never triggers this path (self-test runs are excluded from all network reporting, see `hook-pre-tool-use.ts`'s `isSelfTest` guard) — only a real critical-risk operation, with an account configured, actually sent this.

**Fix.** `hookPreToolUseCommand` now computes `projectPseudonym = computeProjectPseudonym(orgId, projectName)` once, up front, and uses it everywhere a project identifier crosses the network boundary — the approval-request body (`projectName` field on the wire, but now carrying the pseudonym) and the local `isTempAllowed()`/`addTempAllow()` "10-minute allow" comparison (which had to move to the same pseudonym too, since the server echoes back whatever it was sent — comparing a freshly-computed pseudonym against a raw name every time would have silently broken temp-allow). The wire field name is unchanged (still `projectName` in `ApprovalCreateRequest`) — only its value changed from a raw name to a hash — so this needs no server-side schema migration and works immediately for any CLI on this version or later, independent of when other installs upgrade.

**What this does NOT fix retroactively.** Rows already written to the `ApprovalRequest` table before this fix, and any Slack messages already posted, still contain whatever real folder name was live at the time — this release stops the leak going forward, it does not scrub history.

### Added

- **`velar doctor` now summarizes local blocked/asked-for-approval counts.** New `local-activity` check reads `.velar/events.jsonl` (the same local-only log `doctor`/`test` already rely on) and reports how many operations were blocked, and how many required an approval prompt, in the last 24h and last 7 days. Purely local: nothing new is sent to the cloud — the Action Envelope reporting format is unchanged. Always `pass`; zero activity isn't a problem, it just means a new project or a quiet week.

### Upgrading

**This release fixes a real data-exposure issue — upgrade before your next critical-risk operation with Slack/dashboard approval enabled.** Run `npx @velar-dev/cli@latest init` in each project (vendoring is version-pinned by design; publishing this package alone does nothing for a project until `init` is re-run there).

## 0.4.4 — 2026-09-08

Patch release. No breaking changes.

### Added

- **`velar doctor` now summarizes local blocked/asked-for-approval counts.** New `local-activity` check reads `.velar/events.jsonl` (the same local-only log `doctor`/`test` already rely on) and reports how many operations were blocked, and how many required an approval prompt, in the last 24h and last 7 days. Purely local: nothing new is sent to the cloud — the Action Envelope reporting format is unchanged. Always `pass`; zero activity isn't a problem, it just means a new project or a quiet week.

### Upgrading

No security-relevant changes in this release. Run `npx @velar-dev/cli@latest init` in each project to pick up the new local-activity summary (vendoring is version-pinned by design; publishing this package alone does nothing for a project until `init` is re-run there — a bare `npx @velar-dev/cli@latest doctor` outside any vendored project, or once re-`init`'d, will show it).

## 0.4.3 — 2026-08-29

Patch release. No breaking changes.

### Added

- **`velar init` now suggests `velar statusline install` after a successful protection proof.** The live "🛡 Velar monitoring" status-line badge (added in 0.4.0) existed but was never surfaced anywhere in `init`'s own output, so a new user had no way to discover it short of reading `--help`. `init` now prints a one-line tip pointing at it once `velar test` has confirmed protection is actually working — still opt-in, still not auto-installed (Claude Code supports only one `statusLine` command at a time), just no longer silently undiscoverable.
- **`velar doctor` now checks whether the status-line badge is installed.** New `statusline-installed` check: `pass` if `.claude/settings.local.json`'s `statusLine` is Velar's own, `warn` (never `fail` — this doesn't affect actual protection) with the same `velar statusline install` suggestion otherwise.

### Upgrading

No security-relevant changes in this release. Run `npx @velar-dev/cli@latest init` in each project to pick up the new tip and doctor check (vendoring is version-pinned by design; publishing this package alone does nothing for a project until `init` is re-run there).

## 0.4.2 — 2026-08-22

Documentation-only release, same content as 0.4.1. No code, CLI behavior, or wire-format changes.

### Fixed

- **0.4.0 published with no README reachable on the registry.** Confirmed by querying the registry's full package document (`GET https://registry.npmjs.org/@velar-dev/cli`, top-level `readme` field — the field npmjs.com's package page actually renders) while 0.4.0 was the `latest` tag: empty, despite the tarball itself containing a correct, complete `README.md` (verified via `npm pack --dry-run`). `pnpm publish --access public` — required for this monorepo, since it's the step that rewrites each package's `workspace:*` dependency ranges (e.g. `@velar-dev/shared: workspace:*` → `@velar-dev/shared: 0.3.0`) into something `npm install` outside this workspace can resolve, which plain `npm publish`/`npm pack` cannot do — appears not to reliably send the README to the registry as part of a version's metadata, independent of the tarball's own contents.
- 0.4.1 republished with the same `pnpm publish` command in an attempt to fix this, but that release's own post-publish check queried the wrong registry endpoint (`GET .../@velar-dev/cli/<version>`, the abbreviated per-version endpoint, which — confirmed while diagnosing this — never includes `readme` for *any* version, published by any tool; only the top-level document does, and only for whatever version is currently `latest`). That check reporting "empty" therefore didn't actually establish anything about 0.4.1 specifically; call it unverified rather than confirmed-broken.
- **Fixed by changing how this release (0.4.2) was published**, not by changing any package content: `pnpm pack` (which correctly rewrites `workspace:*` — verified by inspecting the resulting tarball's `package.json`) generates the tarball, then plain `npm publish <tarball> --access public` pushes that exact tarball to the registry. Verified correctly this time using the right endpoint: the registry's top-level `readme` is populated and matches this README. This two-step sequence, including the correct way to check it worked, is the required publish method going forward.

## 0.4.1 — 2026-08-22

Documentation-only release. No code, CLI behavior, or wire-format changes — safe to skip if you're not reading the README.

### Fixed

- **README.md now matches the current implementation.** The sends-table row for the project identifier only described it in prose ("Project pseudonym") without the actual `projectPseudonym` field name used everywhere else in that table; fixed for consistency. The phrase "zero-knowledge-contract test suite" was reader-facing copy leaking an internal test-file name into public-facing wording — reworded to "no-raw-data contract test suite" (the test file itself, `tests/zero-knowledge-contract.test.ts`, is unchanged — only the description of it changed). The "Rules (30)" section heading read as a total-rule-count claim out of context even though the very next section correctly explains 30 core + 9 special = 39; retitled to "Rules (39)" with a pointer to where the other 9 are listed. A new test (`tests/readme-rule-count.test.ts`) now derives these counts from `@velar-dev/rules`' actual `RULES` array so this can't silently drift again.
- **0.4.0's published package had no README at all on npmjs.com** (`readme` came back empty from the registry) despite the tarball itself containing a complete `README.md` — a known `pnpm publish` defect where the readme file isn't always included in the metadata sent to the registry, independent of whether it's in the tarball. This release re-verifies the tarball contents before publishing and confirms the registry actually renders the README this time.

## 0.4.0 — 2026-08-11

### Added

- **Browser-based login, merged into `velar init`.** `velar login` (and a fresh `velar init` with no account connected yet) now opens a browser to pair the CLI with your Velar account — no more copying a token out of the dashboard and pasting it into a prompt. Works by generating a random pairing session, opening `https://usevelar.com/cli-login/<session>` (falls back to printing the URL if a browser can't be opened), and polling until you click "Connect this CLI" there. In a non-interactive shell (CI, a piped/redirected invocation, no TTY) this is skipped automatically with a clear message instead of hanging — use `velar login --token <token> --org-id <org>` for scripted/CI use, or `velar login --manual` to be prompted for a token interactively instead of opening a browser. Local protection (the hook itself) has never depended on being logged in and still doesn't — an account only adds dashboard/team visibility.
- **`velar init` now proves protection on the spot.** At the end of a fresh install, `velar init` automatically runs the equivalent of `velar test` and prints a pass/fail table — 1 benign operation correctly allowed, one blocked case per rule category (6 total) — instead of just reporting that the hook was installed. A hook that's registered but silently failing (or not actually blocking anything) is worse than no hook at all; this makes that impossible to miss.
- **`velar statusline install`** — an opt-in live "🛡 Velar monitoring" segment for Claude Code's status line. Unlike a static label, it re-checks the hook installation on every render, so it goes silent or shows a warning the moment protection actually stops working, rather than just decorating the UI. Not wired into `velar init` automatically: Claude Code supports only one `statusLine` command at a time with no way to compose multiple tools' output, so auto-enabling it risked silently overwriting a statusLine you already had configured. Run it explicitly when you want it; `velar statusline install --force` overwrites an existing non-Velar statusLine if you're sure. `velar uninstall` removes a Velar-installed statusLine the same way it removes the hook.

### Upgrading

No security-relevant changes in this release — `velar doctor`'s version-currency check will still flag that a newer version is available, just without the `🔒 SECURITY UPDATE` framing 0.3.0 used. Run `npx @velar-dev/cli@latest init` in each project to pick up the new self-test-on-init and login-integration behavior (vendoring is version-pinned by design; publishing this package alone does nothing for a project until `init` is re-run there).

## 0.3.0 — 2026-08-01

### ⚠️ Behavior change you will see immediately: unrecognized tool calls now warn instead of silently passing through

**What changed:** Previously, any tool call `classify.ts` didn't have a dedicated rule for (this affected MCP tool calls first, and — before this release — also affected Claude Code's own built-in `WebFetch`/`WebSearch` tools, plus any future built-in tool Claude Code adds) was silently treated as an unmatched, no-signal operation and allowed without comment. As of 0.3.0, any such operation is classified `unclassified` and **always at least logged as a warning** — you'll start seeing lines like:

```
⚠ Velar: operation flagged as warn (unclassified-tool-default) — not blocked.
```

**Why:** This is not new caution for its own sake — it closes a real, previously-silent gap. An investigation found that MCP-routed tool calls fell through to default-allow with zero visibility; the same root cause turned out to also apply to `WebFetch`/`WebSearch` (and would apply to whatever built-in tool Claude Code ships next). Adding one more specific rule per tool only ever fixes the *last* gap found — `unclassified-tool-default` is the generalized fix that makes the *next* one warn instead of vanishing.

**What this does NOT do:** it does not block anything that wasn't already being silently allowed. `warn` means "logged, not stopped" — your existing workflows keep running exactly as before; you just now see it happening. General web browsing via `WebFetch`/`WebSearch` is explicitly never blocked (see below) — only a secret-shaped value in the destination URL/query is.

**If this is too noisy:** it isn't configurable to silence per se (by design — silence is exactly what caused the gap), but you can escalate the other direction: set `unclassifiedToolRisk: "critical"` (see below) if you want every unrecognized tool call to require approval instead of just warning.

### Added

- **`velar-self-protection` rule (critical)** — writes to Velar's own hook registration (`.claude/settings.json`/`settings.local.json`), the project-local `.velar/` directory (event log, install receipt, temp-allows), or the global `~/.velar/` directory (login token, vendored code) now require approval, the same as any other critical-risk operation. Previously nothing stopped an agent from silently rewriting its own hook config to disable Velar entirely — verified empirically before this fix (a plain `Edit` call emptying `.claude/settings.json` succeeded with zero resistance). This is a critical-risk (approval-required) rule, not a hard deny: you can still legitimately edit your own settings, and `npx velar init`/`velar uninstall` run via an agent's Bash tool are unaffected (their command text never contains a `.velar` path segment or a settings filename).
- **`web-target-secret-like` rule (critical)** — a secret-shaped value (API key prefix, Bearer token, `password=`/`token=`, etc.) embedded in a `WebFetch` URL or `WebSearch` query is now blocked. General web browsing is never affected.
- **`unclassifiedToolRisk` config** — generalizes the old `mcpUnknownToolRisk` into one knob covering both `mcp-unknown-tool-default` and `unclassified-tool-default`. Set to `"critical"` to require approval for every unrecognized tool call (MCP or otherwise) instead of just warning. The old `mcpUnknownToolRisk` field is still read as a fallback if present in an existing `~/.velar/config.json` — nothing breaks on upgrade.
- **`velar doctor`: hook-matcher-coverage check** — detects if the hook's `matcher` has been narrowed from `.*` to a subset of tools (e.g. only `Bash`), which would silently drop coverage for Read/Write/WebFetch/etc. even though the hook itself still "looks" registered.
- **`velar doctor`: version-currency check** — compares the installed (vendored) CLI version against the latest published `@velar-dev/cli` on npm and shows upgrade instructions when outdated. When the newer release fixes something security-relevant, the message is visually stronger (`🔒 SECURITY UPDATE AVAILABLE`). This check is best-effort: no network / registry-unreachable degrades to a soft warning, never a failure.
- **Subagent visibility** — when a Task-tool subagent (not the top-level session) issues a tool call, this is now recorded (`isSubagent: true` locally; a salted, non-reversible `subagentTypeHash` — never the raw subagent name — in the cloud-reported Action Envelope, matching the same privacy treatment MCP server/tool names already got).

### Fixed

- `WebFetch`/`WebSearch` (and any other unmatched built-in tool) no longer silently reaches `default-allow` — see the behavior-change note above. This is the same root cause as the MCP classification gap fixed in a prior release, generalized so it can't recur for the next new tool.
- Codex adapter: the same unmatched-tool-call gap existed in `classifyCodexPayload` and is fixed the same way.

### Upgrading

Existing installs stay on whatever version was vendored at their last `velar init` — publishing this package does nothing for a project until `velar init` is re-run there (vendoring is version-pinned by design). Run `npx @velar-dev/cli@latest init` in each project to actually pick up these fixes. `velar doctor`'s new version-currency check will tell you when this is needed going forward.

## 0.2.0 and earlier

See git history — this changelog starts at 0.3.0.
