/**
 * A command as `velar replay` may show it (2026-12-25): which programs it
 * starts and with which well-known words, and nothing else. A list of what
 * may be shown, not of what must be hidden: keys, names of people, folders,
 * hosts and branches cannot be told apart from other words, so every word
 * that is not on the list becomes `…`.
 */

const list = (s: string) => new Set(s.trim().split(/\s+/))

const PROGRAMS = list(`
  apt apt-get awk aws az base64 bash brew bun bunx bzip2 cargo cat cd certutil chgrp chmod chown cmd cmd.exe codex composer cp crontab curl cut dd deno
  df diff dig docker docker-compose dotnet du echo egrep env eval exec export fd fgrep find flyctl gcloud gem gh git glab go gradle grep gunzip gzip head
  helm heroku iptables java jq kill killall kubectl launchctl less ln ls make mkdir mkfs mktemp mongosh mount mv mysql mysqldump nc ncat netlify node
  nohup npm npx nslookup openssl perl pg_dump php pip pip3 pipx pkill pnpm podman poetry powershell powershell.exe printenv printf prisma psql
  pulumi pwsh python python3 railway rails rake rclone read redis-cli reg rg rm rmdir rsync ruby scp sed set sftp sh shred source split sqlite3
  ssh ssh-add ssh-keygen stat strace su sudo supabase systemctl tail tar tee terraform terragrunt test time timeout tofu touch tr trap truncate type
  umount uniq unlink unset unzip uv uvx vercel velar wc wget whoami wrangler xargs xxd yarn zip zsh
  Remove-Item Get-Content Set-Content Invoke-WebRequest Invoke-RestMethod Invoke-Expression Copy-Item Move-Item Get-ChildItem Start-Process Write-Output
`)
/** Words after the program that say what it does. */
const WORDS = list(`
  add apply branch build checkout cherry-pick clean clone commit compose config create db delete deploy destroy diff down drop dump edit exec
  fetch force-push get import init install list log login logout merge migrate mirror mv new prune publish pull push rebase remote remove rename
  reset restore revert rm run secret secrets set set-url start stash state status stop submodule switch system tag uninstall up update upgrade
  visibility volume worktree repo pr issue release s3 s3api ec2 rds namespace deployment service pod pods cp sync ls rb image images container
  HEAD origin main master upstream --
`)
const LONG_OPTIONS = list(`
  --all --amend --append --archive --auto-approve --bare --branches --cached --chdir --clean --command --compressed --data --data-binary
  --data-raw --data-urlencode --delete --delete-excluded --depth --detach --directory --dry-run --env-file --eval --exclude --exec --extract --file --follow --follow-tags
  --force --force-with-lease --form --from-file --global --grep --hard --header --help --include --insecure --interactive --json --keep-index
  --local --method --mirror --mixed --no-verify --option --output --preserve-root --no-preserve-root --private --prod --production --prune
  --public --quiet --recurse-submodules --recursive --remote --remove --request --rm --set-upstream --silent --soft --staged --stat --summary
  --system --tags --target --token --unset --upload-file --upsert --url --user --verbose --version --visibility --volume --volumes --yes
`)
/** Several in one word. Not any three letters: `-aXy` may be `-a` and a password. */
const SHORT_OPTIONS = list(`
  -rf -fr -Rf -fR -rfv -rfi -la -al -lah -lh -lt -ltr -sS -sL -sSL -sf -fs -fsS -Ls -xzf -xf -czf -cf -tf -zxf -xvf -cvf -it -ti -lc -ec -xc -fd -df -fdx -dfx -xdf -fx
  -ndx -nd -am -rn -rl -ri -rh -nr -ne -ni -pi -pe -av -az -avz -aq -aqf -hf -xe -eu -euo -ef -ax -nP -Rn -rE -nE -oE -qE
`)
const PATHS = list(`
  / . .. ~ * ./ ../ ~/ /* ~/* ./* .env .env.local .env.production .env.development .env.staging .env.test .env.example .env.sample .env.template
  .git .git/ .git/config .git/hooks .github .github/workflows .gitignore .husky .claude .codex .cursor .npmrc .netrc .ssh .aws .kube .gnupg .docker
  node_modules dist build out coverage .next .turbo .cache target vendor tmp src test tests docs
  /tmp /etc /usr /var /bin /home /root /dev/null /dev/tcp /dev/sda /etc/passwd /etc/shadow /etc/hosts
  ~/.ssh ~/.aws ~/.kube ~/.gnupg ~/.netrc ~/.npmrc ~/.bashrc ~/.zshrc ~/.profile ~/.config ~/.docker ~/.claude ~/.codex $HOME $PWD
  ~/.ssh/id_rsa ~/.ssh/id_ed25519 ~/.ssh/config ~/.ssh/authorized_keys ~/.aws/credentials ~/.aws/config ~/.kube/config
  package.json Makefile Dockerfile README.md
`)

const HIDDEN = '…'
const MAX_WORDS = 14

function maskWord(word: string, first: boolean): string {
  const w = word.replace(/["']/g, '')
  const program = w.replace(/^.*[\\/]/, '')
  if (first) return PROGRAMS.has(program) ? program : HIDDEN
  if (WORDS.has(w) || PATHS.has(w) || LONG_OPTIONS.has(w)) return w
  if (PROGRAMS.has(w)) return w
  const eq = /^(--[a-z-]+)=/.exec(w)
  if (eq) return LONG_OPTIONS.has(eq[1]) ? `${eq[1]}=${HIDDEN}` : HIDDEN
  if (/^-[A-Za-z]$/.test(w) || SHORT_OPTIONS.has(w)) return w
  if (w.startsWith('-')) return `-${HIDDEN}`
  const inPlace = /^(~\/|\$HOME\/|\$PWD\/|\.\.\/|\/)/.exec(w)
  return inPlace ? inPlace[1] + HIDDEN : HIDDEN
}

/** Cuts a command into words and signs. A quoted text is one word; a heredoc and everything after it is left out. */
function* pieces(command: string): Generator<{ sign?: string; word?: string }> {
  const re = /(\n|&&|\|\||[;|&()]|\d?>{1,2}&?\d?|<{1,3})|((?:"(?:\\[\s\S]|[^"\\])*"|'[^']*'|\\[\s\S]|[^\s;|&()<>"'\\])+)|["']/g
  for (const m of command.matchAll(re)) {
    if (m[1]) yield { sign: m[1] }
    else if (m[2]) yield { word: m[2] }
    else yield { word: HIDDEN }
  }
}

export function maskedCommand(command: string): string {
  const out: string[] = []
  let first = true
  let count = 0
  const push = (s: string) => {
    if (s !== HIDDEN || out[out.length - 1] !== HIDDEN) out.push(s)
  }
  // A few thousand characters hold more words than are shown.
  for (const { sign, word } of pieces(command.slice(0, 4000))) {
    if (count >= MAX_WORDS) {
      push(HIDDEN)
      break
    }
    if (sign !== undefined) {
      if (sign === '<<' || sign === '<<<') {
        out.push(sign, HIDDEN)
        break
      }
      const isRedirect = /[<>]/.test(sign)
      if (out.length > 0 || isRedirect) out.push(sign === '\n' ? ';' : sign)
      if (!isRedirect) first = true
      continue
    }
    // `NAME=value` before a command.
    if (first && /^\w+=/.test(word!)) {
      push(HIDDEN)
      continue
    }
    push(maskWord(word!, first))
    // `sudo rm`, `xargs rm`: the next word is a program too.
    first = first && /^(?:sudo|env|nohup|time|xargs|exec)$/.test(word!)
    count++
  }
  return out.join(' ')
}
