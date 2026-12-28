# @usevelar/shared

Shared TypeScript types and Zod schemas used by [`@usevelar/cli`](https://www.npmjs.com/package/@usevelar/cli) and [`@usevelar/rules`](https://www.npmjs.com/package/@usevelar/rules) — normalized operation types, risk levels, and the wire-level event schemas that enforce Velar's no-raw-data-sent contract (an explicit allow-list; any other field is rejected, not silently dropped). The approval schemas that it still exports belong to 0.4.x and earlier; from 0.5.0 Velar asks nobody for approval.

This package is an internal dependency of `@usevelar/cli` and `@usevelar/rules` and isn't meant to be installed directly — see [`@usevelar/cli`'s README](https://www.npmjs.com/package/@usevelar/cli) for what Velar is and how it works.

## License

MIT — see [LICENSE](./LICENSE).
