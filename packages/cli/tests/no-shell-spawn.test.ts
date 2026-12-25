import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

/**
 * Guard against re-introducing shell-parsed child processes (DEP0190 and
 * argument injection via cmd.exe / sh). Launch commands by name through
 * src/safe-spawn.ts (spawnCommandSync) instead.
 */
const ROOT = path.resolve(__dirname, '..')
const SCAN_DIRS = ['src', 'scripts']

function sourceFiles(): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name)
      if (e.isDirectory()) walk(full)
      else if (/\.(c|m)?[jt]s$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(full)
    }
  }
  for (const d of SCAN_DIRS) walk(path.join(ROOT, d))
  return out
}

/** Strips comments so explanatory text like "never use `shell: true`" is allowed. */
function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\'"`])\/\/.*$/gm, '$1')
}

type Rule = { id: string; re: RegExp; why: string }
const RULES: Rule[] = [
  { id: 'shell-option', re: /\bshell\s*:(?!\s*false\b)/, why: 'child process `shell:` option other than literal false' },
  { id: 'shell-shorthand', re: /[{,]\s*shell\s*[,}]/, why: '`{ shell }` shorthand' },
  { id: 'exec', re: /\b(?:exec|execSync)\s*\(\s*[^)]/, why: 'child_process exec/execSync always runs a shell' },
  { id: 'cmd-c', re: /['"`](?:cmd|cmd\.exe)['"`]\s*,\s*\[\s*['"`]\/[cCkK]['"`]/, why: 'spawning cmd.exe /c re-parses arguments' },
]

describe('no shell-parsed child processes in the CLI', () => {
  const files = sourceFiles()

  it('scans a non-trivial set of files', () => {
    expect(files.length).toBeGreaterThan(20)
  })

  for (const rule of RULES) {
    it(`no ${rule.why}`, () => {
      const hits: string[] = []
      for (const f of files) {
        const lines = code(fs.readFileSync(f, 'utf8')).split('\n')
        lines.forEach((line, i) => {
          // RegExp.exec / string.exec-like method calls are not child_process.exec.
          if (rule.id === 'exec' && /\.\s*exec\s*\(/.test(line) && !/\b(?:exec|execSync)\s*\(/.test(line.replace(/\.\s*exec\s*\(/g, ''))) return
          if (rule.re.test(line)) hits.push(`${path.relative(ROOT, f)}:${i + 1}: ${line.trim()}`)
        })
      }
      expect(hits, `Use spawnCommandSync from src/safe-spawn.ts instead:\n${hits.join('\n')}`).toEqual([])
    })
  }

  it('does not import exec/execSync/execFile with shell from child_process', () => {
    const hits = files.filter((f) => /import\s*\{[^}]*\bexec(?:Sync)?\b[^}]*\}\s*from\s*['"](?:node:)?child_process['"]/.test(fs.readFileSync(f, 'utf8')))
    expect(hits.map((f) => path.relative(ROOT, f))).toEqual([])
  })

  it('the detector itself catches the patterns it is meant to catch', () => {
    const bad = [
      "spawnSync('x', a, { shell: true })",
      "spawnSync('x', a, { shell: process.platform === 'win32' })",
      "spawnSync('x', a, { cwd, shell })",
      "execSync('git status')",
      "spawn('cmd', ['/c', 'start', url])",
    ]
    for (const b of bad) expect(RULES.some((r) => r.re.test(code(b))), b).toBe(true)
    const ok = ["spawnSync('x', a, { shell: false })", '// never use shell: true here', 'const m = RE.exec(text)']
    for (const g of ok) {
      const line = code(g)
      const flagged = RULES.some((r) => r.re.test(line) && !(r.id === 'exec' && /\.\s*exec\s*\(/.test(line)))
      expect(flagged, g).toBe(false)
    }
  })
})
