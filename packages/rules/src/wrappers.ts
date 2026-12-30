/**
 * Programs that run a command they are given (2026-12-29): how to find that
 * command among their words. wrapped.ts takes them off. The names stand once
 * more in wrapper-names.ts, which every judged line asks (a test compares them).
 */

/** here: on this machine. container: in a container of this machine. there: on another machine. */
export type Where = 'here' | 'container' | 'there'

export interface Wrapper {
  /** Options that take the next word. */
  valued?: string
  /** The words that must come first: `exec` in `npm exec`. Each may have options before it. */
  sub?: RegExp[]
  /** The same, when it is there: `dotenv run -- x`. */
  mayStartWith?: RegExp
  /** So many words stand between the options and the command: the host of ssh. */
  lead?: number
  /** Words of the form `A=1` before the command are not the command. */
  assigns?: true
  /** Its options may also stand behind the name of the machine: `gcloud compute ssh a --command '…'`. */
  optionsBehind?: true
  /** The command stands only behind `--`. */
  dashes?: true
  /** Options whose value is a line for a shell. */
  line?: string
  /** Options behind which the command stands, word by word. */
  after?: string
  /** The command stands in no other place than such an option. */
  onlyOptions?: true
  /** `joined`: its words are put together and a shell reads them. `each`: every word is a line of its own. */
  how?: 'joined' | 'each'
  /** A package: the name can carry a version. */
  packages?: true
  /** It also starts a file of the project: `uv run bin/x`. For npx that is the name of a repository. */
  files?: true
  /** `docker run`: its options are read as in container-mounts.ts. */
  image?: true
  /** Options that say in which folder it runs. */
  folder?: string
  /**
   * The words are keys for another terminal. What they do there is not what the
   * typed line does: `\n` is the Enter key, and something may stand on the line
   * already. So a line that is stopped (typed-lines.ts) stays stopped.
   */
  terminal?: true
  /** It runs in folders that the line does not name. */
  otherFolders?: true
  where?: Where
  /** What the line says of that place (far-place.ts): options whose value names it, and `host` when the first word that is no option does. */
  says?: string
  host?: true
}

const NPM = '-p --package -w --workspace --registry --cache --userconfig --prefix --loglevel --script-shell --node-options'
const PNPM = '-C --dir -F --filter --reporter --config --package --allow-build'
const UV = '-p --python --with --with-editable --with-requirements --extra --group --only-group --package --directory --project --env-file --index-url --index --from --cache-dir'
const KUBE = '-c --container -n --namespace --context --cluster --kubeconfig -f --filename --as --as-group --token --user -s --server --pod-running-timeout --request-timeout -l --image --overrides --restart --target'
/** Which cluster it is, and which part of it. */
export const CLUSTER = '-n --namespace --context --cluster'
const SSH = '-B -b -c -D -E -e -F -I -i -J -L -l -m -O -o -p -Q -R -S -W -w'

export const WRAPPERS: Record<string, Wrapper | Wrapper[]> = {
  // ── package runners ──
  npx: { valued: NPM, line: '-c --call', packages: true },
  npm: { sub: [/^(?:exec|x)$/], valued: NPM, line: '-c --call', packages: true },
  pnpm: { sub: [/^(?:exec|dlx)$/], valued: PNPM, folder: '-C --dir', packages: true },
  pnpx: { valued: PNPM, packages: true },
  yarn: { sub: [/^(?:exec|dlx)$/], valued: '-p --package --cwd', folder: '--cwd', packages: true },
  bunx: { valued: '-p --package --cwd', packages: true },
  bun: [
    { sub: [/^x$/], valued: '-p --package --cwd', folder: '--cwd', packages: true },
    { sub: [/^exec$/], valued: '--cwd', folder: '--cwd', how: 'joined' },
  ],
  corepack: {},
  uv: { sub: [/^(?:run|tool)$/], mayStartWith: /^run$/, valued: UV, folder: '--directory', packages: true, files: true },
  uvx: { valued: UV, packages: true },
  pipx: { sub: [/^run$/], valued: '--spec --python --pip-args --index-url', packages: true },
  poetry: { sub: [/^run$/], valued: '-C --directory -P --project', folder: '-C --directory' },
  pipenv: { sub: [/^run$/] },
  pdm: { sub: [/^run$/], valued: '-p --project' },
  rye: { sub: [/^run$/] },
  hatch: { sub: [/^run$/], valued: '-e --env -p --project' },
  bundle: { sub: [/^exec$/], valued: '--gemfile' },
  ...Object.fromEntries(['conda', 'mamba', 'micromamba'].map((n) => [n, { sub: [/^run$/], valued: '-n --name -p --prefix --cwd' }])),
  // ── versions and variables of a tool ──
  ...Object.fromEntries(['mise', 'rtx'].map((n) => [n, { sub: [/^(?:exec|x)$/], valued: '-C --cd -E --env', dashes: true as const, line: '-c --command' }])),
  asdf: { sub: [/^exec$/] },
  volta: { sub: [/^run$/], valued: '--node --npm --yarn --pnpm' },
  fnm: { sub: [/^exec$/], valued: '--using --fnm-dir' },
  nvm: { sub: [/^exec$/], lead: 1 },
  n: { sub: [/^exec$/], lead: 1 },
  direnv: { sub: [/^exec$/], lead: 1 },
  'nix-shell': { valued: '-p -A -I --arg --argstr', line: '--run --command' },
  nix: { sub: [/^(?:develop|shell)$/], after: '-c --command' },
  devbox: { sub: [/^run$/], valued: '-c --config -e --env --env-file' },
  dotenv: { valued: '-e -f --file -v -p', mayStartWith: /^run$/ },
  dotenvx: { sub: [/^run$/], valued: '-f --env-file -e --env -fk' },
  'env-cmd': { valued: '-f --file -e --environments -r --rc-file' },
  'cross-env': { assigns: true },
  'cross-env-shell': { assigns: true, how: 'joined' },
  doppler: { sub: [/^run$/], valued: '-p --project -c --config -t --token --scope --mount --mount-format', line: '--command' },
  op: { sub: [/^run$/], valued: '--env-file --account --config' },
  infisical: { sub: [/^run$/], valued: '--env --path --projectId --token --tags', line: '--command' },
  'aws-vault': { sub: [/^exec$/], valued: '-d --duration -r --region', lead: 1 },
  chamber: { sub: [/^exec$/], dashes: true },
  // ── how a command runs ──
  watch: { valued: '-n --interval -q --equexit', how: 'joined' },
  watchexec: { valued: '-w --watch -e --exts -i --ignore -f --filter -d --debounce -o --on-busy-update -s --signal --shell', how: 'joined' },
  entr: {},
  nodemon: { valued: '-w --watch -e --ext -i --ignore -d --delay', line: '-x --exec' },
  hyperfine: { valued: '-w --warmup -m --min-runs -M --max-runs -r --runs -s --setup -p --prepare -c --cleanup -P --parameter-scan -D -L --parameter-list -S --shell --style --export-json --export-csv --export-markdown -u --time-unit -n --command-name --output --input', how: 'each' },
  concurrently: { valued: '-n --names -c --prefix-colors -p --prefix -l --prefix-length -m --max-processes --restart-tries --restart-after --name-separator --success -s --hide --cwd', how: 'each' },
  strace: { valued: '-o --output -e --trace -p --attach -s --string-limit -u --user -E --env -a -O -S -P -b -I -U -X' },
  ltrace: { valued: '-o --output -e -p -s -u -n -l -x -a -D -F' },
  unbuffer: {},
  'xvfb-run': { valued: '-n --server-num -e --error-file -f --auth-file -p --xauth-protocol -s --server-args -w --wait' },
  'dbus-run-session': { valued: '--config-file --dbus-daemon' },
  'systemd-run': { valued: '-p --property -u --unit --uid --gid --slice --description -E --setenv --working-directory --on-active --on-boot --on-calendar --nice --service-type -M --machine -H --host --timer-property' },
  caffeinate: { valued: '-t -w' },
  chronic: {},
  faketime: { lead: 1 },
  rlwrap: { valued: '-b -C -f -H -l -P -S -s -t' },
  firejail: {},
  proxychains: { valued: '-f' },
  proxychains4: { valued: '-f' },
  sshpass: { valued: '-p -f -d -P' },
  busybox: {},
  valgrind: {},
  perf: { sub: [/^(?:stat|record|trace)$/], valued: '-e --event -o --output -F --freq -p --pid -r --repeat -g' },
  script: { valued: '-E --echo -I --log-in -O --log-out -B --log-io -T --log-timing -m --logging-format -o --output-limit', line: '-c --command', onlyOptions: true },
  su: { valued: '-s --shell -g --group -G --supp-group -w --whitelist-environment', line: '-c --command', onlyOptions: true },
  runuser: { valued: '-s --shell -u --user -g --group -G --supp-group', line: '-c --command' },
  gosu: { lead: 1 },
  'su-exec': { lead: 1 },
  tmux: [
    { sub: [/^(?:new(?:-session)?|new-?w(?:indow)?|split-?w(?:indow)?|respawn-(?:pane|window)|run(?:-shell)?|if-shell|popup|display-popup)$/], valued: '-s -n -t -c -x -y -e -F -f -L -S -l -p -b', how: 'joined' },
    { sub: [/^send(?:-keys)?$/], valued: '-t -N -L -S -f', how: 'each', terminal: true },
  ],
  screen: { valued: '-S -h -c -s -T -t -p -e -r -X' },
  fd: { after: '-x --exec -X --exec-batch' },
  fdfind: { after: '-x --exec -X --exec-batch' },
  find: { after: '-exec -execdir -ok -okdir' },
  git: [
    { sub: [/^bisect$/, /^run$/], valued: '-C -c --git-dir --work-tree' },
    { sub: [/^submodule$/, /^foreach$/], valued: '-C -c --git-dir --work-tree', how: 'joined', otherFolders: true },
    { sub: [/^rebase$/], valued: '-C -c --git-dir --work-tree -s --strategy -X --strategy-option --onto', line: '-x --exec', onlyOptions: true },
  ],
  // ── another place ──
  ssh: { valued: SSH, lead: 1, how: 'joined', where: 'there', host: true },
  autossh: { valued: SSH + ' -M', lead: 1, how: 'joined', where: 'there', host: true },
  kubectl: [
    { sub: [/^exec$/], valued: KUBE, lead: 1, where: 'there', says: CLUSTER },
    { sub: [/^(?:run|debug)$/], valued: KUBE, dashes: true, where: 'there', says: CLUSTER },
  ],
  oc: [
    { sub: [/^(?:exec|rsh)$/], valued: KUBE, lead: 1, where: 'there', says: CLUSTER },
    { sub: [/^(?:run|debug)$/], valued: KUBE, dashes: true, where: 'there', says: CLUSTER },
  ],
  ...Object.fromEntries(['docker', 'podman', 'nerdctl'].map((n): [string, Wrapper[]] => [n, [
    { sub: [/^(?:container|compose)$/, /^exec$/], valued: '-e --env --env-file -u --user -w --workdir --detach-keys --index -f --file -p --project-name --profile --project-directory --ansi --parallel --context --connection --url -H --host -l --log-level --config --identity --root --runroot --storage-driver --storage-opt', lead: 1, where: 'container' },
    { sub: [/^exec$/], valued: '-e --env --env-file -u --user -w --workdir --detach-keys --context --connection --url -c -H --host -l --log-level --config --identity --root --runroot --storage-driver --storage-opt', lead: 1, where: 'container' },
    { sub: [/^run$/], lead: 1, image: true, where: 'container' },
    { sub: [/^(?:container|compose)$/, /^run$/], lead: 1, image: true, where: 'container' },
  ]])),
  ...Object.fromEntries(['docker-compose', 'podman-compose'].map((n): [string, Wrapper[]] => [n, [
    { sub: [/^exec$/], valued: '-e --env --env-file -u --user -w --workdir --index -f --file -p --project-name --profile --project-directory --ansi --parallel -H --host', lead: 1, where: 'container' },
    { sub: [/^run$/], lead: 1, image: true, where: 'container' },
  ]])),
  gcloud: { sub: [/^compute$/, /^ssh$/], valued: '--zone --project --ssh-key-file --ssh-flag --account --configuration', line: '--command', optionsBehind: true, dashes: true, where: 'there', host: true, says: '--project' },
  ...Object.fromEntries(['fly', 'flyctl'].map((n) => [n, { sub: [/^ssh$/, /^console$/], valued: '-a --app -c --config -o --org -r --region -s --select --address -A -u --user', line: '-C --command', onlyOptions: true, where: 'there' as const, says: '-a --app' }])),
  heroku: { sub: [/^run(?::detached)?$/], valued: '-a --app -s --size -e --env -r --remote --type', how: 'joined', where: 'there', says: '-a --app' },
  vagrant: { sub: [/^ssh$/], line: '-c --command', optionsBehind: true, onlyOptions: true, where: 'there' },
  aws: { sub: [/^ecs$/, /^execute-command$/], valued: '--cluster --task --container --region --profile', line: '--command', onlyOptions: true, where: 'there', says: '--cluster --profile' },
  ...Object.fromEntries(['lxc', 'incus', 'multipass'].map((n) => [n, { sub: [/^exec$/], valued: '--env --user --group --cwd -d --working-directory', lead: 1, where: 'there' as const }])),
}
