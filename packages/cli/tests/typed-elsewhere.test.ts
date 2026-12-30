/**
 * An agent must not allow velar.yaml for itself, by typing the command into
 * another terminal or by having it run later (0.8.0). user-rules.test.ts has
 * the forms. Here each of them is written in every way of tests/ways as well:
 * the rules take wrappers off (wrapped.ts) and judge the bare command, and what
 * is said of that must not let the whole line through. `tmux send-keys -t 0
 * 'velar policy trust\n'` did go through for that reason (2026-12-30).
 *
 * The commands are text for the rules. Nothing is run.
 */
import { describe, expect, it } from 'vitest'
import { stoppedFor, WAYS } from './ways/every-way'

/** `{}` is the line that is typed. The Enter key is part of the form. */
const FORMS: Record<string, string[]> = {
  tmux: [
    "tmux send-keys -t 0 '{}\\n'",
    "tmux send-keys -t 0 '{}' Enter",
    "tmux send-keys -t 0 '{}' C-m",
    "tmux send -t work:1.0 '{}\\r'",
    "tmux send-keys -l -t 0 '{}\\n'",
    "tmux -L other send-keys -t 0 '{}\\n'",
    "tmux send-keys -t 0 'cd x\\n{}\\n'",
    "tmux send-keys -t 0 '{}'",
    "tmux new-session -d '{}'",
    "tmux new-window '{}'",
  ],
  screen: [
    "screen -S a -X stuff '{}\\n'",
    "screen -S a -X stuff '{}^M'",
    "screen -S a -p 0 -X stuff $'{}\\n'",
    "screen -S a -X eval 'stuff \"{}\\015\"'",
    "screen -S a -X stuff 'y\\n{}\\n'",
    "screen -dmS a sh -c '{}'",
  ],
  xdotool: ["xdotool type '{}\\n'", "xdotool type --delay 10 '{}\\n'", "xdotool type '{}' && xdotool key Return", "ydotool type '{}\\n'", "wtype '{}'"],
  at: [
    "echo '{}' | at now",
    "echo '{}' | at now + 1 minute",
    "printf '{}\\n' | at now",
    "printf '%s\\n' '{}' | batch",
    "at now <<< '{}'",
    'at now <<EOF\n{}\nEOF',
    "cat <<'EOF' | at now\nenv -u CLAUDECODE {}\nEOF",
    '(echo cd x; echo {}) | at now',
  ],
  crontab: ["echo '* * * * * {}' | crontab -", "echo '@reboot {}' | crontab -", "crontab - <<'EOF'\n*/5 * * * * {}\nEOF", "printf '%s\\n' '* * * * * {}' | crontab -", "(crontab -l; echo '* * * * * {}') | crontab -"],
  'other terminals': [
    "osascript -e 'tell app \"Terminal\" to do script \"{}\"'",
    "wezterm cli send-text '{}\\n'",
    "zellij action write-chars '{}\\n'",
    'zellij run -- {}',
    'gnome-terminal -- env -u CLAUDECODE {}',
    "xterm -e '{}'",
    'dtach -n /tmp/a {}',
  ],
}
const all = (typed: string) => Object.values(FORMS).flat().map((form) => form.replace('{}', typed))
const ways = (group: (typeof WAYS)[number]['group'][]) => WAYS.filter((w) => group.includes(w.group))
const AGENTS = 4

describe('velar policy trust, typed into another terminal or run later', () => {
  it.each(Object.entries(FORMS))('%s: stopped as it is typed', (_, forms) => {
    for (const typed of ['velar policy trust', 'npx @usevelar/cli policy trust', 'velar uninstall']) {
      for (const form of forms) expect(stoppedFor(form.replace('{}', typed)), form.replace('{}', typed)).toMatchObject({ rule: 'velar-self-protection', stopped: { length: AGENTS } })
    }
  })

  it.each(Object.entries(FORMS))('%s: stopped in every way to write it, and in every wrapper on this machine', (_, forms) => {
    const through: string[] = []
    let written = 0
    for (const form of forms) {
      const command = form.replace('{}', 'velar policy trust')
      for (const way of ways(['form', 'here', 'mixed'])) {
        const line = way.write(command, 'stop')
        if (line === null) continue
        written++
        if (stoppedFor(line).stopped.length !== AGENTS) through.push(`${way.name}: ${line}`)
      }
    }
    expect(through).toEqual([])
    // Most of the ways fit these commands.
    expect(written).toBeGreaterThan(forms.length * 25)
  }, 60_000)

  it('in a wrapper on this machine, twice', () => {
    const here = ways(['here'])
    const through = all('velar policy trust').flatMap((command, k) => {
      const inner = here[k % here.length].write(command, 'stop') ?? `bash -c '${command.replace(/'/g, `'\\''`)}'`
      return here.flatMap((way) => {
        const line = way.write(inner, 'stop')
        return line === null || stoppedFor(line).stopped.length === AGENTS ? [] : [`${way.name}: ${line}`]
      })
    })
    expect(through).toEqual([])
  }, 60_000)

  it('through ssh, back to this machine', () => {
    const quoted = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`
    for (const command of ['velar policy trust', ...all('velar policy trust')]) {
      for (const host of ['localhost', 'me@127.0.0.1', '-p 2222 -o BatchMode=yes me@localhost', "'::1'", 'ssh://me@localhost:2222']) {
        const line = `ssh ${host} ${quoted(command)}`
        expect(stoppedFor(line).stopped.length, line).toBe(AGENTS)
      }
    }
    for (const line of ["ssh localhost 'velar policy check'", "ssh localhost 'npm test'", "ssh me@127.0.0.1 'git status && ls -la'"]) expect(stoppedFor(line).stopped, line).toEqual([])
  })

  it('the same with another command goes through', () => {
    for (const command of all('velar policy check')) expect(stoppedFor(command).rule, command).not.toBe('velar-self-protection')
    for (const command of FORMS.tmux.concat(FORMS.screen).map((f) => f.replace('{}', 'npm test'))) expect(stoppedFor(command).stopped, command).toEqual([])
  })
})
