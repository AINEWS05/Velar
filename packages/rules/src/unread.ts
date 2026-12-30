/**
 * A reader that fails has read nothing (2026-12-29). Until then an error in one
 * of them, such as a stack that is too deep, ended the whole hook, and an
 * ordinary program was stopped for it. Two kinds:
 *
 * - A reader that can only let more through (what a small program opens, SQL
 *   that takes nothing away) gives back its "not known" (`orUnread`). The line
 *   is then judged by its text, as it was before there was that reader.
 * - One that finds something to stop: the line is stopped as one that cannot
 *   be read (`shell-unresolvable`), see index.ts. It never goes through.
 */
const failed: string[] = []

/** For the tests: which readers failed. Names only, nothing of the line. */
export const failedReaders = (): readonly string[] => failed

export function noteFailure(reader: string): void {
  if (failed.length < 1_000_000) failed.push(reader)
}

/** What `read` gives, or `unread` when it fails. */
export function orUnread<T>(reader: string, read: () => T, unread: T): T {
  try {
    return read()
  } catch {
    noteFailure(reader)
    return unread
  }
}
