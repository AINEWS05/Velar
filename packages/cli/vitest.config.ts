import { defineConfig } from 'vitest/config'
import path from 'path'

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    // @usevelar/rules is aliased to its sources: hand it the lazily loaded PowerShell analyzer (rules/src/powershell-lazy.ts).
    setupFiles: ['tests/setup-home.ts', 'tests/setup-powershell.ts'],
    include: ['tests/**/*.test.ts'],
    // Heavy end-to-end runs through the installed hooks: `pnpm test:verify` (own CI job).
    exclude: ['tests/heavy/**', '**/node_modules/**'],
    testTimeout: 10000,
  },
  resolve: {
    alias: {
      '@usevelar/shared': path.resolve(__dirname, '../shared/src/index.ts'),
      '@usevelar/rules': path.resolve(__dirname, '../rules/src/index.ts'),
    },
  },
})
