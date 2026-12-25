/** What one command line does to PATH (2026-12-25). Filled in by shell-analysis.ts, read by path-shadow.ts. */

export interface PathFolder {
  /** As written. */
  text: string
  /** The folder the line was in when PATH was set: `$PWD/x` stays there after a later `cd`. Same values as ShellCommand.dir. */
  setIn?: string | null
}

export interface PathState {
  /** The folders looked in before the system's own, in order. */
  folders: PathFolder[]
  /** The system's own folders follow. What comes after them does not matter for the commands every system has. */
  system: boolean
  /** Too long or too unusual to follow. */
  unclear?: true
}

const MAX_FOLDERS = 200
export const UNCLEAR_PATH: PathState = { folders: [], system: true, unclear: true }
/** Stands for the earlier value of PATH. */
const EARLIER = '\u0003'
/** Stands for the name of the folder PATH was set in (`PWD` without the folders above). */
export const FOLDER_NAME = '\u0004'

const join = (before: PathFolder[], rest: PathState | undefined): PathState => {
  if (rest?.unclear || before.length + (rest?.folders.length ?? 0) > MAX_FOLDERS) return UNCLEAR_PATH
  return rest ? { folders: [...before, ...rest.folders], system: rest.system } : { folders: before, system: true }
}

/**
 * PATH after `PATH=<value>` (`append`: `PATH+=<value>`). Variables in `value`
 * still carry the marks of the analyzer, so `${PATH:+:$PATH}` is one unit.
 */
export function pathAfter(value: string, append: boolean, before: PathState | undefined, setIn: string | null | undefined): PathState {
  let unclear = false
  /** A text used in place of a variable. Only plain names in it are followed. */
  const inPlace = (text: string): string => {
    if (/\$\{(?!\w+\})|\$\(|`/.test(text)) unclear = true
    return text.replace(/\$(?:PATH\b|\{PATH\})/g, EARLIER)
  }
  const flat = value.replace(/\u0001([^\u0001]*)\u0001/g, (_all, key: string) => {
    const own = /^PATH(?:(:?[-=?+])([\s\S]*)|(\/[\s\S]*)|[%#:^,@][\s\S]*)?$/.exec(key)
    if (own) {
      // `${PATH:+…}`: PATH is set, so the text after the `+` is used.
      if (own[1]?.endsWith('+')) return inPlace(own[2])
      // `${PATH//x/}` takes something out; with a text after the second slash it can put a folder in.
      if (own[3] !== undefined && !/^\/{1,2}(?:\\[\s\S]|[^/\\])*\/?$/.test(own[3])) unclear = true
      return EARLIER
    }
    // `${PWD%/}`, `${PWD:?}` keep the folder, `${PWD%/*}` is the one above.
    const folder = /^(PWD|HOME)\b(?:(%{1,2}\/|:?[?=-][\s\S]*)|(%\/\*)|[\s\S]+)?$/.exec(key)
    if (folder) {
      // `${HOME:+$HOME/bin:}`: HOME is set. `${PWD##*/}` is the name of the folder.
      const ifSet = /^\w+:?\+([\s\S]*)$/.exec(key)
      if (ifSet) return inPlace(ifSet[1])
      if (key === 'PWD##*/') return FOLDER_NAME
      if (key !== folder[1] && !folder[2] && !folder[3]) unclear = true
      return `$${folder[1]}${folder[3] ? '/..' : ''}`
    }
    // `${X:-evil}`: X is not set on this line.
    const instead = /^[A-Za-z_]\w*:?[-=]([\s\S]*)$/.exec(key)?.[1]
    return instead === undefined ? '$' + key : inPlace(instead)
  })
  if (unclear) return UNCLEAR_PATH
  const folders: PathFolder[] = []
  for (const part of ((append ? EARLIER : '') + flat).split(':')) {
    if (folders.length > MAX_FOLDERS) return UNCLEAR_PATH
    if (!part.includes(EARLIER)) {
      folders.push({ text: part.replace(/^~\+(?=\/|$)/, '$PWD'), setIn })
      continue
    }
    const all = join(folders, before)
    if (all.unclear || all.system) return all
    folders.splice(0, folders.length, ...all.folders)
  }
  return folders.length > MAX_FOLDERS ? UNCLEAR_PATH : { folders, system: false }
}

/** What a substitution sees: its own setting of PATH, then what the line around it had. */
export function pathInside(own: PathState | undefined, around: PathState): PathState {
  if (!own) return around
  return own.unclear || !own.system ? own : join(own.folders, around)
}
