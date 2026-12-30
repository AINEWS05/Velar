/** `--name value` or `--name=value`. Kept dependency-free: the CLI entry uses it to route before loading any command. */
export function parseFlag(argv: string[], name: string): string | undefined {
  const idx = argv.indexOf(`--${name}`)
  if (idx !== -1) return argv[idx + 1]
  const eq = argv.find((a) => a.startsWith(`--${name}=`))
  return eq ? eq.slice(name.length + 3) : undefined
}

/** `velar version`, `--version` or `-v`. */
export const asksForVersion = (argv: string[]): boolean => ['version', '--version', '-v'].includes(argv[0])

const isHelp = (w: string | undefined): boolean => w === '--help' || w === '-h'

/**
 * `--help` or `-h` anywhere on the line: then nothing is done but showing the
 * help. Of `velar explain ls --help` it belongs to the command that is judged.
 */
export function asksForHelp(argv: string[]): boolean {
  if (argv[0] === 'explain') return isHelp(argv[argv[1] === '--json' ? 2 : 1])
  const end = argv.indexOf('--')
  return (end === -1 ? argv : argv.slice(0, end)).some(isHelp)
}
