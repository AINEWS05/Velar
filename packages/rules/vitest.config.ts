import { defineConfig } from 'vitest/config'
import path from 'path'

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    setupFiles: ['tests/setup-powershell.ts'],
    projects: [
      // The speed is measured first, with no other test file next to it.
      { extends: true, test: { name: 'speed', include: ['tests/latency.test.ts'], sequence: { groupOrder: 0 } } },
      { extends: true, test: { name: 'rules', include: ['tests/**/*.test.ts'], exclude: ['tests/latency.test.ts'], sequence: { groupOrder: 1 } } },
    ],
  },
  resolve: {
    alias: {
      '@usevelar/shared': path.resolve(__dirname, '../shared/src/index.ts'),
    },
  },
})
