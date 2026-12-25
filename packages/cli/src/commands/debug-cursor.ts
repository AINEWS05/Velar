import { parseFlag } from './cursor-init'
import {
  CURSOR_DEBUG_DEFAULT_MINUTES,
  CURSOR_DEBUG_MAX_MINUTES,
  disableCursorDebug,
  enableCursorDebug,
  readCursorShapes,
  summarizeShapes,
} from '../cursor-debug'

/**
 * `velar debug cursor on [--minutes N] | show | off` — temporary recording of
 * the SHAPE (key names + types) of what Cursor sends to Velar's hooks in
 * this project. Never records values. See src/cursor-debug.ts.
 */
export function debugCursorCommand(argv: string[], cwd: string = process.cwd()): number {
  const sub = argv[0]
  if (sub === 'on') {
    const raw = parseFlag(argv, 'minutes')
    const minutes = raw === undefined ? CURSOR_DEBUG_DEFAULT_MINUTES : Number(raw)
    if (!Number.isFinite(minutes) || minutes <= 0) {
      console.error(`✖ --minutes must be a positive number (max ${CURSOR_DEBUG_MAX_MINUTES}).`)
      return 1
    }
    const until = enableCursorDebug(cwd, minutes)
    console.log(`✔ Recording the shape of Cursor hook inputs in .velar/cursor-shapes.jsonl until ${until}.`)
    console.log('  Only key names and types are recorded — never file contents, paths, commands or prompts.')
    console.log('  Now try the action in Cursor, then run `velar debug cursor show`. Turn off with `velar debug cursor off`.')
    return 0
  }
  if (sub === 'show') {
    const records = readCursorShapes(cwd)
    if (records.length === 0) {
      console.log('No shapes recorded yet in this project (is `velar debug cursor on` active, and did Cursor run a hook here?).')
      return 0
    }
    console.log(`${records.length} hook input(s) recorded. Distinct shapes:\n`)
    for (const line of summarizeShapes(records)) console.log(`  ${line}`)
    return 0
  }
  if (sub === 'off') {
    const removed = disableCursorDebug(cwd)
    console.log(removed ? '✔ Debug recording turned off and recorded shapes deleted.' : 'Debug recording was not on in this project.')
    return 0
  }
  console.error('Usage: velar debug cursor on [--minutes N] | show | off')
  return 1
}
