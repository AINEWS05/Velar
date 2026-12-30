import type { NormalizedOperation } from '@usevelar/shared'
import { isName } from './ci-files'
import { shellAnalysisOf } from './shell-rules'
import { takesPolicyBack } from './policy-restore'
import { placesWritten } from './shell-places'

/**
 * velar.yaml holds the rules and exceptions of a project (2026-12-29), and lies
 * where the agent works. An exception in it has no effect until a person has
 * confirmed it (packages/cli/src/policy.ts), whoever wrote it. This is the layer
 * before that one: an agent does not write the file at all.
 *
 * Reading it, `git add` and `git commit` pass, and so does what git does to it
 * on its own (`git pull`, another branch). What takes a person's change back
 * does not (policy-restore.ts).
 */
export const POLICY_FILE_NAME = 'velar.yaml'

const isPolicyFile = (place: string): boolean => isName(place.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop(), POLICY_FILE_NAME)

export function writesPolicyFile(op: NormalizedOperation): boolean {
  if (op.operationType === 'file_write') return !!op.path && isPolicyFile(op.path)
  if (!op.command) return false
  if (takesPolicyBack(op)) return true
  const a = shellAnalysisOf(op)
  // `rm *.yaml` names no file of Velar's.
  if (!a || !(/velar/i.test(op.command) || /velar/i.test(a.normalized))) return false
  return placesWritten(op).some(isPolicyFile)
}
