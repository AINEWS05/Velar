import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { git, placeOf } from '@usevelar/rules/dist/git-state'
import { foldersUp, POLICY_FILE } from './policy-find'
import { folderKey, hashOf, readTrust, realFolder, seenKey, writeWatch, type TrustState } from './policy-trust'

/**
 * A confirmation ends when velar.yaml is changed, and does not come back with
 * the file (2026-12-29). A person deletes an exception; then `git checkout -- .`,
 * a revert or an old branch brings the confirmed version back, letter for
 * letter, and the exception would hold again.
 *
 * A hook runs before everything an agent does. So it sees the changed file
 * before the agent can put it back, by whatever means, and notes the end.
 *
 * Another branch with another velar.yaml is no change: going there and back
 * must not cost a confirmation each time. Which of the two it is:
 *
 *  - the branch had the confirmed version before: somebody changed it there;
 *  - the file is not as it was committed: somebody is changing it;
 *  - otherwise it is how this branch has it. That is noted, to ask git once.
 *
 * What is left: nothing ran between the change and the way back, or the change
 * was committed on a branch where no hook had seen the confirmed version.
 * `velar policy check` and `velar doctor` say so, and `velar policy trust` ends
 * it for good.
 */

/** The branch, as a hash (its name can say whom the work is for). '' = no repository. null = none is checked out, or it cannot be told. */
export function branchOf(folder: string): string | null {
  for (const dir of foldersUp(realFolder(folder))) {
    const at = path.join(dir, '.git')
    try {
      const st = fs.statSync(at, { throwIfNoEntry: false })
      if (!st) continue
      // A worktree or a submodule: a file that says where the rest lies.
      const own = st.isDirectory() ? at : path.resolve(dir, /^gitdir: (.+)$/m.exec(fs.readFileSync(at, 'utf8'))![1].trim())
      const ref = /^ref: (refs\/.+)$/m.exec(fs.readFileSync(path.join(own, 'HEAD'), 'utf8'))
      // The newer format of refs (reftable) has this one name there for every branch.
      return ref && ref[1].trim() !== 'refs/heads/.invalid' ? hashOf(ref[1].trim()).slice(0, 16) : null
    } catch {
      return null
    }
  }
  return ''
}

/** As git names a file: by its content. */
const blobOf = (bytes: Buffer, id: string): string => crypto.createHash(id.length > 40 ? 'sha256' : 'sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')

/** Whether the last commit has the file just so. When git cannot say it, it counts as changed. */
function isAsCommitted(folder: string, bytes: Buffer | null): boolean {
  const at = placeOf({ name: 'git', argv: ['git'], pipelineIndex: 0 }, { operationType: 'bash', cwd: folder })
  const found = at && git(at, ['rev-parse', '--verify', '--quiet', `HEAD:./${POLICY_FILE}`])
  if (typeof found === 'number') return found === 1 && bytes === null
  if (typeof found !== 'string' || bytes === null) return false
  const id = found.trim()
  // On Windows git can write other line ends into the folder.
  return [bytes, Buffer.from(bytes.toString('latin1').replace(/\r\n/g, '\n'), 'latin1')].some((b) => blobOf(b, id) === id)
}

function bytesOf(file: string): Buffer | null {
  try {
    return fs.readFileSync(file)
  } catch {
    return null
  }
}

function watch(folder: string, { record, seen }: TrustState, home: string): void {
  const bytes = bytesOf(path.join(folder, POLICY_FILE))
  const file = hashOf(bytes ?? '')
  const branch = branchOf(folder)
  const wasHere = (version: string) => branch !== null && seen.has(seenKey(branch, version))
  const ends = file !== record.file && (wasHere(record.file) || (!wasHere(file) && !isAsCommitted(folder, bytes)))
  if (!ends && (branch === null || wasHere(file))) return
  writeWatch({ timestamp: new Date().toISOString(), type: ends ? 'policy_end' : 'policy_seen', folder: record.folder, file, of: record.timestamp, branch }, home)
}

/** For the hooks, before they judge. Never throws. */
export function watchPolicy(from: string, home: string = os.homedir()): void {
  try {
    const trust = readTrust(home)
    if (trust.size === 0) return
    for (const folder of foldersUp(from)) {
      const state = trust.get(folderKey(folder))
      if (state && !state.ended && state.record.exceptions.length > 0) watch(folder, state, home)
    }
  } catch {
    // The folder of the records cannot be written: `velar policy trust` would have failed there as well.
  }
}
