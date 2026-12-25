/**
 * PostToolUse is observation only (it never stops anything), so unreadable
 * input is NOT denied there (2026-12-20, alongside hook-input-unreadable for
 * PreToolUse). Pinned here: it never throws, always exits 0, writes nothing
 * to stdout, and does not resolve a fresh pending ask from input it cannot
 * read (it cannot know which command ran). Only asks already past their TTL
 * are closed as `not_observed`, exactly as on any other call.
 */
import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { hookPostToolUseCommand } from '../src/commands/hook-post-tool-use'
import { recordPendingAsk, hasPendingAsks } from '../src/ask-evidence'

let dir = ''
afterEach(() => {
  if (dir) fs.rmSync(dir, { recursive: true, force: true })
  dir = ''
})

const stdin = (text: string) => Readable.from([text])

describe('hookPostToolUseCommand — unreadable input', () => {
  for (const [name, text] of [['empty', ''], ['not JSON', '{oops'], ['array', '[1]'], ['null', 'null'], ['no tool_name', '{"hook_event_name":"PostToolUse"}']] as const) {
    it(`${name}: exit 0, nothing on stdout, a fresh pending ask stays pending`, async () => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-post-input-'))
      const velarDir = path.join(dir, '.velar')
      recordPendingAsk(velarDir, { toolUseId: 't1', ruleId: 'shell-unresolvable', actionType: 'bash', command: 'eval "$X"' })
      const writes: string[] = []
      const orig = process.stdout.write.bind(process.stdout)
      process.stdout.write = ((c: string) => (writes.push(String(c)), true)) as typeof process.stdout.write
      try {
        expect(await hookPostToolUseCommand({ input: stdin(text), cwd: dir, config: null })).toBe(0)
      } finally {
        process.stdout.write = orig
      }
      expect(writes.join('')).toBe('')
      expect(hasPendingAsks(velarDir)).toBe(true)
      expect(fs.existsSync(path.join(velarDir, 'events.jsonl'))).toBe(false)
    })
  }
})
