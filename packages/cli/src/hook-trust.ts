import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readLocalKey, readOrCreateLocalKey } from './actor-key'
import { quoteForShell } from './hook-launch'
import { NOT_WITH_NPX } from './package-name'
import { copyIsWhole, defaultVendorBaseDir, fingerprintFile, vendorEntryPath } from './vendor'

/**
 * What Velar may start when it tries a hook out (0.8.1).
 *
 * The receipt of `velar init` lies in the project, in `.velar/`, and so do the
 * settings with the hook. A repository can bring both along, made to fit each
 * other, with a program of its own as "the vendored copy". Up to 0.8.0
 * `velar doctor`, `velar test` and `velar verify` started that program. So a
 * receipt is only a claim, and this is the one place that decides about it:
 *
 *  1. The program is node, with the entry point of a copy in `~/.velar/vendor`.
 *     Which folder that is does not come from the receipt.
 *  2. The receipt is signed, with a key made from `~/.velar/record-key`, which no
 *     repository has. The signature covers the node, the entry point, its
 *     fingerprint and every line that the agent starts.
 *  3. The arguments are not read from the receipt. They are made here, and so is
 *     a line for a shell (cursor-verify.ts).
 *
 * A receipt from before 0.8.1 has no signature. It gets one when everything in it
 * can be checked without believing it (the second half of proveLaunch).
 *
 * What it cannot do, as with the records (record-chain.ts): whoever can write to
 * `~/.velar` can make all of this anew.
 */

/** What to start to try a hook out. Made by proveLaunch and nowhere else. */
export interface HookSelfTestTarget {
  executable: string
  /** entryPath, `hook` and the name of the hook. */
  args: string[]
  /** The entry point of the copy in `~/.velar/vendor`. */
  entryPath: string
  /** sha256 of the entry point when it was installed. Compared again right before each start. */
  expectedFingerprint: string
}

/** What a receipt says about the hook. Any of it can be anything: it is JSON from the project. */
export interface LaunchClaim {
  executable: unknown
  entryPath: unknown
  fingerprint: unknown
  /** Every line that the agent starts. */
  commands: readonly unknown[]
  mark?: unknown
}

export type WhyNot = 'place' | 'project-node' | 'changed' | 'signature' | 'unsigned'
export type LaunchProof = { ok: true; target: HookSelfTestTarget; vendorRoot: string } | { ok: false; why: WhyNot }

const WHY: Record<Exclude<WhyNot, 'changed'>, [ja: string, en: string]> = {
  place: ['控えが ~/.velar/vendor の中の Velar を指していません', 'its receipt does not point to a copy of Velar in ~/.velar/vendor'],
  'project-node': ['控えの node がこのプロジェクトの中にあります', 'the node in its receipt lies in this project'],
  signature: ['控えの署名が合いません', 'the signature of its receipt does not fit'],
  unsigned: ['控えに署名がなく、中身も確かめられません', 'its receipt is not signed, and what it says could not be checked'],
}

/** What to tell the person. `again`: the command that installs this hook. */
export function notFromHere(why: WhyNot, again: string): string {
  if (why === 'changed') {
    return (
      `~/.velar/vendor にある Velar の写しが、入れた時から変わっています(指紋が違います)。改ざんか破損かもしれないため、何も動かしていません。${again} をしてください。 / ` +
      `The copy of Velar in ~/.velar/vendor has changed since it was installed (another fingerprint). It may be damaged or tampered with, so nothing was run. Run \`${again}\`.`
    )
  }
  const [ja, en] = WHY[why]
  return (
    `このフックは、このパソコンで入れた物ではありません(${ja})。何も動かしていません。このパソコンで ${again} をしてください。${NOT_WITH_NPX.ja} / ` +
    `This hook was not installed on this computer (${en}). Nothing was run. Run \`${again}\` on this computer. ${NOT_WITH_NPX.en}`
  )
}

/** What a command that tries hooks out finds for one agent: something to start, or what to tell the person. Neither: no receipt that belongs to this hook. */
export interface FoundHook {
  target: HookSelfTestTarget | null
  why: string | null
}

const keyFile = () => path.join(os.homedir(), '.velar', 'record-key')
const textOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null)

/** `what`: the name of the receipt's file, so that one for Codex is none for Claude Code. */
function markOf(recordKey: Buffer, what: string, claim: LaunchClaim): string {
  // A key of its own: nothing that is signed for the records can be used here, or the other way round.
  const key = crypto.createHmac('sha256', recordKey).update('install receipt').digest()
  return crypto.createHmac('sha256', key).update(JSON.stringify([what, claim.executable, claim.entryPath, claim.fingerprint, claim.commands])).digest('hex')
}

/** The signature of a receipt that `velar init` is writing; undefined when there is no key and none can be made. */
export function signLaunch(what: string, claim: LaunchClaim): string | undefined {
  try {
    const key = readOrCreateLocalKey(keyFile())
    return key ? markOf(key, what, claim) : undefined
  } catch {
    return undefined
  }
}

function isSigned(what: string, claim: LaunchClaim): boolean {
  const mark = textOrNull(claim.mark)
  if (mark === null || !/^[0-9a-f]{64}$/.test(mark)) return false
  try {
    const key = readLocalKey(keyFile())
    return key !== null && crypto.timingSafeEqual(Buffer.from(mark, 'hex'), Buffer.from(markOf(key, what, claim), 'hex'))
  } catch {
    return false
  }
}

/**
 * The copy in `~/.velar/vendor` that has this entry point, or null. The text comes
 * first: a path that a repository names is not even looked at. Then the real
 * path, so that no link leads out of the folder.
 */
function vendoredCopy(entry: string): string | null {
  const base = defaultVendorBaseDir()
  const name = path.relative(base, entry).split(path.sep)[0]
  if (!path.isAbsolute(entry) || !name || name === '.' || name === '..' || vendorEntryPath(path.join(base, name)) !== entry) return null
  try {
    return fs.realpathSync.native(entry) === vendorEntryPath(path.join(fs.realpathSync.native(base), name)) ? path.join(base, name) : null
  } catch {
    return null
  }
}

function liesIn(file: string, folder: string): boolean {
  try {
    const rest = path.relative(fs.realpathSync.native(folder), fs.realpathSync.native(file))
    return rest === '' || !(path.isAbsolute(rest) || rest.split(path.sep)[0] === '..')
  } catch {
    return false
  }
}

/**
 * The lines that Velar wrote before it signed receipts: SHA-256 of what stands
 * around `"<node>" "<cli>" hook <name>`. Taken from the published versions
 * (2026-12-31); newer ones do not belong here, they are signed.
 */
const LINES_BEFORE_SIGNING = new Set([
  // 0.5.0 to 0.6.0: Claude Code and Grok Build, the same in PowerShell, Codex, Copilot CLI
  '427580ccdf39dc5dca5c598ffc2d7c53a6249b6aedbe3411fa3db81da5ecfbe4',
  '0adb1f57cf4bcaca5b6b4db0489b02fb8a06876e9843fe235017bf7a8f53dc81',
  '68dbbee1b9972d7a665968e1ecff0779bb965416536017f50a7a75f4cbcead2a',
  '138c605ff4854bef6df432ed0df34f77f7b2f96602b8d54897db2873c190de2f',
  // 0.7.0
  'c93f74c1eadd47656b81f6b31f45f87785c3cc285786e357e625e0cd3dd2e456',
  'cf5dcb19508fbd389b856339ae9f6a81632f43cb8ae79486a44b4a9b551f3c51',
  'c2f15920347d1c1c5b2438064d79c1c6909cc63d7d37696be5f8bc319ff13703',
  '938e0d0e1833fffee3a8808f5d878d698277cc95a5535e8bfd41daf53ed9b622',
  // 0.7.1 to 0.8.0, on Linux and macOS
  'fe661a394581561bc3aeaeef1edfcff7b5a8de7596f73627d96c6cdcebd6e02c',
  'b34ce99e93492c0cd3c494362d1c59c6d35a3d43573cd5f0cb1e4ae2519893e9',
  '83422692a511eb276cf90d9d1a1401aa8847b03e3779926ed0046c1153d72115',
  // 0.7.1 to 0.8.0, on Windows
  '554fca045620a6e8adbe49d70566c304a897806bf12fbb177c21bea4f5237a6a',
  'd60aaa996899e05fe5ded2549deae01125ce99ce82d2df76f8ea3e3003c8ac6d',
  '22458217a9e5f662d2c87afceba5185c1215190dcd421ffc95642cd9b297c657',
  // Nothing around it: Grok Build on Windows
  'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
])

/** Is this a line that Velar wrote, for exactly this node, this entry point and this hook? */
export function isLineOfVelar(line: string, executable: string, entryPath: string, hook: string): boolean {
  const call = `${quoteForShell(executable)} ${quoteForShell(entryPath)} hook ${hook}`
  const amp = line.startsWith('& ') ? '& ' : ''
  if (!line.startsWith(call, amp.length)) return false
  return LINES_BEFORE_SIGNING.has(crypto.createHash('sha256').update(amp + line.slice(amp.length + call.length)).digest('hex'))
}

export interface ProveOptions {
  /** The folder the receipt was found in; null for one in the home folder. */
  project: string | null
  /** What stands behind `hook`, one argument each. */
  hook: readonly string[]
  /** Is this a line that Velar writes, for these two paths? Asked only for a receipt without a signature. */
  isOwnLine: (line: string, executable: string, entryPath: string) => boolean
  /** Writes the signature into a receipt from before 0.8.1 that turned out to be right. */
  sign?: (mark: string) => void
}

/** Is this the hook that `velar init` installed on this computer? `what`: the name of the receipt's file. */
export function proveLaunch(what: string, claim: LaunchClaim, options: ProveOptions): LaunchProof {
  const no = (why: WhyNot): LaunchProof => ({ ok: false, why })
  const [executable, entryPath, fingerprint] = [claim.executable, claim.entryPath, claim.fingerprint].map(textOrNull)
  if (executable === null || entryPath === null || fingerprint === null) return no('place')
  const vendorRoot = vendoredCopy(entryPath)
  if (vendorRoot === null) return no('place')
  const target: HookSelfTestTarget = { executable, args: [entryPath, 'hook', ...options.hook], entryPath, expectedFingerprint: fingerprint }

  if (claim.mark !== undefined) {
    if (!isSigned(what, claim)) return no('signature')
    // It was this one at `velar init`, but what lies in the project can be another program after the next pull.
    if (executable !== process.execPath && options.project !== null && liesIn(executable, options.project)) return no('project-node')
  } else {
    // The node that runs now is the only one that is known without believing the receipt.
    const known = executable === process.execPath && claim.commands.length > 0 && claim.commands.every((c) => typeof c === 'string' && options.isOwnLine(c, executable, entryPath))
    if (!known || !sameFingerprint(target) || !copyIsWhole(vendorRoot)) return no('unsigned')
    const mark = signLaunch(what, claim)
    if (mark !== undefined) options.sign?.(mark)
  }
  return sameFingerprint(target) ? { ok: true, target, vendorRoot } : no('changed')
}

function sameFingerprint(target: HookSelfTestTarget): boolean {
  try {
    return fingerprintFile(target.entryPath) === target.expectedFingerprint
  } catch {
    return false
  }
}

/** Looks at the copy once more, right before it is started. null = it may be. */
export function whyNotStart(target: HookSelfTestTarget): WhyNot | null {
  if (vendoredCopy(target.entryPath) === null || target.args[0] !== target.entryPath || target.args[1] !== 'hook') return 'place'
  return sameFingerprint(target) ? null : 'changed'
}

/** Adds the signature to a receipt of an older version. That it cannot be written changes nothing: it is checked again the next time. */
export function addMark(file: string, mark: string): void {
  try {
    if (!fs.lstatSync(file).isFile() || !fs.lstatSync(path.dirname(file)).isDirectory()) return
    const receipt = JSON.parse(fs.readFileSync(file, 'utf8')) as object
    fs.writeFileSync(file, JSON.stringify({ ...receipt, mark }, null, 2) + '\n', 'utf8')
  } catch {
    // Read-only, or gone.
  }
}
