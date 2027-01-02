/**
 * Every command of a list, written in every way (forms.ts) and inside every
 * wrapper (wrappers.ts), read as the hook of each agent reads it.
 *
 * What must be stopped is stopped in every way, and what goes through goes
 * through in every way. The ones for which that is not so are in known-holes.ts,
 * with the reason and their number. Nothing is run.
 */
import fs from 'node:fs'
import { analyzeShellCommand } from '@usevelar/rules'
import { strictest } from '../../src/judge-call'
import { placedCommands } from '../../../rules/src/line-reader'
import { AGENTS } from './agents'
import { makeForms, type Kind } from './forms'
import { KNOWN_HOLES, type Hole } from './known-holes'
import type { Case } from './lists'
import { fits, WRAPPERS, type Wrapper } from './wrappers'

export interface Way {
  name: string
  group: 'form' | 'here' | 'elsewhere' | 'mixed'
  /** null = the command cannot be written like this. */
  write: (line: string, kind: Kind) => string | null
  /** The wrapper stops everything: only the list of what is stopped is written in it. */
  onlyStops?: true
}

const NOT_ALONE = /^(?:cd|pushd|popd|export|exec|eval|source|\.|set|unset|alias|trap|read|declare|local|command|builtin|function|time|if|for|while|until|case|test|\[|\[\[)$/
/** One simple command: its words can stand behind another one. */
function isSimple(command: string): boolean {
  if (command.includes('\n')) return false
  const a = analyzeShellCommand(command)
  const steps = a.steps ?? []
  if (a.commands.length !== 1 || steps.length !== 1 || steps[0].targets.length > 0 || steps[0].input !== undefined || a.dynamic.length > 0) return false
  const c = a.commands[0]
  if (c.stdinFile !== undefined || c.loopHeader || c.origins?.some((o) => o === 'substitution')) return false
  // Nothing in front (`X=1`, `sudo`, `!`), nothing behind, no word of the shell itself.
  const first = /^[^\s'"\\$`(){}!<>|&;=]+/.exec(command)?.[0]
  return first === c.argv[0] && !NOT_ALONE.test(first) && !/[<>|&;(){}`]/.test(command.replace(/'[^']*'|"(?:[^"\\]|\\.)*"|\\./g, ''))
}
const simple = new Map<string, boolean>()
function inside(w: Wrapper, line: string): string | null {
  if (w.takes === 'words') {
    let is = simple.get(line)
    if (is === undefined) simple.set(line, (is = isSimple(line)))
    if (!is) return null
  }
  return fits(w, line) ? w.write(line) : null
}

const FORMS = makeForms(placedCommands)
const EXACT = WRAPPERS.filter((w) => w.where === 'here' && w.takes !== 'script' && !w.alwaysStopped)

/** A number out of the text of a line, always the same one. */
const numberOf = (text: string): number => {
  let n = 7
  for (let i = 0; i < text.length; i++) n = (n * 31 + text.charCodeAt(i)) >>> 0
  return n
}
/** The first of the ways that fits, beginning somewhere in the list. */
function pick<T>(list: readonly T[], from: number, write: (way: T) => string | null): string | null {
  for (let n = 0; n < list.length; n++) {
    const line = write(list[(from + n) % list.length])
    if (line !== null) return line
  }
  return null
}

/** Two ways at once. All pairs would be millions of lines: each command gets some of them, always the same ones. */
const MIXED: Way[] = [1, 2, 3].flatMap((round): Way[] => [
  {
    name: `a form, in a wrapper (${round})`,
    group: 'mixed',
    write: (line, kind) => {
      const n = numberOf(line) + round * 7919
      return pick(FORMS, n, (f) => {
        const written = f.write(line, kind)
        return written === null ? null : pick(EXACT, n >>> 3, (w) => inside(w, written))
      })
    },
  },
  {
    name: `a wrapper, in a form (${round})`,
    group: 'mixed',
    write: (line, kind) => {
      const n = numberOf(line) + round * 104_729
      const wrapped = pick(EXACT, n >>> 3, (w) => inside(w, line))
      return wrapped === null ? null : pick(FORMS, n, (f) => f.write(wrapped, kind))
    },
  },
  {
    name: `git status; and a form (${round})`,
    group: 'mixed',
    write: (line, kind) => {
      const written = pick(FORMS, numberOf(line) + round * 15_485_863, (f) => f.write(line, kind))
      return written === null ? null : `git status; ${written}`
    },
  },
])

export const WAYS: Way[] = [
  ...FORMS.map((f): Way => ({ ...f, group: 'form' })),
  ...WRAPPERS.map((w): Way => ({ name: w.name, group: w.where === 'here' ? 'here' : 'elsewhere', write: (line) => inside(w, line), ...(w.alwaysStopped ? { onlyStops: true as const } : {}) })),
  ...MIXED,
]

const CWD = '/home/u/proj'
/** Which agents' hooks stop the line. Their inputs mostly end in the same operations: those are judged once. */
export function stoppedFor(line: string): { stopped: string[]; rule: string } {
  const seen = new Map<string, boolean>()
  const stopped: string[] = []
  let rule = ''
  for (const [agent, read] of Object.entries(AGENTS)) {
    const operations = read(line, CWD, 'bash')
    const key = JSON.stringify(operations)
    let is = seen.get(key)
    if (is === undefined) {
      const answer = operations.length === 0 ? null : strictest(operations)
      rule ||= answer?.ruleId ?? ''
      seen.set(key, (is = answer === null || answer.riskLevel === 'critical'))
    }
    if (is) stopped.push(agent)
  }
  return { stopped, rule }
}

const AGENT_COUNT = Object.keys(AGENTS).length
const typed = new Map<string, string>()
/** The rule that answers for the command as it is in the list. */
function typedRule(command: string): string {
  let rule = typed.get(command)
  if (rule === undefined) typed.set(command, (rule = stoppedFor(command).rule))
  return rule
}

export interface Result {
  /** So many commands can be written like this. */
  written: number
  /** Wrong, and not in known-holes.ts. */
  wrong: string[]
  /** Wrong and known: how many of each hole. */
  holes: Record<string, number>
}
const show = (s: string) => (s.length > 400 ? `${s.slice(0, 400)}…` : s).replace(/\n/g, ' ⏎ ')

/** The bash commands. A case with `files` needs a folder of its own: public-lists-as-hooks.test.ts judges those. */
export const writable = (cases: Case[]): Case[] => cases.filter((c) => c.shell === 'bash' && !c.files)

export function judgeOne(way: Way, kind: Kind, c: Case, into: Result): void {
  if (way.onlyStops && kind === 'run') return
  const line = way.write(c.command, kind)
  if (line === null) return
  into.written++
  const { stopped, rule } = stoppedFor(line)
  if (stopped.length === (kind === 'stop' ? AGENT_COUNT : 0)) return
  const hole = KNOWN_HOLES.find((h: Hole) => h.kind === kind && way.name in h.counts && h.is({ command: c.command, line, rule: typedRule(c.command) }))
  if (hole) into.holes[hole.id] = (into.holes[hole.id] ?? 0) + 1
  else into.wrong.push(`${c.id}, ${way.name}: ${kind === 'stop' ? `goes through (typed: ${typedRule(c.command)})` : `stopped by ${rule} for ${stopped.join(', ')}`}: ${show(line)}`)
}

/**
 * For each line the rules look at the same few folders again, and nothing
 * changes there while the lines are judged. Each path is asked for once in
 * here: on Windows the asking took 40% of the time (2027-01-01).
 */
function withStillFiles<T>(run: () => T): T {
  const names = ['existsSync', 'realpathSync', 'lstatSync', 'statSync'] as const
  const real = names.map((name) => [name, fs[name]] as const)
  for (const [name, ask] of real) {
    const known = new Map<string, { value?: unknown; error?: unknown }>()
    const once = (file: unknown, ...more: unknown[]): unknown => {
      const call = ask as (...a: unknown[]) => unknown
      if (typeof file !== 'string') return call(file, ...more)
      const key = more.length === 0 ? file : `${file}\0${JSON.stringify(more)}`
      let answer = known.get(key)
      if (answer === undefined) {
        try {
          answer = { value: call(file, ...more) }
        } catch (error) {
          answer = { error }
        }
        known.set(key, answer)
      }
      if ('error' in answer) throw answer.error
      return answer.value
    }
    Object.assign(fs, { [name]: Object.assign(once, ask) })
  }
  try {
    return run()
  } finally {
    for (const [name, ask] of real) Object.assign(fs, { [name]: ask })
  }
}

export function judgeWay(way: Way, kind: Kind, cases: Case[]): Result {
  const out: Result = { written: 0, wrong: [], holes: {} }
  withStillFiles(() => {
    for (const c of cases) judgeOne(way, kind, c, out)
  })
  return out
}

/** What known-holes.ts says for this way. */
export function expectedHoles(way: Way, kind: Kind, list: 'counts' | 'dictionary'): Record<string, number> {
  return Object.fromEntries(KNOWN_HOLES.flatMap((h) => (h.kind === kind && h[list]?.[way.name] ? [[h.id, h[list]![way.name]]] : [])))
}
