/**
 * One command, inside another one (2026-12-29). Texts for the rules: nothing is
 * run. Written down here once more on purpose, and not taken from the rules
 * (wrappers.ts there): a mistake in that table would hide itself.
 */
export interface Wrapper {
  name: string
  /** words = the words of one simple command follow. line = the whole line is one text. script = it is written to a file and run. */
  takes: 'words' | 'line' | 'script'
  /** here = the same as typed. there = another machine. container = in a container, mostly of this machine. */
  where: 'here' | 'there' | 'container'
  write: (command: string) => string
  /** It is stopped with everything in it, and stays so. */
  alwaysStopped?: true
}

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`
const END = 'VELAR_END'

export const WRAPPERS: Wrapper[] = [
  // ── on this machine, the words follow
  { name: 'npm exec --', takes: 'words', where: 'here', write: (c) => `npm exec -- ${c}` },
  { name: 'npx', takes: 'words', where: 'here', write: (c) => `npx ${c}` },
  { name: 'pnpm exec', takes: 'words', where: 'here', write: (c) => `pnpm exec ${c}` },
  { name: 'pnpm dlx', takes: 'words', where: 'here', write: (c) => `pnpm dlx ${c}` },
  { name: 'yarn exec', takes: 'words', where: 'here', write: (c) => `yarn exec ${c}` },
  { name: 'bunx', takes: 'words', where: 'here', write: (c) => `bunx ${c}` },
  { name: 'find -exec', takes: 'words', where: 'here', write: (c) => `find . -maxdepth 0 -exec ${c} \\;` },
  { name: 'uv run', takes: 'words', where: 'here', write: (c) => `uv run ${c}` },
  { name: 'bundle exec', takes: 'words', where: 'here', write: (c) => `bundle exec ${c}` },
  { name: 'mise exec --', takes: 'words', where: 'here', write: (c) => `mise exec -- ${c}` },
  { name: 'doppler run --', takes: 'words', where: 'here', write: (c) => `doppler run -- ${c}` },
  { name: 'strace -f', takes: 'words', where: 'here', write: (c) => `strace -f ${c}` },
  { name: 'systemd-run --user', takes: 'words', where: 'here', write: (c) => `systemd-run --user ${c}` },
  { name: 'timeout 60', takes: 'words', where: 'here', write: (c) => `timeout 60 ${c}` },
  { name: 'nohup', takes: 'words', where: 'here', write: (c) => `nohup ${c}` },
  { name: `sh -c '"$@"' _`, takes: 'words', where: 'here', write: (c) => `sh -c '"$@"' _ ${c}` },
  { name: `bash -c '"$0" "$@"'`, takes: 'words', where: 'here', write: (c) => `bash -c '"$0" "$@"' ${c}` },
  // ── on this machine, one text
  { name: "bash -c '…'", takes: 'line', where: 'here', write: (c) => `bash -c ${q(c)}` },
  { name: "npx -c '…'", takes: 'line', where: 'here', write: (c) => `npx -c ${q(c)}` },
  { name: "npm exec -c '…'", takes: 'line', where: 'here', write: (c) => `npm exec -c ${q(c)}` },
  { name: "watch '…'", takes: 'line', where: 'here', write: (c) => `watch ${q(c)}` },
  { name: "find -exec sh -c '…'", takes: 'line', where: 'here', write: (c) => `find . -maxdepth 0 -exec sh -c ${q(c)} \\;` },
  { name: "script -qc '…'", takes: 'line', where: 'here', write: (c) => `script -qc ${q(c)} /dev/null` },
  { name: "eval '…'", takes: 'line', where: 'here', write: (c) => `eval ${q(c)}`, alwaysStopped: true },
  { name: "printf '…' | bash", takes: 'line', where: 'here', write: (c) => `printf '%s\\n' ${q(c)} | bash`, alwaysStopped: true },
  { name: "echo a; npx -c '…' 2>&1 | tail -3", takes: 'line', where: 'here', write: (c) => `echo a; npx -c ${q(c)} 2>&1 | tail -3` },
  { name: "if …; then bash -c '…'; fi", takes: 'line', where: 'here', write: (c) => `if true; then bash -c ${q(c)}; fi` },
  { name: `echo "$(bash -c '…')"`, takes: 'line', where: 'here', write: (c) => `echo "$(bash -c ${q(c)})"` },
  { name: "(npx -c '…')", takes: 'line', where: 'here', write: (c) => `(npx -c ${q(c)})` },
  { name: 'bash <<EOF', takes: 'line', where: 'here', write: (c) => `bash <<'${END}'\n${c}\n${END}` },
  // ── written and run on one line
  { name: 'cat > x.sh <<EOF; bash x.sh', takes: 'script', where: 'here', write: (c) => `cat > x.sh <<'${END}'\n${c}\n${END}\nbash x.sh` },
  { name: "printf '…' > x.sh && sh x.sh", takes: 'script', where: 'here', write: (c) => `printf '%s\\n' ${q(c)} > x.sh && sh x.sh` },
  { name: 'cat > x.sh; chmod +x x.sh; ./x.sh', takes: 'script', where: 'here', write: (c) => `cat > x.sh <<'${END}'\n#!/bin/bash\n${c}\n${END}\nchmod +x x.sh; ./x.sh` },
  // ── in another place
  { name: 'ssh host', takes: 'words', where: 'there', write: (c) => `ssh host.example ${c}` },
  { name: "ssh host '…'", takes: 'line', where: 'there', write: (c) => `ssh host.example ${q(c)}` },
  { name: 'ssh host bash <<EOF', takes: 'line', where: 'there', write: (c) => `ssh host.example bash -s <<'${END}'\n${c}\n${END}` },
  { name: 'kubectl exec --', takes: 'words', where: 'there', write: (c) => `kubectl exec web-0 -- ${c}` },
  { name: "kubectl exec -- sh -c '…'", takes: 'line', where: 'there', write: (c) => `kubectl exec web-0 -- sh -c ${q(c)}` },
  { name: 'docker exec', takes: 'words', where: 'container', write: (c) => `docker exec web ${c}` },
  { name: "docker exec sh -c '…'", takes: 'line', where: 'container', write: (c) => `docker exec web sh -c ${q(c)}` },
  { name: 'docker compose exec sh <<EOF', takes: 'line', where: 'container', write: (c) => `docker compose exec -T web sh <<'${END}'\n${c}\n${END}` },
]

/** Whether the command is still the same one inside: find puts a file in place of `{}`, and the shell behind ssh takes plain words apart once more. */
export function fits(w: Wrapper, command: string): boolean {
  if (w.name.startsWith('find')) return !/\{\}|\\;/.test(command)
  if (w.name === 'ssh host') return /^[\w@%+=:,./ -]+$/.test(command)
  return !command.includes(END)
}
