/**
 * Package names (2026-12-21). The CLI was published as `@velar-dev/cli`
 * up to 0.4.7; from 0.5.0 it is `@usevelar/cli` (with `@usevelar/rules`
 * and `@usevelar/shared`). The old npm account that owns `@velar-dev` can no
 * longer be signed into, so `@velar-dev/*` will never be updated again — not
 * even marked deprecated.
 *
 * Projects initialised with the old package still carry hook commands that
 * point at `~/.velar/vendor/<version>/node_modules/@velar-dev/cli/dist/index.js`.
 * Those must still be recognised as Velar's own (so `init` rewrites them,
 * `uninstall` removes them and `doctor` reports them), and doctor tells the
 * user to switch.
 */
export const CLI_PACKAGE = '@usevelar/cli'
export const LEGACY_CLI_PACKAGE = '@velar-dev/cli'

/** Regex source for the npm scope of either name, e.g. inside `node_modules[\\/]` + this + `[\\/]cli`. */
export const VELAR_SCOPE_SRC = '@(?:usevelar|velar-dev)'

/** A hook command that runs the vendored CLI of either name. */
export const VENDORED_CLI_ENTRY_RE = new RegExp(String.raw`node_modules[\\/]` + VELAR_SCOPE_SRC + String.raw`[\\/]cli[\\/]dist[\\/]index\.js`)

/** A hook command that runs the OLD package (installed by @velar-dev/cli 0.4.x or earlier). */
export const LEGACY_VENDORED_CLI_ENTRY_RE = /node_modules[\\/]@velar-dev[\\/]cli[\\/]dist[\\/]index\.js/

/** The command a user runs to install or upgrade, in every message. */
export const UPGRADE_COMMAND = `npx ${CLI_PACKAGE}@latest init`

/**
 * For a project that somebody else made (0.8.1). With a `node` in its
 * node_modules/.bin, npx starts every package with that one (measured with npm
 * 11.21.3, 2027-01-01), before a line of Velar runs. So Velar can only say it.
 */
export const NOT_WITH_NPX = {
  ja: `人が作ったプロジェクトの中では npx を使わず、npm install -g ${CLI_PACKAGE}@latest で入れた velar を使ってください。`,
  en: `In a project that somebody else made, do not use npx: use velar, installed with \`npm install -g ${CLI_PACKAGE}@latest\`.`,
}
