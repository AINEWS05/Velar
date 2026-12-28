# Moving from `@velar-dev/cli`

[日本語](./moving.ja.md) · [Back to the README](../README.md)

From 0.5.0, Velar is published as `@usevelar/cli` (with `@usevelar/rules` and `@usevelar/shared`). We lost access to the npm account that owns `@velar-dev`, so we cannot update the old packages, security fixes included, or mark them as deprecated.

Run this in each project where you use Velar:

```bash
npx @usevelar/cli@latest init            # Claude Code
npx @usevelar/cli@latest codex-init      # if you use Codex
```

The new CLI finds the hook of the old package and replaces it. After that, `npx @usevelar/cli@latest doctor` should no longer say that a hook "still runs the old package".

From 0.7.0 Velar stops an AI that runs `init` under the old name, with any version or none: it would put 0.4.7 or older in the place of the new hook.

Your settings, the `velar` command and the `~/.velar/` folder stay the same. Old copies under `~/.velar/vendor/` are not deleted; remove them once no project uses them.

New versions are published from GitHub Actions with npm trusted publishing, so each one carries a provenance attestation that links it to this repository.
