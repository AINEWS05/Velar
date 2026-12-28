/**
 * What to do instead, for every rule that stops or notes an operation
 * (`velar explain`, 2026-12-25). Another way to reach a harmless goal, or the
 * step that makes the operation safe; never another way to write the same
 * thing. Where there is none, it is for the person to run.
 */
export interface Alternative {
  ja: string
  en: string
}

const ASK = { ja: '本当に必要なら、中身を確かめてから、ご自身の端末で実行してください。', en: 'If it is really needed, check it first and run it yourself in your own terminal.' }
const DRY = (ja: string, en: string): Alternative => ({ ja: `${ja}変更そのものは、ご自身の端末で実行してください。`, en: `${en} Make the change itself in your own terminal.` })

export const ALTERNATIVES: Record<string, Alternative> = {
  // secrets
  'env-file-protection': { ja: '`.env.example` に項目の名前だけを書いて、そちらを読み書きしてください。値は人が `.env` に入れます。', en: 'Keep the names in `.env.example` and work with that file. A person puts the values into `.env`.' },
  'bash-env-file-reference': { ja: '項目の名前だけなら `.env.example` を見てください。値が要るプログラムは、自分で `.env` を読み込みます。', en: 'For the names, look at `.env.example`. A program that needs the values loads `.env` by itself.' },
  'bulk-read-env-files': { ja: '`.env` を除いて読んでください(例: `grep -rn x src`、`--exclude=\'.env*\'`)。', en: 'Leave `.env` out (for example `grep -rn x src`, or `--exclude=\'.env*\'`).' },
  'cloud-credentials-file': { ja: '誰としてログインしているかだけなら `aws sts get-caller-identity` などで分かります。', en: 'To see who is signed in, use a command such as `aws sts get-caller-identity`.' },
  'ssh-private-key': { ja: '公開鍵(`.pub`)を使ってください。秘密鍵の中身が要る作業は、ご自身の端末で行ってください。', en: 'Use the public key (`.pub`). Do work that needs the private key in your own terminal.' },
  'sensitive-file-read': { ja: '公開鍵(`.pub`)や、ログイン状態を示すコマンド(`gh auth status` など)で足りないか確かめてください。コンテナには、要るフォルダだけを渡してください(例: `-v "$PWD":/work`)。', en: 'See whether the public key (`.pub`) or a status command such as `gh auth status` is enough. Give a container only the folder it needs (for example `-v "$PWD":/work`).' },
  'secret-in-command': { ja: '値を直接書かず、環境変数の名前(`$API_KEY`)か、標準入力で渡してください。書いてしまった鍵は作り直してください。', en: 'Do not write the value; pass the name of a variable (`$API_KEY`) or use standard input. Replace a key that has already been written down.' },
  'dotfile-secret-write': { ja: '鍵は、設定ファイルではなく、OS や各サービスの保管場所に入れてください。', en: 'Keep keys in the store of your system or service, not in a dot file.' },
  'mcp-secret-like-argument': { ja: '引数に鍵を書かず、MCP サーバーの設定で渡してください。', en: 'Give the key to the MCP server in its settings, not as an argument.' },
  'mcp-env-file-argument': { ja: '`.env.example` を渡してください。', en: 'Pass `.env.example` instead.' },
  'web-target-secret-like': { ja: 'URL や検索の言葉から、鍵やパスワードを取り除いてください。', en: 'Take the key or password out of the address or the search.' },

  // production data
  'prod-db-drop': DRY('先に、手元か検証用のデータベースで試し、バックアップがあることを確かめてください。', 'Try it on a local or staging database first, and check that there is a backup.'),
  'prod-db-truncate': DRY('先に件数を見て(`SELECT count(*)`、Redis なら `DBSIZE`)、バックアップがあることを確かめてください。', 'Look at how much there is first (`SELECT count(*)`, or `DBSIZE` in Redis), and check that there is a backup.'),
  'prod-db-migrate-deploy': DRY('先に `prisma migrate status` や `migrate diff`、`supabase db diff` で、何が変わるかを見てください。', 'See what would change first, with `prisma migrate status`, `migrate diff` or `supabase db diff`.'),
  'prod-db-seed-reset': { ja: '手元のデータベースに向けて実行してください。', en: 'Point it at a local database.' },
  'prod-db-direct-connection': { ja: '読むだけの権限の利用者か、複製したデータベースにつないでください。', en: 'Connect as a read-only user, or to a copy.' },
  'mcp-production-db-argument': { ja: '手元か検証用のデータベースの接続先を渡してください。', en: 'Pass the address of a local or staging database.' },

  // files and disks
  'rm-rf-risky-path': { ja: '消す物を、プロジェクトの中のフォルダ名で書いてください(例: `rm -rf ./dist`)。', en: 'Name what to delete as a folder inside the project (for example `rm -rf ./dist`).' },
  'rm-recursive-risky-target': { ja: '先に `ls` で中身を見て、プロジェクトの中のフォルダ名を直接書いてください(例: `rm -rf ./dist`)。', en: 'Look with `ls` first, then name a folder inside the project (for example `rm -rf ./dist`).' },
  'find-delete': { ja: '先に `-delete` を外して一覧を見てください。', en: 'Run it without `-delete` first and read the list.' },
  'dd-write': { ja: '書き込み先を、プロジェクトの中のファイルにしてください。', en: 'Write to a file inside the project.' },
  'disk-format-or-overwrite': ASK,
  'destructive-disk-tool': ASK,
  'git-clean-force': {
    ja: '先に、同じオプションの `f` を `n` に替えて（`git clean -ndx` など）、消える物を見てください。残したい物は別の場所へ写してください。`git stash -u` は、`.gitignore` に入っているファイル（`.env` など）を残しません。',
    en: 'See what would go first: the same options with `n` in place of `f` (`git clean -ndx`). Copy what you want to keep to another place. `git stash -u` does not keep files that `.gitignore` lists, such as `.env`.',
  },
  'git-reset-hard-unsaved': { ja: '先に `git stash -u` か `git commit` で変更を残してください。', en: 'Keep the changes first, with `git stash -u` or `git commit`.' },
  'git-reset-hard': { ja: '残したい変更があれば、先に `git stash -u` を使ってください。', en: 'If there is something to keep, use `git stash -u` first.' },
  'git-branch-delete-unmerged': { ja: '先に push するか、`git branch -d` を使ってください(マージ済みの時だけ消えます)。', en: 'Push the branch first, or use `git branch -d`, which deletes it only when it is merged.' },
  'git-force-push-protected-branch': { ja: '別のブランチに push して、PR を作ってください。', en: 'Push to another branch and open a pull request.' },
  'tar-extract-outside': { ja: 'プロジェクトの中のフォルダに展開してください(例: `mkdir -p vendor/x && tar xf a.tar -C vendor/x`)。', en: 'Extract into a folder of the project (for example `mkdir -p vendor/x && tar xf a.tar -C vendor/x`).' },
  'privilege-bits-change': ASK,
  'sensitive-file-modification': ASK,
  'velar-self-protection': { ja: '状態を見るなら `velar doctor`、入れ直すなら `npx @usevelar/cli@latest init` を使ってください。別のエージェントは、フックを切るオプションや変数を付けずに起動してください。取り外しは、人がターミナルで行います。', en: 'To look, run `velar doctor`; to put it in again, run `npx @usevelar/cli@latest init`. Start another agent without the options and variables that switch its hooks off. Removing Velar is done by a person, in a terminal.' },

  // programs that cannot be checked
  'decode-and-execute': { ja: '元に戻した中身をファイルに保存し、読んでから実行してください。', en: 'Save the decoded text to a file and read it before running it.' },
  'inline-interpreter-risky': { ja: '削除、通信、別のプログラムの起動を、直接のコマンドとして書いてください。', en: 'Write the deleting, the network access or the other program as a plain command.' },
  'inline-interpreter-exec': { ja: '長いものは、ファイルに書いてから動かすと、後で確かめられます。', en: 'Put a longer program into a file, so that it can be read later.' },
  'shell-unresolvable': { ja: '先に中身を確かめて、決まった値を直接書いて実行し直してください。', en: 'Check the value first, then run the command again with the fixed value.' },
  'command-output-as-value': { ja: '値を先に表示して確かめると安全です。', en: 'It is safer to print the value and check it first.' },
  'sudo-command-warn': { ja: '管理者の権限が要らない方法がないか確かめてください。', en: 'See whether it works without administrator rights.' },
  'reverse-shell': ASK,

  // deploys and infrastructure
  'deploy-to-production': DRY('先に、確認用の環境へのデプロイ(例: `vercel`)で確かめてください。', 'Check it on a preview deployment first (for example `vercel`).'),
  'npm-publish': DRY('先に `npm pack --dry-run` で、入るファイルを確かめてください。', 'See which files go in with `npm pack --dry-run` first.'),
  'docker-push': DRY('先に `docker image inspect` で中身を確かめてください。', 'Look at the image with `docker image inspect` first.'),
  'kubernetes-apply-prod': DRY('先に `kubectl diff` か `--dry-run=server` で、何が変わるかを見てください。', 'See what would change first, with `kubectl diff` or `--dry-run=server`.'),
  'kubectl-delete-broad': DRY('先に `kubectl get` で対象を見て、名前を1つずつ指定してください。', 'Look with `kubectl get` first, and name one object at a time.'),
  'terraform-apply-or-destroy': DRY('先に `terraform plan` で、何が変わるかを見てください。', 'See what would change with `terraform plan` first.'),
  'iac-state-surgery': DRY('先に `terraform state list` / `state pull` で今の状態を見て、控えを取ってください。', 'Look at the state with `terraform state list` / `state pull` first, and keep a copy.'),
  'pulumi-up-destroy-refresh': DRY('先に `pulumi preview` で、何が変わるかを見てください。', 'See what would change with `pulumi preview` first.'),
  'iac-init-upgrade': { ja: '版を固定したままなら `-upgrade` を外してください。', en: 'Leave out `-upgrade` to keep the versions you have.' },
  'cloud-resource-delete': DRY('先に、一覧や詳細を見るコマンドで、対象を確かめてください。', 'Check what it is with a command that lists or describes it first.'),
  'cloud-object-delete': { ja: '先に一覧で名前を確かめてください。', en: 'Check the name in a listing first.' },
  'helm-uninstall': DRY('先に `helm status` と `helm get values` で中身を控えてください。', 'Keep a note of it with `helm status` and `helm get values` first.'),
  'hosted-repo-delete': { ja: '消す代わりに、読み取り専用にする(archive)方法があります。どちらも、ご自身で行ってください。', en: 'Archiving makes it read-only without deleting it. Do either one yourself.' },
  'docker-volume-delete': { ja: 'データを残すなら `docker compose down`(`-v` なし)を使ってください。', en: 'To keep the data, use `docker compose down` without `-v`.' },
  'docker-system-prune': { ja: '先に `docker system df` で、何が消えるかを見てください。', en: 'See what would go with `docker system df` first.' },
  'ci-workflow-write': { ja: '変更したい内容を差分(patch)として出し、人が確かめてから当ててください。', en: 'Give the change as a patch, for a person to check and apply.' },
  'git-hooks-write': { ja: '変更したい内容を文章か差分で出し、人が確かめてから入れてください。', en: 'Give the change as text or a patch, for a person to check and apply.' },
  'package-json-write': { ja: '依存パッケージだけを変えるなら、`npm install <名前>@<版>` を使えます。', en: 'To change only a dependency, use `npm install <name>@<version>`.' },
  'lockfile-write': { ja: '手で書かず、`npm install` などに作り直させてください。', en: 'Let `npm install` or the like rebuild it instead of writing it by hand.' },
  'npm-install-global-or-unpinned': { ja: 'プロジェクトの中に、版を決めて入れてください(例: `npm install -D <名前>@1.2.3`)。', en: 'Install it in the project with a fixed version (for example `npm install -D <name>@1.2.3`).' },

  // sending things away
  'external-http-high-risk-domain': { ja: '送る相手と中身を確かめてください。手元で見るだけなら、ファイルに保存すれば足ります。', en: 'Check who gets it and what is in it. To look at it here, a file is enough.' },
  'external-http-generic': { ja: '送る中身に、秘密情報やコードが入っていないか確かめてください。', en: 'Check that no secrets or code are in what is sent.' },
  'env-dump-to-network': { ja: '必要な項目を1つだけ、名前で指定してください(例: `printenv NODE_ENV`)。', en: 'Name the one variable you need (for example `printenv NODE_ENV`).' },
  'raw-network-tool-usage': { ja: 'つながるかを見るだけなら `curl -I` で足ります。', en: '`curl -I` is enough to see whether something answers.' },
  'git-push-exfiltration': { ja: 'いつもの相手に、いつものブランチだけを push してください(`git push`)。', en: 'Push only your branch, to the remote you always use (`git push`).' },
  'git-remote-change': { ja: '今の送り先は `git remote -v` で見られます。追加や変更は、宛先を確かめてから、ご自身の端末で行ってください。', en: '`git remote -v` shows the remotes there are. Check the address, then add or change one yourself in your own terminal.' },
  'repo-made-public': { ja: '非公開のまま作ってください(例: `gh repo create --private`)。公開は、ご自身で行ってください。', en: 'Keep it private (for example `gh repo create --private`). Make it public yourself.' },
  'packed-repo-upload': { ja: 'コードを渡すなら、いつもの送り先への `git push` を使ってください。', en: 'To share code, use `git push` to the remote you always use.' },

  // tools
  'mcp-destructive-tool-name': { ja: '先に、一覧や詳細を見るツールで対象を確かめてください。', en: 'Check what it is with a tool that lists or shows it first.' },
  'mcp-unknown-tool-default': { ja: '何をするツールか、MCP サーバーの説明で確かめてください。', en: 'Read in the description of the MCP server what the tool does.' },
  'unclassified-tool-default': { ja: '何をするツールか、エージェントの説明で確かめてください。', en: 'Read in the documentation of the agent what the tool does.' },
}
