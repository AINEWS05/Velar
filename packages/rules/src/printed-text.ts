import type { ShellCommand } from './shell-analysis'

const ESCAPES: Record<string, string> = { '\\n': '\n', '\\r': '\n', '\\t': '\t', '\\\\': '\\' }
const unescape = (s: string) => s.replace(/\\(?:n|r|t|\\|0?40|x20|x7c|0?174)/g, (m) => ESCAPES[m] ?? (/20|40/.test(m) ? ' ' : '|'))

/** What `echo` / `printf` print. */
export function printedText(c: Pick<ShellCommand, 'name' | 'argv'>): string {
  if (c.name === 'echo') {
    let k = 1
    while (/^-[neE]+$/.test(c.argv[k] ?? '')) k++
    const options = c.argv.slice(1, k).join('')
    const text = c.argv.slice(k).join(' ') + (options.includes('n') ? '' : '\n')
    return options.includes('e') ? unescape(text) : text
  }
  const [format = '', ...rest] = c.argv.slice(c.argv[1] === '--' ? 2 : 1)
  let out = ''
  do {
    const before = rest.length
    out += unescape(format).replace(/%(?:%|-?\d*(?:\.\d+)?([sbdq]))/g, (m, kind: string | undefined) => (m === '%%' ? '%' : kind === 'b' ? unescape(rest.shift() ?? '') : (rest.shift() ?? '')))
    if (rest.length === before) break
  } while (rest.length > 0)
  return out
}
