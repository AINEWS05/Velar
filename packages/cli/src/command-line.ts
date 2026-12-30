import { asksForHelp, parseFlag } from './argv'
import { chooseLanguage } from './language'

/**
 * What a command is given, read before the command is loaded (2026-12-28).
 *
 * Up to 0.6.0 a command looked only for the options it knew. `velar uninstall
 * --help` removed Velar, `velar init --help` installed it, and a mistyped
 * option was passed over in silence. Now:
 *   - `--help` and `-h` show the help of the command, wherever they stand,
 *   - an option that the command does not have, an option without its value and
 *     a word too many end it with exit 1.
 * In both cases the command itself is not started.
 *
 * Two commands take what belongs to another program: `velar explain <command>`
 * and `velar run claude …`. The hooks are started by agents and are not read
 * here: ending one because of an option would let the operation through.
 */
const HELP: Array<[command: string, lines: string[]]> = [
  ['init', [
    '  velar init                     Install the hook for each agent found on this computer (Claude Code, Codex CLI, Copilot CLI, Grok Build) and self-test (no browser, no network, no questions)',
    '                                    --target claude-code|codex|copilot|grok  only that one',
    '                                    --lang ja|en      language of the reasons for stopped operations (all agents)',
    '                                    --summary on|off  one to three lines at the end of a reply: what was stopped and hidden (this project; default on)',
    '                                    --token/--org-id  save a token for the dashboard as well (CI/scripted use; --api-url for another server)',
    '                                    --manual          changes nothing (older scripts have it)',
    '  velar init --target cursor     Install Velar into .cursor/hooks.json, for Grok Build Agents Window, formerly Cursor (--scope project|user, default project)',
  ]],
  ['login', [
    '  velar login                    Connect this machine to your Velar account (opens a browser; no copy-paste)',
    '                                    --device-name <text>  label it in the dashboard (the name of this computer is not sent)',
    '                                    --token/--org-id  skip the browser (CI/scripted use)',
    '                                    --manual          paste the token in via interactive prompts',
    '                                    --api-url <url>   another server',
  ]],
  ['doctor', ['  velar doctor                   One line for each agent (installed? in effect? version, when it last ran), then the checks behind them']],
  ['test', ['  velar test                     Prove the hook actually allows safe ops and blocks dangerous ones (--target copilot|grok: in the form of that agent)']],
  ['replay', [
    '  velar replay [--days 30]       Judge your past conversations with today\'s rules (Claude Code, Codex; nothing is sent or written)',
    '                                    --summary         numbers only',
  ]],
  ['demo', ['  velar demo                     Show what is stopped and what is not, in a throw-away folder (nothing is run)']],
  ['coverage', ['  velar coverage [--days 7]      Which past operations Velar did not see, and what came after a stop (Claude Code, Codex; --json)']],
  ['report', [
    '  velar report [--days 30]       One page (HTML and Markdown) for whoever ordered the work: what was seen, stopped and not seen (nothing is sent)',
    '                                    --from 2026-12-01 --to 2026-12-31 / --lang ja|en / --out <folder>',
    '                                    --check <number>  is the record with the check number of an earlier report still there?',
  ]],
  ['explain', ['  velar explain "<command>"      Which rule a command meets, why, and what to do instead (nothing is run; --json)']],
  ['policy', [
    '  velar policy check             Read velar.yaml, the rules and exceptions of this project: mistakes, what has ended, lines without effect',
    '  velar policy trust             Put its exceptions into effect, once for each change of the file (typed by a person in a terminal, not by an agent)',
  ]],
  ['uninstall', [
    '  velar uninstall                Remove everything `velar init` added to this project (run by a person, not by an agent)',
    '  velar uninstall --target copilot|grok   Remove only the hook of that agent',
    '  velar uninstall --target cursor --scope user   Remove Velar from ~/.cursor/hooks.json',
  ]],
  ['verify', [
    '  velar verify --target cursor   Prove the installed Cursor hooks deny what they should (--scope, --live)',
    '  velar verify --target claude-code|codex   Run the GuardFall evasion corpus + safe commands through the installed hook',
  ]],
  ['debug', ['  velar debug cursor on|show|off Temporarily record the SHAPE (key names/types only) of Cursor hook inputs (on: --minutes <number>)']],
  ['run', ['  velar run claude [...]         Launch Claude Code with Velar enabled; what follows is given to Claude Code']],
  ['codex-init', [
    '  velar codex-init               The same as velar init --target codex (--lang ja|en, --summary on|off)',
    '  velar codex-init --emit-policy [--profile safe|dev] [--out <file>]  Write Codex rules generated from Velar rules and show the proposed config.toml (writes no Codex config)',
  ]],
  ['statusline', [
    '  velar statusline install       Show a live "🛡 Velar monitoring" segment in Claude Code\'s status line',
    '                                    --force  overwrite an existing non-Velar statusLine',
    '  velar statusline               (internal) Invoked by Claude Code to draw it',
  ]],
  ['version', ['  velar version                  The version, and nothing else (also --version and -v)']],
  ['hook', [
    '  velar hook pre-tool-use        (internal) Invoked by Claude Code, Copilot CLI and Grok Build before a tool call',
    '  velar hook post-tool-use       (internal) Invoked by Claude Code, Copilot CLI and Grok Build after a command (hides keys and passwords in its output from the model)',
    '  velar hook session-end         (internal) Invoked by Claude Code at the end of a session (says how many operations were not seen)',
    '  velar hook turn-end            (internal) Invoked by Claude Code, Copilot CLI and Grok Build at the end of a reply (says what was stopped and hidden)',
    '  velar hook codex-turn-end      (internal) Invoked by Codex CLI at the end of a reply',
    '  velar hook codex-pre-tool-use  (internal) Invoked by Codex CLI as a PreToolUse hook',
    '  velar hook codex-post-tool-use (internal) Invoked by Codex CLI after a command (hides keys and passwords in its output from the model)',
    '  velar hook cursor <event>      (internal) Invoked by Cursor hooks.json',
  ]],
]

export const COMMANDS = HELP.map(([command]) => command)
export const USAGE = ['Usage:', ...HELP.flatMap(([, lines]) => lines), '', '  --help or -h after a command shows its help and changes nothing.'].join('\n')

const helpOf = (command: string): string => ['Usage:', ...(HELP.find(([c]) => c === command)?.[1] ?? [])].join('\n')

interface Form {
  /** Options that take the next word. */
  valued?: string[]
  plain?: string[]
  /** Words after the command that belong to it: `cursor on`. */
  words?: number
}

/** What the command takes. Depends on `--target`: an option that means nothing there is no option of it. null = nothing to check here. */
export function formOf(argv: string[]): Form | null {
  const [command, sub, third] = argv
  const target = parseFlag(argv, 'target')
  switch (command) {
    case 'init':
      if (target === 'cursor') return { valued: ['--target', '--scope', '--lang'] }
      if (target === 'codex' || target === 'copilot' || target === 'grok') return { valued: ['--target', '--lang', '--summary'] }
      return { valued: ['--target', '--lang', '--summary', '--token', '--org-id', '--api-url'], plain: ['--manual'] }
    case 'codex-init':
      return argv.includes('--emit-policy') ? { valued: ['--profile', '--out'], plain: ['--emit-policy'] } : { valued: ['--lang', '--summary'] }
    case 'uninstall':
      return { valued: target === 'cursor' ? ['--target', '--scope'] : ['--target'] }
    case 'login':
      return { valued: ['--token', '--org-id', '--api-url', '--device-name'], plain: ['--manual'] }
    case 'test':
      return { valued: ['--target'] }
    case 'verify':
      return { valued: ['--target', '--scope'], plain: ['--live'] }
    case 'replay':
      return { valued: ['--days'], plain: ['--summary'] }
    case 'coverage':
      return { valued: ['--days'], plain: ['--json'] }
    case 'report':
      return { valued: ['--days', '--from', '--to', '--lang', '--out', '--check'] }
    case 'doctor':
    case 'demo':
    case 'version':
      return {}
    case 'policy':
      return sub === 'check' || sub === 'trust' ? { words: 1 } : null
    case 'debug':
      return sub === 'cursor' ? { valued: third === 'on' ? ['--minutes'] : [], words: 2 } : null
    case 'statusline':
      return sub === 'install' ? { plain: ['--force'], words: 1 } : {}
    default:
      return null
  }
}

type Problem = { kind: 'unknown' | 'no-value'; option: string } | { kind: 'word' }

function problemOf(argv: string[]): Problem | null {
  // What follows is the command to be judged. No command begins with `-`.
  if (argv[0] === 'explain') return argv[1]?.startsWith('-') && argv[1] !== '--json' ? { kind: 'unknown', option: shown(argv[1]) } : null
  const form = formOf(argv)
  if (!form) return null
  for (let k = 1 + (form.words ?? 0); k < argv.length; k++) {
    const w = argv[k]
    if (!w.startsWith('-')) return { kind: 'word' }
    const name = w.split('=')[0]
    if (form.valued?.includes(name)) {
      if (w !== name) continue
      // An empty value is left to the command: a variable that is not set in CI.
      const value = argv[++k]
      if (value === undefined || value.startsWith('--')) return { kind: 'no-value', option: name }
    } else if (!form.plain?.includes(w)) return { kind: 'unknown', option: shown(w) }
  }
  return null
}

/** The name alone. What stands behind it, and a word that belongs nowhere, can be a token. */
const shown = (w: string): string => (w.startsWith('--') ? w.split('=')[0].replace(/[^\w-]/g, '').slice(0, 30) : w.slice(0, 2))

function sentence(command: string, p: Problem): string {
  const ja = chooseLanguage().language === 'ja'
  const nothing = ja ? '何も変えていません。' : 'Nothing was changed.'
  if (p.kind === 'word') return (ja ? `✖ velar ${command} に、余分な言葉が付いています。` : `✖ There is a word too many after velar ${command}. `) + nothing
  if (p.kind === 'no-value') return (ja ? `✖ ${p.option} に、値がありません。` : `✖ ${p.option} needs a value. `) + nothing
  return (ja ? `✖ velar ${command} に ${p.option} という指定はありません。` : `✖ velar ${command} has no option ${p.option}. `) + nothing
}

export interface Answer {
  text: string
  /** 0: the help that was asked for. 1: the command cannot be started like this. */
  code: 0 | 1
}

/** The answer when the command is not to be started. null = start it. */
export function answerInstead(argv: string[]): Answer | null {
  const [command] = argv
  if (command === undefined) return null
  if (asksForHelp(argv)) {
    if (COMMANDS.includes(command)) return { text: helpOf(command), code: 0 }
    return command.startsWith('-') ? { text: USAGE, code: 0 } : null
  }
  const problem = problemOf(argv)
  return problem && { text: `${sentence(command, problem)}\n\n${helpOf(command)}`, code: 1 }
}
