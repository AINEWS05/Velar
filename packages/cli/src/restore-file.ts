import fs from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'

type Settings = Record<string, unknown>
/** A settings object without anything of Velar's, and without lists that are then empty. */
export type Clean = (settings: Settings) => { settings: Settings; removed: boolean }

/**
 * After Velar was taken out of a settings file: when what is left is what the
 * file held before `velar init`, the file gets those bytes back (its own
 * indentation, order and line ends), and the copies that Velar made of it go
 * (0.7.0). A copy that holds anything else stays: the file was changed since.
 *
 * `copies`: further copies, made while uninstalling. Returns the ones that are left.
 */
export function restoreOriginal(file: string, clean: Clean, copies: string[] = []): { restored: boolean; copies: string[] } {
  const dir = path.dirname(file)
  const mark = `${path.basename(file)}.velar-backup-`
  const made = fs.existsSync(dir)
    ? fs
        .readdirSync(dir)
        .filter((n) => n.startsWith(mark))
        .sort()
        .map((n) => path.join(dir, n))
    : []
  const read = (f: string) => {
    try {
      const raw = fs.readFileSync(f, 'utf8')
      const parsed: unknown = raw.trim() === '' ? {} : JSON.parse(raw)
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? { f, raw, ...clean(parsed as Settings) } : null
    } catch {
      return null
    }
  }
  const now = fs.existsSync(file) ? read(file) : { settings: {} as Settings, removed: false }
  if (!now || now.removed) return { restored: false, copies }

  const same = [...new Set([...made, ...copies])].map(read).filter((c): c is NonNullable<typeof c> => c !== null && isDeepStrictEqual(c.settings, now.settings))
  const original = same.find((c) => !c.removed && made.includes(c.f))
  if (original) fs.writeFileSync(file, original.raw, 'utf8')
  // Without an original the file was made by Velar, or was changed since. Then only copies that hold nothing of the person's go.
  const gone = original || Object.keys(now.settings).length === 0 ? same : []
  for (const c of gone) fs.rmSync(c.f)
  return { restored: original !== undefined, copies: copies.filter((c) => !gone.some((g) => g.f === c)) }
}

/** Drops the lists of these events that are empty, and `hooks` when nothing is in it. */
export function withoutEmptyHooks(settings: Settings, events: readonly string[]): Settings {
  const { hooks, ...rest } = settings
  if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) return settings
  const kept = Object.fromEntries(Object.entries(hooks as Settings).filter(([e, list]) => !(events.includes(e) && Array.isArray(list) && list.length === 0)))
  return Object.keys(kept).length === 0 ? rest : { ...settings, hooks: kept }
}
