import { describe, it, expect, vi, beforeEach } from 'vitest'
import { EventEmitter } from 'node:events'

/**
 * Regression coverage for the 2026-09-20 process-hang fix: createTtyPrompter()
 * opened /dev/tty (or CONIN$/CONOUT$ on Windows) as fs streams and wrapped
 * them in a readline.Interface, but only ever called rl.close() — never
 * closing the underlying streams themselves. rl.close() does not close
 * streams passed into it (documented readline behavior), and a live tty
 * device never hits natural EOF the way a regular file would, so the
 * streams' fds stayed open as live libuv handles. index.ts's entrypoint
 * only sets process.exitCode (never calls process.exit()), so a leaked
 * handle here silently kept the whole `velar hook pre-tool-use` process
 * alive after the user had already answered an approve/deny prompt.
 *
 * createTtyPrompter() itself can't be exercised directly in CI (it requires
 * a real attached console — fs.openSync('/dev/tty'/'CONIN$') throws in a
 * headless test runner), so this mocks node:fs and node:readline to test
 * the actual defect: does answering the question destroy the streams it
 * created, or only close the readline.Interface wrapping them?
 */

const fakeInput = Object.assign(new EventEmitter(), { destroy: vi.fn(), destroyed: false })
const fakeOutput = Object.assign(new EventEmitter(), { destroy: vi.fn(), destroyed: false })
let questionCallback: ((answer: string) => void) | null = null
const fakeRl = { question: vi.fn((_q: string, cb: (a: string) => void) => { questionCallback = cb }), close: vi.fn() }

vi.mock('node:fs', () => ({
  default: {
    openSync: vi.fn(() => 1),
    createReadStream: vi.fn(() => fakeInput),
    createWriteStream: vi.fn(() => fakeOutput),
  },
}))
vi.mock('node:readline', () => ({
  default: { createInterface: vi.fn(() => fakeRl) },
}))

describe('createTtyPrompter — stream cleanup (regression: 2026-09-20 process-hang fix)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    questionCallback = null
  })

  it('destroys the input and output streams after the question is answered, not just the readline.Interface', async () => {
    const { createTtyPrompter } = await import('../src/approval')
    const prompter = createTtyPrompter()
    expect(prompter).not.toBeNull()

    const pending = prompter!.confirm('Allow? [y/N] ')
    expect(questionCallback).not.toBeNull()
    questionCallback!('y')
    const answer = await pending

    expect(answer).toBe('y')
    expect(fakeRl.close).toHaveBeenCalledTimes(1)
    // The actual regression: these two used to never be called at all.
    expect(fakeInput.destroy).toHaveBeenCalledTimes(1)
    expect(fakeOutput.destroy).toHaveBeenCalledTimes(1)
  })
})
