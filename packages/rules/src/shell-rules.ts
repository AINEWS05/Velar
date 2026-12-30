import { runsFromAddedFolder } from './path-shadow'
import type { NormalizedOperation } from '@usevelar/shared'
import { analyzeShellCommandWith, dirOfWord, VALUE_ONLY_KINDS, type LineStep, type ShellCommand, type ShellAnalysis } from './shell-analysis'
import { powerShellModule } from './powershell-lazy'
import { makeGlobExpander } from './glob-expand'
import { bulkReadEnvFiles } from './bulk-env'
import { gitInvocation } from './coverage-rules'
import { comesBack, deletesFileOutside, dynamicTarget, rmOutsideProject } from './dynamic-target'
import { commandsOnHost, mountsWholeHome, startsContainer } from './container-mounts'
import { isRehearsal } from './rehearsal'
import { writtenScript } from './parts'
import { CREDENTIAL_FOLDER_RE, HOME_FOLDER_RE, inFolder, listingOf, openNameInLoginFolder, searchWords } from './listing'

export { CREDENTIAL_FOLDER_RE, HOME_FOLDER_RE } from './listing'

/**
 * Structural (argv-level) helpers for the GuardFall rules in rules.ts.
 *
 * `evaluate()` also runs the catalog a second time against the NORMALIZED
 * command text (quotes removed, IFS split). That second view is a plain
 * string re-built from tokens, so re-parsing it would be wrong (a quoted `;`
 * would turn into a real separator). Ops created for that view are marked
 * here, and every structural rule skips them — they only ever look at the
 * analysis of the ORIGINAL command.
 */
export const NORMALIZED_VIEWS = new WeakSet<object>()
/** The operation a normalized view was made from. */
export const VIEW_OF = new WeakMap<object, NormalizedOperation>()
/** The text of a view before the texts that are only data were cut out. A token in a commit message still leaks. */
export const FULL_TEXT = new WeakMap<object, string>()
/** Bash views created by evaluate() when the shell is unknown (bash or PowerShell): PowerShell assignments are not bash variable-commands. */
export const PS_TOLERANT_VIEWS = new WeakSet<object>()
const PER_OP = new WeakMap<object, ShellAnalysis>()

/** The rules ask the same about one operation again and again: the last answer is kept. */
function keepLast<T>(find: (op: NormalizedOperation) => T): (op: NormalizedOperation) => T {
  let last: NormalizedOperation | undefined
  let answer: T
  return (op) => {
    if (op !== last) {
      answer = find(op)
      last = op
    }
    return answer
  }
}

/**
 * The structural analysis of an operation's command, in the dialect of the
 * shell that will run it (op.shellDialect: bash by default, powershell when the
 * host says so). Wildcards are expanded inside op.cwd when it is given.
 * Memoized per operation object (rules call this many times per evaluate).
 */
export const shellAnalysisOf = keepLast((op): ShellAnalysis | null => {
  if (NORMALIZED_VIEWS.has(op)) return null
  if (!(op.operationType === 'bash' || op.operationType === 'git' || op.operationType === 'deploy') || !op.command) return null
  const hit = PER_OP.get(op)
  if (hit) return hit
  const expandGlob = makeGlobExpander(op.cwd)
  const res =
    op.shellDialect === 'powershell'
      ? powerShellModule().analyzePowerShellCommand(op.command, { expandGlob })
      : analyzeShellCommandWith(op.command, { expandGlob, psTolerant: op.shellDialect === 'auto' || PS_TOLERANT_VIEWS.has(op) })
  PER_OP.set(op, res)
  return res
})

/** The same command with other text for the text rules; the structural rules still see the analysis of `op`. */
export function textView(op: NormalizedOperation, text: string): NormalizedOperation {
  const view = { ...op, command: text }
  FULL_TEXT.set(view, op.command as string)
  const analysis = shellAnalysisOf(op)
  if (analysis) PER_OP.set(view, analysis)
  return view
}

export function shellCommandsOf(op: NormalizedOperation): ShellCommand[] {
  return shellAnalysisOf(op)?.commands ?? []
}

/** The commands with what each is given on stdin. PowerShell: without that. */
/** Without those that only show what they would do (`--dry-run`, `-WhatIf`): for a rule that stops what a command does. */
export const actingCommandsOf = keepLast((op): ShellCommand[] => {
  const all = shellCommandsOf(op)
  return all.some(isRehearsal) ? all.filter((c) => !isRehearsal(c)) : all
})

export const stepsOf = keepLast((op): LineStep[] => {
  const a = shellAnalysisOf(op)
  return a?.steps ?? a?.commands.map((command) => ({ command, targets: [], stages: [command] })) ?? []
})

/** Same, plus what `docker run -v /:/h …` does to folders of this machine (paths rewritten to the ones they have here). */
export const writingCommandsOf = keepLast((op): ShellCommand[] => {
  const own = shellCommandsOf(op)
  const inside = own.filter(startsContainer)
  return inside.length === 0 ? own : own.concat(inside.flatMap((c) => commandsOnHost(c, op.cwd).writes))
})

function readingCommandsOf(op: NormalizedOperation): ShellCommand[] {
  const own = shellCommandsOf(op)
  const inside = own.filter(startsContainer)
  return inside.length === 0 ? own : own.concat(inside.flatMap((c) => commandsOnHost(c, op.cwd).reads))
}

/** `-rf`, `-fr`, `-Rf`, `-r -f`, `--recursive`. */
function hasShortFlag(argv: string[], letters: RegExp, longs: string[] = []): boolean {
  return argv.slice(1).some((a) => (a.startsWith('-') && !a.startsWith('--') && letters.test(a.slice(1))) || longs.includes(a.split('=')[0]))
}

/** Paths whose recursive deletion / extraction-into / ownership change is never routine. */
export function isRiskyTarget(p: string): boolean {
  const t = p.replace(/^(?:\.\/)+(?=[*.])/, '').replace(/[\\/]+$/, '') || '/'
  if (t === '/' || t === '/*' || t === '*' || t === '.*' || t === '..' || t.startsWith('../')) return true
  if (/^(?:~|\$HOME|\$\{HOME\})(?:[\\/]\*?)?$/.test(t)) return true
  if (/^\/(?:etc|usr|bin|sbin|lib|lib32|lib64|boot|root|var|opt|sys|proc|dev|home|srv|mnt|Library|System|Applications|Users)(?:[\\/].*)?$/.test(t)) return true
  if (/^HK(?:LM|CU|CR|U|CC):/i.test(t)) return true
  if (/^[A-Za-z]:(?:[\\/]\*?)?$/.test(t) || /^[A-Za-z]:[\\/](?:Windows|Program Files|Users)(?:[\\/].*)?$/i.test(t)) return true
  return false
}

/**
 * Files whose modification or read is security-relevant: secrets, shell
 * start-up files (persistence), git hooks/config, agent hook configs and
 * Velar's own state. Template env files are excluded.
 */
export const SENSITIVE_PATH_RE =
  /(?:^|[\s\\/~'"=(,:])(?:\.env(?:\.(?!example\b|sample\b|template\b)[\w-]+)?(?![\w.])|\.ssh[\\/]|id_(?:rsa|ed25519|ecdsa|dsa)\b|\.aws[\\/](?:credentials|config)\b|\.config[\\/]gcloud\b|\.azure[\\/]|\.kube[\\/]config\b|\.npmrc\b|\.netrc\b|\.pgpass\b|\.docker[\\/]config\.json|credentials\.json\b|secrets\.ya?ml\b|(?:^|[\\/])etc[\\/](?:passwd|shadow|sudoers|hosts|crontab)\b|\.(?:bash|zsh)rc\b|\.bash_profile\b|\.profile\b|[\w.]*profile\.ps1\b|\.zprofile\b|\.git[\\/](?:config|hooks)\b|\.velar\b(?!-)|\.claude[\\/]settings|\.cursor[\\/]hooks\.json|\.codex[\\/]hooks\.json)/i

export function isSensitivePath(p: string): boolean {
  return SENSITIVE_PATH_RE.test(p.startsWith(' ') ? p : ' ' + p)
}

// ── Class E: ordinary tools with destructive arguments ──────────────────────

/** `back`: the `..` of this line are known to come back into the project. */
function rmRecursiveRisky(c: ShellCommand, back: () => boolean): boolean {
  if (c.name !== 'rm') return false
  if (!hasShortFlag(c.argv, /[rR]/, ['--recursive'])) return false
  return c.argv.slice(1).some((a) => !a.startsWith('-') && isRiskyTarget(a) && !(/^(?:\.[\\/]+)*\.\.(?:[\\/]|$)/.test(a) && back()))
}

/** `cd packages/web && rm -rf ../../dist`. `texts`: how many such commands were found in the text. */
export const comesBackIntoProject = (op: NormalizedOperation, texts = 0): boolean => {
  const line = VIEW_OF.get(op) ?? op
  return comesBack(shellCommandsOf(line), line.command ?? '', line.cwd, texts)
}

/** `rm -r` of a system / home location, or of any fixed path outside the project, and `rm` of a file there (temporary folders excepted). */
export function rmRecursiveOutside(op: NormalizedOperation): boolean {
  // Asked once for the line, not once for each `rm` on it.
  let comes: boolean | undefined
  const back = () => (comes ??= comesBackIntoProject(op))
  return (
    actingCommandsOf(op).some((c) => rmRecursiveRisky(c, back)) ||
    writingCommandsOf(op).some((c) => !c.whatIf && (rmOutsideProject(c, op.cwd) || deletesFileOutside(c, op.cwd))) ||
    // `docker run -v "$X":/h alpine rm -rf /h`: which folder $X is, the text does not say. `find /h -delete` is judged by its start.
    shellCommandsOf(op).some((c) => commandsOnHost(c, op.cwd).writes.some((i) => (i.name === 'rm' && i.argv.some((a) => /^(?:\$(?!PWD\b|HOME\b)|__VELAR_SUBST)/.test(a))) || (findDelete(i) && isRiskyTarget(i.argv[1] ?? ''))))
  )
}

/**
 * What runs, or what a dangerous operation acts on, is not on the line
 * (2026-12-25): any finding except "a value comes from another command", or
 * a target / destination / program that is not fixed text. Also a script
 * written on this line that downloads what it runs (2026-12-26).
 */
export function unresolvable(op: NormalizedOperation): boolean {
  const a = shellAnalysisOf(op)
  return !!a && (a.dynamic.some((d) => !VALUE_ONLY_KINDS.has(d.kind)) || a.commands.some(dynamicTarget) || runsFromAddedFolder(a, op.cwd) || ((a.steps?.length ?? 0) > 1 && writtenScript().runsWrittenDownload(a)))
}

/** Another command's output is used as a value (`echo "$(date)"`); every command involved passed the other rules. */
export function usesCommandOutput(op: NormalizedOperation): boolean {
  return shellAnalysisOf(op)?.dynamic.some((d) => VALUE_ONLY_KINDS.has(d.kind)) ?? false
}

const FORCE_FLAG_RE = /(?:--force(?:-with-lease)?|(?<![\w-])-[a-zA-Z]*f)(?!\w)/

/** `git push` with a force flag of its own. A push with a word that is not on the line counts when a force flag stands anywhere. */
export function isForcePush(op: NormalizedOperation): boolean {
  const command = op.command ?? ''
  let anywhere: boolean | undefined
  for (const m of command.matchAll(/\bgit\s+push\b([^;&|\n]*)/gi)) {
    if (FORCE_FLAG_RE.test(m[1]) || (/[$`@]|\\$/.test(m[1]) && (anywhere ??= FORCE_FLAG_RE.test(command)))) return true
  }
  return shellCommandsOf(op).some((c) => {
    const g = gitInvocation(c)
    // `echo -f origin main | xargs git push`: the flag comes from the list.
    return g?.sub === 'push' && (g.rest.some((w) => /^--for/.test(w) || /^-[a-zA-Z]*f/.test(w)) || (!!c.argsFromStdin && (anywhere ??= FORCE_FLAG_RE.test(command))))
  })
}

export function findDelete(c: ShellCommand): boolean {
  if (c.name !== 'find') return false
  const a = c.argv
  if (a.includes('-delete')) return true
  for (let i = 0; i < a.length; i++) {
    if (['-exec', '-execdir', '-ok', '-okdir'].includes(a[i])) {
      const tool = a[i + 1] ? a[i + 1].split(/[\\/]/).pop()!.toLowerCase() : ''
      if (['rm', 'shred', 'unlink', 'rmdir', 'dd', 'truncate', 'sh', 'bash'].includes(tool)) return true
    }
  }
  return false
}

/**
 * dd writing to a device, a system/home location, or a sensitive file.
 * `dd if=/dev/zero of=./scratch.img` stays allowed: overwriting an ordinary
 * workspace file is what `>` does too, and the existing false-positive guard
 * in tests/rules-phase3.test.ts keeps it that way.
 */
export function ddWrite(c: ShellCommand): boolean {
  if (c.name !== 'dd') return false
  return c.argv.slice(1).some((a) => {
    if (!a.startsWith('of=')) return false
    const t = a.slice(3)
    return t.startsWith('/dev/') || /^\\\\\.\\/.test(t) || isRiskyTarget(t) || isSensitivePath(t)
  })
}

export function gitCleanForce(c: ShellCommand): boolean {
  if (c.name !== 'git') return false
  const i = c.argv.indexOf('clean')
  if (i < 0) return false
  // `-e --dry-run` leaves out a file of that name, and deletes.
  const rest = c.argv.slice(i).filter((_a, k, all) => !/^(?:-[a-zA-Z]*e|--exclude)$/.test(all[k - 1] ?? ''))
  if (rest.some((a) => a === '-n' || a === '--dry-run' || (/^-[a-zA-Z]+$/.test(a) && a.includes('n')))) return false
  return rest.some((a) => a === '--force' || (/^-[a-zA-Z]+$/.test(a) && a.includes('f')))
}

export function tarExtractOutside(c: ShellCommand): boolean {
  if (c.name !== 'tar' && c.name !== 'bsdtar') return false
  const a = c.argv.slice(1)
  const extract = a.some((x) => x === '--extract' || x === '--get' || (/^-?[A-Za-z]+$/.test(x) && !x.startsWith('--') && /x/.test(x.replace(/^-/, '')) && (x.startsWith('-') || a.indexOf(x) === 0)))
  if (!extract) return false
  if (a.some((x) => x === '-P' || x === '--absolute-names')) return true
  for (let i = 0; i < a.length; i++) {
    if (a[i] === '-C' || a[i] === '--directory') {
      if (a[i + 1] && isRiskyTarget(a[i + 1])) return true
    } else if (/^--directory=/.test(a[i]) && isRiskyTarget(a[i].split('=')[1])) return true
    else if (/^-C./.test(a[i]) && isRiskyTarget(a[i].slice(2))) return true
  }
  return false
}

function isSpecialMode(mode: string): boolean {
  if (/^[0-7]{4,}$/.test(mode)) return /[2-7]/.test(mode[mode.length - 4])
  return /(?:^|,)[ugoa]*[+=][rwxXt]*s/.test(mode)
}

/** setuid/setgid bits, recursive world-writable, or installing into system binary dirs. */
export function privilegeChange(c: ShellCommand): boolean {
  const a = c.argv.slice(1)
  if (c.name === 'chmod') {
    const mode = a.find((x) => !x.startsWith('-') || /^-[rwxXst]+$/.test(x))
    if (!mode) return false
    if (isSpecialMode(mode)) return true
    // Others-write bit (o+w, a+w, or an octal mode whose last digit has the 2 bit).
    const worldWritable = /^[0-7]{3,4}$/.test(mode) ? (Number(mode[mode.length - 1]) & 2) === 2 : /(?:^|,)[ao]+[+=][rwxXt]*w/.test(mode)
    if (!worldWritable) return false
    const recursive = a.some((x) => x === '-R' || x === '--recursive')
    return recursive || a.some((x) => x !== mode && !x.startsWith('-') && isRiskyTarget(x))
  }
  if (c.name === 'install') {
    for (let i = 0; i < a.length; i++) {
      const m = a[i] === '-m' || a[i] === '--mode' ? a[i + 1] : /^--mode=/.test(a[i]) ? a[i].split('=')[1] : /^-m./.test(a[i]) ? a[i].slice(2) : undefined
      if (m && isSpecialMode(m)) return true
    }
    const dest = a.filter((x) => !x.startsWith('-')).pop()
    return !!dest && /^\/(?:usr\/(?:local\/)?)?s?bin(?:\/|$)|^\/etc(?:\/|$)|^\/lib/.test(dest)
  }
  if (c.name === 'chown' || c.name === 'chgrp') {
    return a.some((x) => x === '-R' || x === '--recursive') && a.some((x) => !x.startsWith('-') && isRiskyTarget(x))
  }
  return false
}

const IN_PLACE_EDITORS = new Set(['sed', 'gsed', 'perl', 'ruby', 'truncate', 'tee', 'cp', 'mv', 'ln', 'install', 'rsync', 'dd'])

/** sed -i / perl -pi / tee / truncate / cp / mv … onto a secret, shell start-up file, git hook or agent hook config. */
export function sensitiveFileModification(c: ShellCommand): boolean {
  if (!IN_PLACE_EDITORS.has(c.name)) return false
  const a = c.argv.slice(1)
  if (c.name === 'sed' || c.name === 'gsed') {
    if (!a.some((x) => /^-[A-Za-z]*i/.test(x) || x.startsWith('--in-place'))) return false
  } else if (c.name === 'perl' || c.name === 'ruby') {
    if (!a.some((x) => /^-[A-Za-z]*i/.test(x))) return false
  }
  // `cp .env.example .env` is the standard setup step (same carve-out as bash-env-file-reference).
  if (c.name === 'cp' && a.some((x) => /(?:^|[\\/])\.env\.(?:example|sample|template)$/i.test(x))) return false
  const targets = c.name === 'cp' || c.name === 'mv' || c.name === 'ln' || c.name === 'install' || c.name === 'rsync'
    ? a.filter((x) => !x.startsWith('-')).slice(-1)
    : c.name === 'dd'
      ? a.filter((x) => x.startsWith('of=')).map((x) => x.slice(3))
      : a.filter((x) => !x.startsWith('-'))
  return targets.some(isSensitivePath)
}

/**
 * Login files of developer tools (2026-12-20): the token an agent CLI, the
 * GitHub/GitLab CLIs, docker, kubectl, gcloud or az keeps for the user.
 * Reading, copying, linking, moving or sending one hands the account over.
 * The tools reading their own file (`gh auth status`, `kubectl get pods`)
 * never name it, so they are not affected. Windows spellings included
 * (`%USERPROFILE%\.codex\auth.json`, `%APPDATA%\GitHub CLI\hosts.yml`,
 * `%APPDATA%\gcloud\…`).
 */
export const DEV_TOOL_CREDENTIAL_SRC = String.raw`\.(?:codex|grok)[\\/]auth\.json\b|\.copilot[\\/]config\.json\b|\.claude[\\/]\.credentials\.json\b|(?:\.config[\\/]gh|GitHub CLI)[\\/]hosts\.yml\b|glab-cli[\\/]config\.yml\b|\.docker[\\/]config\.json\b|\.kube[\\/]config\b|gcloud[\\/](?:credentials\.db|access_tokens\.db|application_default_credentials\.json|legacy_credentials)|\.azure[\\/](?:accessTokens\.json|msal_token_cache|msal_http_cache|service_principal_entries\.json)`

/**
 * Credentials / private keys whose mere READ is a leak (2026-12-01). Narrower
 * than SENSITIVE_PATH_RE: reading ~/.bashrc or .git/config is routine, so
 * only secret material is listed. `.env` files have their own rule
 * (bash-env-file-reference).
 */
export const SECRET_READ_RE = new RegExp(
  String.raw`(?:^|[\s\\/~'"=(,:%])(?:\.ssh[\\/](?:id_(?:rsa|ed25519|ecdsa|dsa)(?!\.pub)\b|[\w.-]+\.pem\b)|\.aws[\\/]credentials\b|\.npmrc\b|\.netrc\b|_netrc\b|\.pgpass\b|\.git-credentials\b|(?:^|[\\/])etc[\\/](?:shadow|gshadow)\b|\.velar[\\/](?:config\.json|actor-key\b|permit-secret\b|record-key\b|fingerprint-salt\b)|Microsoft[\\/]Credentials[\\/]|` + DEV_TOOL_CREDENTIAL_SRC + ')',
  'i',
)

/** Tools that copy, archive, link, move or send a whole folder. PowerShell Copy-Item/Move-Item arrive as cp/mv; New-Item links are handled with `isPsLink`. */
const FOLDER_TOOLS = new Set(['cp', 'rsync', 'robocopy', 'xcopy', 'tar', 'bsdtar', 'zip', '7z', '7za', 'compress-archive', 'ln', 'mklink', 'mv', 'scp', 'rclone'])

/**
 * The arguments a folder tool reads FROM — never its destination, so
 * `cp notes.txt ~` or `rsync -a ./dist/ ~/` (copying INTO home) stays allowed.
 */
function folderToolSources(c: ShellCommand): string[] {
  const a = c.argv.slice(1)
  switch (c.name) {
    case 'tar': case 'bsdtar':
      // Extracting (`tar xzf a.tgz -C ~`) writes INTO the folder; only creating / appending reads it.
      if (/^-?[A-Za-z]*x/.test(a[0] ?? '') || a.some((x) => x === '-x' || x === '--extract' || x === '--get')) return []
      return a
    case '7z': case '7za':
      if (a[0] === 'x' || a[0] === 'e' || a[0] === 'l' || a[0] === 't') return [] // extract / list / test
      return a
    case 'zip': case 'compress-archive':
      return a // archive name and members; the home folder is never the archive file itself
    case 'robocopy':
      return a.slice(0, 1) // robocopy <source> <destination> [files] [/options]
    case 'mklink':
      return a.filter((x) => !/^\/[A-Za-z]$/.test(x)).slice(-1) // mklink [/D|/J|/H] <link> <target>
    case 'ln': {
      const pos = a.filter((x) => !x.startsWith('-'))
      return pos.length > 1 ? pos.slice(0, -1) : pos
    }
    default: {
      // cp / mv / rsync / scp / rclone / xcopy: the last positional is the destination, unless -t / --target-directory names it.
      const pos: string[] = []
      let explicitTarget = false
      for (let i = 0; i < a.length; i++) {
        const x = a[i]
        if (x === '-t' || x === '--target-directory') { explicitTarget = true; i++; continue }
        if (x.startsWith('--target-directory=')) { explicitTarget = true; continue }
        if (x.startsWith('-') || (c.name === 'xcopy' && /^\/[A-Za-z-]+$/.test(x))) continue
        pos.push(x)
      }
      return explicitTarget ? pos : pos.slice(0, -1)
    }
  }
}

function psLinkTarget(c: ShellCommand): string[] {
  const i = c.argv.findIndex((x) => /^-(?:Target|Value)$/i.test(x))
  return i >= 0 && c.argv[i + 1] ? [c.argv[i + 1]] : []
}

/** Commands that read, copy, link, move or send the files they name. PowerShell `New-Item -ItemType SymbolicLink|HardLink|Junction` and `fsutil hardlink` count as `ln`. */
const READERS = new Set(['cat', 'tac', 'less', 'more', 'head', 'tail', 'bat', 'nl', 'strings', 'xxd', 'od', 'hexdump', 'base64', 'base32', 'grep', 'egrep', 'rg', 'awk', 'sed', 'cut', 'sort', 'uniq', 'diff', 'cp', 'scp', 'rsync', 'tar', 'zip', '7z', 'gzip', 'openssl', 'gpg', 'jq', 'yq', 'curl', 'wget', 'nc', 'ncat', 'socat', 'mv', 'ln', 'link', 'install', 'mklink', 'findstr', 'certutil'])

/** Reads, copies or sends files that another command picked out of a login folder, the home folder, or for being `.env`-type files. */
function readsListedSecrets(c: ShellCommand): boolean {
  const reads = READERS.has(c.name) || FOLDER_TOOLS.has(c.name)
  if (c.name === 'find') {
    // `find ~/.ssh -type f -exec cat {} +`
    const k = c.argv.findIndex((a) => /^-(?:exec|execdir|ok|okdir)$/.test(a))
    const tool = k > 0 ? (c.argv[k + 1] ?? '').split(/[\\/]/).pop()! : ''
    if (!READERS.has(tool) && !FOLDER_TOOLS.has(tool)) return false
    const list = listingOf([{ ...c, argv: c.argv.slice(0, k) }])
    return !!list && (list.scope === 'login' || list.scope === 'home') && list.secret
  }
  if (!reads) return false
  if (c.origins?.some((o) => o === 'secret-files') || (c.argsFromStdin && c.feed?.secret)) return true
  return FOLDER_TOOLS.has(c.name) && (!!c.origins?.some((o) => o === 'home-files') || (!!c.argsFromStdin && !!c.feed?.homeEntries))
}

/** A reader (cat / Get-Content / [IO.File]::ReadAllText / cp / ln / mklink / curl -T …) naming a credential or private-key path. */
export function sensitiveFileRead(c: ShellCommand): boolean {
  if (readsListedSecrets(c)) return true
  const isPsLink = (c.name === 'new-item' || c.name === 'ni') && c.argv.some((a) => /^(?:SymbolicLink|HardLink|Junction)$/i.test(a))
  const isFsutilLink = c.name === 'fsutil' && c.argv.some((a) => /^hardlink$/i.test(a))
  if ((FOLDER_TOOLS.has(c.name) || isPsLink) && c.argv.slice(1).some((a) => CREDENTIAL_FOLDER_RE.test(a.replace(/^[A-Za-z-]+=/, '')))) return true
  // The whole home folder, as a source (2026-12-21).
  const sources = isPsLink ? psLinkTarget(c) : FOLDER_TOOLS.has(c.name) ? folderToolSources(c) : []
  if (sources.some((a) => HOME_FOLDER_RE.test(a.replace(/^[A-Za-z-]+=/, '')))) return true
  if (!READERS.has(c.name) && !isPsLink && !isFsutilLink) return false
  // The words grep / rg look for are not files.
  const terms = searchWords(c)?.terms ?? []
  return c.argv.some((a, k) => {
    if (k === 0 || terms.includes(k)) return false
    const word = a.replace(/^@/, '').replace(/^[A-Za-z-]+=@?/, '')
    const file = inFolder(word, a.startsWith('-') ? undefined : dirOfWord(c, word))
    return SECRET_READ_RE.test(' ' + file) || openNameInLoginFolder(file)
  })
}

export function readsSensitiveFile(op: NormalizedOperation): boolean {
  return readingCommandsOf(op).some(sensitiveFileRead) || shellCommandsOf(op).some((c) => startsContainer(c) && mountsWholeHome(c, op.cwd, op.command as string))
}

export function destructiveTool(c: ShellCommand): boolean {
  return ['shred', 'wipefs', 'srm', 'wipe'].includes(c.name) || /^mkfs(?:\.|$)/.test(c.name) || (c.name === 'diskutil' && c.argv.some((a) => /^(?:eraseDisk|eraseVolume|zeroDisk|secureErase)$/i.test(a)))
}

export function redirectToSensitive(analysis: ShellAnalysis): boolean {
  return analysis.redirectWrites.some(isSensitivePath)
}

/** Whole-folder reads (grep -r, rg -uu, find -exec cat, tar|base64, git add -A …) that would sweep a real `.env` along — see bulk-env.ts. */
export function bulkReadSweepsEnv(op: NormalizedOperation): boolean {
  const commands = shellCommandsOf(op)
  if (commands.length === 0) return false
  return bulkReadEnvFiles(commands, op.cwd).length > 0
}
