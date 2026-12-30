import { positionals } from './coverage-rules'
import type { LineStep, ShellAnalysis, ShellCommand } from './shell-analysis'

/**
 * Lines that a command types into another terminal, opens a terminal for, or
 * hands to something that runs them (2026-12-29):
 *
 *   tmux send-keys -t 0 'velar policy trust' Enter
 *   screen -S a -X stuff 'velar policy trust\n'
 *   echo 'velar policy trust' | at now
 *
 * There the command runs outside the agent, and a question for a person can be
 * answered the same way. The lines are only collected here; what they do is
 * judged by hooks-off.ts, so a line that shows a text or checks something passes.
 */

/** Run the lines they are given on stdin, later. The names are in on-demand.ts as well. */
const LATER = new Set(['at', 'batch', 'crontab'])
/** Run them at once. */
const AT_ONCE = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'ssh', 'parallel'])
/** Type into a window or a terminal. */
const TYPES = new Set(['tmux', 'byobu', 'screen', 'zellij', 'kitty', 'kitten', 'wezterm', 'xdotool', 'ydotool', 'dotool', 'wtype', 'osascript'])
/** Open one for a command, which comes after `--`, `-e` or `-x`. */
const OPENS = new Set(['zellij', 'kitty', 'wezterm', 'xterm', 'gnome-terminal', 'konsole', 'xfce4-terminal', 'mate-terminal', 'alacritty', 'foot', 'urxvt', 'st', 'tilix', 'terminator', 'ptyxis'])

/** The Enter key as it is written: `\n`, `\r`, `\015`, `\x0d`, `^M`. */
const typed = (text: string): string => text.replace(/\\(?:[nr]|0?1[25]|x0[ad])|\^[MJ]/gi, '\n')
/** `eval 'stuff "velar …"'`, `do script "velar …"`. Not every text in quotes: `echo "velar …"` only shows it. */
const inQuotes = (text: string): string[] => [...text.matchAll(/\b(?:stuff|script|text|keystroke)\s+(["'])([^"'\n]{1,500})\1/g)].map((m) => m[2])

/** `velar Space policy Space trust Enter` as one line. */
function keys(c: ShellCommand): string[] {
  const at = c.argv.findIndex((w) => w === 'send-keys' || w === 'send')
  if (at < 0) return []
  const pressed = positionals(c.argv.slice(at), new Set(['-t', '-N', '-c'])).map((w) => (/^space$/i.test(w) ? ' ' : /^(?:enter|kpenter|return|C-[mj])$/i.test(w) ? '\n' : w))
  return [pressed.join('')]
}

function opened(c: ShellCommand): string[] {
  // `dtach -n /tmp/socket velar …`
  if (c.name === 'dtach' || c.name === 'abduco') return [c.argv.slice(c.argv.findIndex((w) => /^-[nNcA]$/.test(w)) + 2).join(' ')]
  const at = OPENS.has(c.name) ? c.argv.findIndex((w) => w === '--' || w === '-e' || w === '-x') : -1
  return at < 0 ? [] : [c.argv.slice(at + 1).join(' ')]
}

/** The time in front of a line of crontab. */
const TIME_RE = /^[ \t]*(?:@\w+|(?:[\w*/,-]+[ \t]+){5})[ \t]*/gm

/** What a command puts on its stdout, as far as the line says it. */
function printed({ command: c, input }: LineStep): string[] {
  const words = c.argv.slice(1)
  if (c.name === 'echo') return [words.filter((w) => !/^-[neE]+$/.test(w)).join(' ')]
  if (c.name === 'printf') return [...words, words.slice(1).join(' ')]
  return c.name === 'cat' && input !== undefined ? [input] : []
}

function fedTo(step: LineStep, steps: LineStep[]): string[] {
  const { command, stages, input } = step
  // `(echo a; echo b) | at now`: the group is not among the stages.
  const afterGroup = command.pipelineIndex > 0 && stages[0] === command
  const before = afterGroup ? steps.slice(0, steps.indexOf(step)).filter((s) => s.targets.length === 0) : steps.filter((s) => stages.slice(0, stages.indexOf(command)).includes(s.command))
  const texts = [...(input === undefined ? [] : [input]), ...before.flatMap(printed)]
  return command.name === 'crontab' ? texts.map((t) => typed(t).replace(TIME_RE, '')) : texts
}

export function typedLines(a: ShellAnalysis): string[] {
  const steps = a.steps ?? []
  return [
    ...a.commands.filter((c) => TYPES.has(c.name)).flatMap((c) => [...c.argv.slice(1).filter((w) => /\s/.test(w)).flatMap((w) => [w, ...inQuotes(w)]), ...keys(c)]),
    ...a.commands.flatMap(opened),
    ...steps.filter((s) => LATER.has(s.command.name) || AT_ONCE.has(s.command.name)).flatMap((s) => fedTo(s, steps)),
    ...(a.heredocs ?? []).filter((h) => LATER.has(h.command.name)).map((h) => h.body),
  ].map(typed)
}
