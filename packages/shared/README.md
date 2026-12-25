# @usevelar/shared

Shared TypeScript types and Zod schemas used by [`@usevelar/cli`](https://www.npmjs.com/package/@usevelar/cli) and [`@usevelar/rules`](https://www.npmjs.com/package/@usevelar/rules) — normalized operation types, risk levels, and the wire-level event/approval schemas that enforce Velar's no-raw-data-sent contract (an explicit allow-list; any other field is rejected, not silently dropped).

This package is an internal dependency of `@usevelar/cli` and `@usevelar/rules` and isn't meant to be installed directly — see [`@usevelar/cli`'s README](https://www.npmjs.com/package/@usevelar/cli) for what Velar is and how it works.

## License

MIT — see [LICENSE](./LICENSE).
