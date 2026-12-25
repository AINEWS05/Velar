import { emitCodexPolicy, CODEX_PROFILES, type CodexProfileId } from '../codex-policy'
import { ownCliVersion } from '../cli-version'

/**
 * `velar codex-init --emit-policy [--out <file>] [--profile safe|dev]` —
 * writes Codex execpolicy rules generated from Velar's rules (default
 * .velar/codex-policy/velar.rules) and PRINTS the proposed .codex/config.toml
 * changes for the "safe" and "dev" profiles (or only the one named). It never
 * writes into a .codex folder and never edits config.toml.
 */
export function codexEmitPolicyCommand(cwd: string = process.cwd(), out?: string, profile?: string, log: (s: string) => void = console.log): number {
  if (profile !== undefined && !(profile in CODEX_PROFILES)) {
    console.error(`✖ Unknown --profile "${profile}". Use safe or dev (or omit it to see both).`)
    return 1
  }
  try {
    const r = emitCodexPolicy(cwd, ownCliVersion(), out)
    log(`✔ Codex rules written to ${r.rulesPath}`)
    log('')
    log('Proposed Codex settings (shown only — nothing was changed). Pick ONE profile:')
    const ids = (profile ? [profile] : ['safe', 'dev']) as CodexProfileId[]
    for (const id of ids) {
      log('')
      log(`[${id}] ${CODEX_PROFILES[id].title}`)
      log(r.configDiffs[id])
    }
    log('')
    log('  safe: no network from commands — more approval prompts (installs, downloads, pushes),')
    log('        and a command cannot send your files out without one.')
    log('  dev:  network allowed — fewer prompts, but a command can send data out without asking;')
    log('        only the workspace write limit and the rules remain.')
    log('')
    log('To apply, after reviewing:')
    log('  1. Copy the rules file to <repo>/.codex/rules/velar.rules (loaded only when you trust the project)')
    log('     or to ~/.codex/rules/velar.rules (all projects).')
    log('  2. Edit config.toml as shown for the profile you chose.')
    log('  3. Restart Codex, then run `velar verify --target codex`.')
    log('Limits: Codex rules are experimental and match only an exact argv prefix; a command inside a')
    log('`bash -lc "…"` script that Codex does not split is not seen by them. The sandbox settings carry')
    log('the protection. Velar\'s Codex hook still cannot stop Bash (Codex ignores exit 2 for Bash).')
    return 0
  } catch (err) {
    console.error(`✖ ${err instanceof Error ? err.message : String(err)}`)
    return 1
  }
}
