import { defineConfig } from 'vitest/config'
import path from 'path'

// `pnpm test:verify`: only the heavy runs through the real installed hooks
// (one hook process per case per event). Standalone on purpose: mergeConfig
// would concatenate `include`/`exclude` with vitest.config.ts.
export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    // @usevelar/rules is aliased to its sources: hand it the parts that are loaded on first use (rules/src/powershell-lazy.ts, on-demand.ts).
    setupFiles: ['tests/setup-home.ts', 'tests/setup-powershell.ts'],
    testTimeout: 300_000,
    projects: [
      // The time of a hook is measured first, with no other test file next to it.
      { extends: true, test: { name: 'time', include: ['tests/heavy/hook-time.test.ts'], sequence: { groupOrder: 0 } } },
      { extends: true, test: { name: 'verify', include: ['tests/heavy/**/*.test.ts'], exclude: ['tests/heavy/hook-time.test.ts'], sequence: { groupOrder: 1 } } },
    ],
  },
  resolve: {
    alias: [
      { find: /^@usevelar\/shared\/dist\/([\w-]+)$/, replacement: path.resolve(__dirname, '../shared/src') + '/$1.ts' },
      { find: /^@usevelar\/shared$/, replacement: path.resolve(__dirname, '../shared/src/index.ts') },
      { find: /^@usevelar\/rules\/dist\/([\w-]+)$/, replacement: path.resolve(__dirname, '../rules/src') + '/$1.ts' },
      { find: /^@usevelar\/rules$/, replacement: path.resolve(__dirname, '../rules/src/index.ts') },
    ],
  },
})
