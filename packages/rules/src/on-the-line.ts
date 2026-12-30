import { sshWords, textGiven } from './data-loss'
import { baseName } from './data-text'
import { analyzeShellCommandWith, commandBasename, type LineStep, type ShellCommand } from './shell-analysis'
import { printedText } from './printed-text'

/**
 * What a command is given that stands somewhere else on the same line
 * (2026-12-29): the text of a file that the line writes before
 * (`cat > m.sql <<EOF … EOF; psql -f m.sql`), and the command that another one
 * starts (`ssh host "…"`, `find … -exec …`). Velar opens no file: one that was
 * there before is not known.
 *
 * Files are told apart by name only, as in written-script.ts: that can find a
 * text too much, never too little.
 */

const MAX_STEPS = 400
const MAX_TEXT = 200_000

const nameOf = (word: string): string => baseName(word).toLowerCase()
const words = (c: ShellCommand): string[] => c.argv.slice(1).filter((w) => !w.startsWith('-'))

/** `cat <<EOF | psql …`: what `cat` reads goes on through the pipe. */
const PASSED_ON = new WeakMap<ShellCommand, string>()

/** Name of a file → the text that the line writes into it. */
export type WrittenHere = ReadonlyMap<string, string>

export function writtenHere(steps: LineStep[], groupWrites: string[] = []): WrittenHere {
  const held = new Map<string, string>()
  if (steps.length < 2 || steps.length > MAX_STEPS) return held
  for (const s of steps) if (s.command.name === 'cat' && s.input !== undefined) PASSED_ON.set(s.command, s.input)
  const stepOf = new Map(steps.map((s) => [s.command, s]))
  const put = (files: string[], text: string) => {
    for (const f of files) held.set(nameOf(f), ((held.get(nameOf(f)) ?? '') + text + '\n').slice(0, MAX_TEXT))
  }
  for (const s of steps) {
    const c = s.command
    if (c.name === 'cp' || c.name === 'mv') {
      const [from, to] = words(c).slice(-2)
      const text = from === undefined ? undefined : held.get(nameOf(from))
      // `mv m.sql db/`: it keeps its name.
      if (text !== undefined && to !== undefined) put([to], text)
      continue
    }
    const text =
      c.name === 'echo' || c.name === 'printf'
        ? printedText(c)
        : c.name === 'cat' || c.name === 'tee'
          ? (s.input ?? (c.name === 'cat' ? words(c).map((w) => held.get(nameOf(w)) ?? '').join('\n') : ''))
          : ''
    if (text.trim() === '') continue
    // Where it goes: into files of its own, or through the pipe into those of a later command.
    const later = s.stages.slice(s.stages.indexOf(c)).flatMap((x) => [...(stepOf.get(x)?.targets ?? []), ...(x.name === 'tee' ? words(x) : [])])
    put(later.length > 0 ? later : groupWrites, text)
  }
  return held
}

/** The files that a command reads on stdin: `< m.sql`, `cat m.sql | …`. */
function stdinFiles(step: LineStep): string[] {
  if (step.command.stdinFile !== undefined) return [step.command.stdinFile]
  const before = step.stages[step.stages.indexOf(step.command) - 1]
  return before?.name === 'cat' ? words(before) : []
}

/** What it reads on stdin, as far as the line says. */
export function givenOnLine(step: LineStep, files: WrittenHere): string {
  // `echo x | tee a.sql | cat | psql`: these two hand on what they read, as it is.
  let at = step.stages.indexOf(step.command)
  if (step.input === undefined && step.command.stdinFile === undefined) while (at > 1 && handsOn(step.stages[at - 1]) && !PASSED_ON.has(step.stages[at - 1])) at--
  const source = at === step.stages.indexOf(step.command) ? step : { ...step, command: step.stages[at] }
  const before = source.stages[at - 1]
  const passed = before && handsOn(before) ? PASSED_ON.get(before) : undefined
  return textGiven(source) || passed?.trim() || stdinFiles(source).map((f) => files.get(nameOf(f)) ?? '').join('\n').trim()
}

/** `cat`, `cat -`, `tee a.sql`: what comes in goes out. */
const handsOn = (c: ShellCommand): boolean => (c.name === 'cat' && words(c).length === 0) || c.name === 'tee'

/**
 * The steps, with what a group in front of the pipe prints as their input
 * (`{ echo 'BEGIN;'; echo '…'; } | psql`). Everything that was printed before
 * it on the line counts, whether it runs or not, so this is only for what is
 * to be stopped, never for what is to go through.
 */
export function withGroupText(steps: LineStep[]): LineStep[] {
  if (steps.length > MAX_STEPS || !steps.some((s) => s.grouped)) return steps
  let printed = ''
  const fed = new Map<ShellCommand, string>()
  return steps.map((s) => {
    const { command: c, stages } = s
    const rest = stages.slice(stages.indexOf(c) + 1)
    if (rest.every(handsOn)) printed = (printed + (c.name === 'echo' || c.name === 'printf' ? printedText(c) : c.name === 'cat' ? (s.input ?? '') : '') + '\n').slice(-MAX_TEXT)
    const input = s.grouped ? printed : fed.get(c)
    if (input === undefined || s.input !== undefined) return s
    if (handsOn(c) && rest.length > 0) fed.set(rest[0], input)
    return { ...s, input }
  })
}

/** The text of a file that the line has written. '' = it was there before, or is not known. */
export const textOfFile = (files: WrittenHere, file: string): string => files.get(nameOf(file)) ?? ''

const STARTS_RE = /^-(?:exec|execdir|ok|okdir)$/

/** The commands that `ssh host "…"` and `find … -exec …` start. */
export function startedBy(c: ShellCommand): ShellCommand[] {
  if (c.name === 'ssh') return stepsBehind(c).map((s) => s.command)
  if (c.name !== 'find') return []
  const found: ShellCommand[] = []
  for (let k = 1; k < c.argv.length; k++) {
    if (!STARTS_RE.test(c.argv[k])) continue
    let end = k + 1
    while (end < c.argv.length && c.argv[end] !== ';' && c.argv[end] !== '\\;' && c.argv[end] !== '+') end++
    if (end > k + 1) found.push({ ...c, name: commandBasename(c.argv[k + 1]), argv: c.argv.slice(k + 1, end), origins: c.origins?.slice(k + 1, end), wild: undefined })
    k = end
  }
  return found
}

/** The same for ssh, with what each of them is given. `given`: what ssh itself reads goes to the first one. */
export function stepsBehind(c: ShellCommand, given = ''): LineStep[] {
  const line = c.name === 'ssh' ? sshWords(c).join(' ') : ''
  if (line.trim() === '' || line.length > MAX_TEXT) return []
  const a = analyzeShellCommandWith(line, {})
  const steps = a.steps ?? a.commands.map((command): LineStep => ({ command, targets: [], stages: [command] }))
  return given === '' ? steps : steps.map((s) => (s.input === undefined && s.stages[0] === s.command ? { ...s, input: given } : s))
}

/** Every command of the line, and the ones they start. */
export const withStarted = (commands: ShellCommand[]): ShellCommand[] => commands.flatMap((c) => [c, ...startedBy(c)])
