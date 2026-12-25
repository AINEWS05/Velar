// vitest setup: every test file gets a HOME of its own. The code under test
// keeps a key and a setting there (actor-key.ts, language.ts), and neither may
// be written into, or read from, the home folder of whoever runs the tests.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll } from 'vitest'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-test-home-'))
process.env.HOME = home
process.env.USERPROFILE = home
// Fixed, so that a test does not depend on the language of the machine.
process.env.VELAR_LANG = 'ja'

afterAll(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 }))
