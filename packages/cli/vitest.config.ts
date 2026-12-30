import { defineConfig } from 'vitest/config'
import path from 'path'

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    // @usevelar/rules is aliased to its sources: hand it the parts that are loaded on first use (rules/src/powershell-lazy.ts, on-demand.ts).
    setupFiles: ['tests/setup-home.ts', 'tests/setup-agents.ts', 'tests/setup-powershell.ts'],
    include: ['tests/**/*.test.ts'],
    // Heavy end-to-end runs through the installed hooks: `pnpm test:verify` (own CI job).
    exclude: ['tests/heavy/**', '**/node_modules/**'],
    testTimeout: 10000,
  },
  resolve: {
    alias: [
      // The hooks take single files of the package, without zod (src/log.ts).
      { find: /^@usevelar\/shared\/dist\/([\w-]+)$/, replacement: path.resolve(__dirname, '../shared/src') + '/$1.ts' },
      { find: /^@usevelar\/shared$/, replacement: path.resolve(__dirname, '../shared/src/index.ts') },
      { find: /^@usevelar\/rules\/dist\/([\w-]+)$/, replacement: path.resolve(__dirname, '../rules/src') + '/$1.ts' },
      { find: /^@usevelar\/rules$/, replacement: path.resolve(__dirname, '../rules/src/index.ts') },
    ],
  },
})
