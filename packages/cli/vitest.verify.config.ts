import { defineConfig } from 'vitest/config'
import path from 'path'

// `pnpm test:verify`: only the heavy runs through the real installed hooks
// (one hook process per case per event). Standalone on purpose: mergeConfig
// would concatenate `include`/`exclude` with vitest.config.ts.
export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    // @usevelar/rules is aliased to its sources: hand it the lazily loaded PowerShell analyzer (rules/src/powershell-lazy.ts).
    setupFiles: ['tests/setup-home.ts', 'tests/setup-powershell.ts'],
    include: ['tests/heavy/**/*.test.ts'],
    testTimeout: 300_000,
  },
  resolve: {
    alias: {
      '@usevelar/shared': path.resolve(__dirname, '../shared/src/index.ts'),
      '@usevelar/rules': path.resolve(__dirname, '../rules/src/index.ts'),
    },
  },
})
