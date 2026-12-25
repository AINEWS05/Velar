# @usevelar/rules

The local rule catalog powering [`@usevelar/cli`](https://www.npmjs.com/package/@usevelar/cli)'s pre-execution risk classification for AI coding agents.

## What is this package

`@usevelar/rules` is a synchronous, dependency-light function: given a normalized operation (an operation type plus a file path or command string), it returns a rule ID and a risk level (`allow` / `warn` / `critical`). It never reads file content or prompt text — only operation metadata. When the operation has a `cwd`, some rules look at names on the disk (which files a wildcard means, whether a folder holds a `.env`), and two ask `git` whether uncommitted changes or unmerged commits would be lost. See [`@usevelar/cli`'s README](https://www.npmjs.com/package/@usevelar/cli) for the full "what Velar sends vs. never sends" picture and how this fits into the PreToolUse hook flow.

## Usage

```ts
import { evaluate } from '@usevelar/rules'

const result = evaluate({ operationType: 'file_read', path: '/repo/.env' })
// { ruleId: 'env-file-protection', riskLevel: 'critical' }
```

You can also evaluate against a custom rule subset (useful for testing):

```ts
import { evaluate, RULES, type Rule } from '@usevelar/rules'

const onlySecretsRules: Rule[] = RULES.filter((r) => r.category === 'secrets')
evaluate(operation, onlySecretsRules)
```

## Rule catalog

71 detection rules total: 30 core rules across 6 categories (secrets, production_db, destructive_command, deploy, exfiltration, package_ci_config), plus MCP tool-call detection, WebFetch/WebSearch's secret-in-target check, Velar's own self-protection rule, three Bash-bypass rules added in 0.3.1 (`bash-env-file-reference`, `decode-and-execute`, `inline-interpreter-exec`), twelve GuardFall-hardening rules and `bulk-read-env-files` (added in 0.5.0), twelve coverage rules for git exfiltration, IaC, cloud/cluster/repository deletion and docker volumes, four rules for code that leaves in other ways or is lost in git (added in 0.5.0), and an `.env.example` allow carve-out — see `src/rules.ts`'s top-of-file comment for the exact breakdown. Also a `default-allow` fallback (not counted in the 71, since it's the absence of a match rather than a detection). Each `Rule` carries:

- `id` — stable identifier, e.g. `env-file-protection`
- `category` — one of the 6 categories above
- `name` — Japanese display name (dashboard)
- `pattern` — human-readable summary of what's matched (for docs; see `src/rules.ts` for the exact regex/logic)
- `riskLevel` — `allow` | `warn` | `critical`
- `reason` / `reason_en` — why it was stopped and what to do instead, in Japanese and in English. `@usevelar/cli` gives the agent one of the two, in the language of the person

The full table with every rule's pattern and reason is documented in [`@usevelar/cli`'s README](https://www.npmjs.com/package/@usevelar/cli#rules-30).

## Bash commands are judged as bash will run them

Every Bash/git/deploy command is tokenized with bash's lexical rules before judging (`src/shell-analysis.ts`), so `r''m -rf /`, `rm$IFS-rf$IFS/` and `{rm,-rf,/}` are seen as `rm -rf /`. The tokenizer is [`shell-quote`](https://www.npmjs.com/package/shell-quote) (pinned, MIT, no dependencies). Constructs it does not model — `$(…)`, backticks, process substitution, heredocs, line continuations, brace lists — are handled by a small quote-aware pre-scan that never evaluates them: the commands inside a substitution are analyzed and judged like any other. What decides the outcome is where the unknown part stands: as the command that runs, or as the target of a dangerous operation, it matches `shell-unresolvable` (critical); as a plain value it matches `command-output-as-value` (warn). A few outputs are known by nature (`mktemp`, `git rev-parse --show-toplevel`, `git ls-files`, a listing of `~/.ssh`) and judged as such (`src/listing.ts`). Text that is only written down — a search term, a commit message, a heredoc that goes into a file — is left out of the word search (`src/data-text.ts`). `GUARDFALL_CORPUS` and `SAFE_DEV_COMMANDS` are the regression corpus and the false-positive guard (`tests/guardfall.test.ts`).

Variables assigned earlier in the same command are tracked (`a=.en; cat ${a}v`), and when the operation carries `cwd` wildcards are expanded inside that folder (`cat .e*`).

PowerShell (`shellDialect: 'powershell'`) is normalized onto the same canonical commands by `src/powershell-analysis.ts` — aliases, backtick escapes, abbreviated parameters, `&`/`iex` with static concatenation or same-command variables, `-EncodedCommand`, `cmd /c`. It is a hand-written lexer, not a full parser: no maintained JavaScript PowerShell parser exists (the one npm candidate, `@unipty/powershell-parser`, spawns powershell.exe, which a hook must not do). Unknown content is dynamic, never guessed. `shellDialect: 'auto'` judges a command as both bash and PowerShell and keeps the stricter verdict. `KNOWN_LIMITS` lists what is deliberately not detected.

## Rule ordering is part of the contract

`evaluate()` scans the catalog top-to-bottom and returns the **first** matching rule (except that a `warn` match does not end the scan — a later `critical` overrides it) — this is deliberate, not an implementation detail. See the doc comment at the top of [`src/rules.ts`](./src/rules.ts) before reordering or inserting rules; [`tests/rules-phase3.test.ts`](./tests/rules-phase3.test.ts) enforces this ordering with regression guards.

## No-raw-data-sent contract

The local-judgement budget (1,000 warmed-up evaluations in under 50ms; about 5ms for the first evaluation in a fresh process, measured on Windows) and the "metadata only, never content" contract are both covered by tests: [`tests/rules.test.ts`](./tests/rules.test.ts) and [`tests/rules-phase3.test.ts`](./tests/rules-phase3.test.ts) (includes the performance benchmark). The end-to-end wire-level enforcement of this contract (rejecting any field outside the allow-list) lives in `@usevelar/cli`'s zero-knowledge-contract test suite (the real, internal name of that specific test file — see the [package page](https://www.npmjs.com/package/@usevelar/cli)).

## Development

```bash
pnpm install
pnpm --filter @usevelar/rules build
pnpm --filter @usevelar/rules test
```

## License

MIT — see [LICENSE](./LICENSE).
