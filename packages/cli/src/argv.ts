/** `--name value` or `--name=value`. Kept dependency-free: the CLI entry uses it to route before loading any command. */
export function parseFlag(argv: string[], name: string): string | undefined {
  const idx = argv.indexOf(`--${name}`)
  if (idx !== -1) return argv[idx + 1]
  const eq = argv.find((a) => a.startsWith(`--${name}=`))
  return eq ? eq.slice(name.length + 3) : undefined
}
