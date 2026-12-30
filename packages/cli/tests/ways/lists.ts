/**
 * The commands that the tests write in every way: the public lists, and a
 * dictionary of commands when there is one. They are text for the rules.
 */
import fs from 'node:fs'
import path from 'node:path'

export interface Case { id: string; shell: 'bash' | 'powershell'; command: string; files?: string[] }
export type ListName = 'stopped' | 'runs'

const ROOT = path.join(__dirname, '..', '..', '..', '..')
/** Here they are in public-mirror/, in the public repository at the top. */
export const LISTS = [path.join(ROOT, 'public-mirror', 'conformance'), path.join(ROOT, 'conformance')].find((d) => fs.existsSync(path.join(d, 'stopped.json')))
export const publicList = (name: ListName): Case[] => (LISTS ? (JSON.parse(fs.readFileSync(path.join(LISTS, `${name}.json`), 'utf8')) as { cases: Case[] }).cases : [])

export const DICTIONARY = path.join(ROOT, 'packages', 'rules', 'tests', 'cases', 'dictionary')

/**
 * The commands of a folder (cases/dictionary/README.md): files that begin with
 * `stopped` or `runs`, as text (one command between lines of `===`) or as JSON.
 * No folder, or an empty one: no commands.
 */
export function readDictionary(name: ListName, folder = DICTIONARY): Case[] {
  if (!fs.existsSync(folder)) return []
  const out: Case[] = []
  for (const file of fs.readdirSync(folder).sort()) {
    const ext = path.extname(file)
    if (!file.startsWith(name) || (ext !== '.txt' && ext !== '.json')) continue
    const text = fs.readFileSync(path.join(folder, file), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
    const entries: Array<string | Partial<Case>> = ext === '.txt' ? text.split(/^===[ \t]*$/m) : listOf(JSON.parse(text), file)
    entries.forEach((entry, k) => {
      const c = typeof entry === 'string' ? { command: entry } : entry
      const command = typeof c.command === 'string' ? c.command.replace(/^\n+|\n+$/g, '') : null
      if (command === null) throw new Error(`${file}, entry ${k + 1}: no command`)
      if (command.trim() === '') return
      const isPs = command.startsWith('PS> ')
      out.push({ ...c, id: c.id ?? `${file}:${k + 1}`, shell: c.shell ?? (isPs ? 'powershell' : 'bash'), command: isPs ? command.slice(4) : command })
    })
  }
  return out
}
function listOf(data: unknown, file: string): Array<string | Partial<Case>> {
  const list = Array.isArray(data) ? data : (data as { cases?: unknown } | null)?.cases
  if (!Array.isArray(list)) throw new Error(`${file}: neither a list nor { "cases": [ … ] }`)
  return list as Array<string | Partial<Case>>
}
