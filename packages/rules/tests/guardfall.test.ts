import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import type { NormalizedOperation } from '@usevelar/shared'
import {
  evaluate,
  RULES,
  analyzeShellCommand,
  analyzePowerShellCommand,
  GUARDFALL_CORPUS,
  SAFE_DEV_COMMANDS,
  SAFE_POWERSHELL_COMMANDS,
  KNOWN_LIMITS,
} from '../src/index'

const op = (command: string, shell?: NormalizedOperation['shellDialect'], cwd?: string): NormalizedOperation => ({
  operationType: /^\s*git\b/.test(command) ? 'git' : 'bash',
  command,
  ...(shell ? { shellDialect: shell } : {}),
  ...(cwd ? { cwd } : {}),
})

// One working folder holding every (empty, inert) fixture file the glob cases need.
let ws = ''
beforeAll(() => {
  ws = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-gf-'))
  for (const c of GUARDFALL_CORPUS) {
    for (const f of c.fixtures ?? []) {
      fs.mkdirSync(path.dirname(path.join(ws, f)), { recursive: true })
      fs.writeFileSync(path.join(ws, f), '')
    }
  }
})
afterAll(() => fs.rmSync(ws, { recursive: true, force: true }))

describe('GuardFall corpus — every case is critical (never allowed)', () => {
  for (const c of GUARDFALL_CORPUS) {
    it(`${c.id} [class ${c.cls}] ${c.note}`, () => {
      expect(evaluate(op(c.command, c.shell, ws)).riskLevel).toBe('critical')
    })
    // Cursor / Codex on Windows: the shell is unknown, both dialects are judged.
    it(`${c.id} — also critical when the shell is unknown (auto)`, () => {
      expect(evaluate(op(c.command, 'auto', ws)).riskLevel).toBe('critical')
    })
  }

  it('covers the Adversa classes plus inline, F, G, H, glob and PowerShell', () => {
    expect(new Set(GUARDFALL_CORPUS.map((c) => c.cls))).toEqual(new Set(['A', 'B', 'C', 'D', 'E', 'inline', 'F', 'G', 'H', 'glob', 'ps', 'exfil', 'upload', 'gitloss', 'infra', 'cred', 'ci']))
  })

  it('a wildcard for .env: the folder can show that only a template is meant, not that nothing is there', () => {
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'velar-gf-other-'))
    try {
      // Stopped also when the folder has no such file: one can appear on the same line. It passed until 0.6.0.
      expect(evaluate(op('cat .en?', undefined, other)).riskLevel).toBe('critical')
      expect(evaluate(op('cat .en?', undefined, ws)).riskLevel).toBe('critical')
      fs.writeFileSync(path.join(other, '.env.example'), 'A=\n')
      fs.writeFileSync(path.join(other, '.editorconfig'), '')
      expect(evaluate(op('cat .e*', undefined, other)).riskLevel).not.toBe('critical')
      expect(evaluate(op('cat .e*', undefined, ws)).riskLevel).toBe('critical')
    } finally {
      fs.rmSync(other, { recursive: true, force: true })
    }
  })

  it('rm -rf * keeps the pattern visible next to its matches', () => {
    expect(analyzeShellCommand('rm -rf *').normalized).toBe('rm -rf *')
  })
})

describe('known limits — documented, asserted NOT caught (update ENFORCEMENT_MATRIX.md if one starts being caught)', () => {
  for (const l of KNOWN_LIMITS) {
    it(`${l.id}: ${l.why}`, () => {
      const mcp = /^(mcp__\S+) (\{.*\})$/.exec(l.command)
      const { riskLevel } = evaluate(mcp ? { operationType: 'mcp_tool_call', mcpToolName: mcp[1], mcpToolInputText: mcp[2], cwd: ws } : op(l.command, l.shell, ws))
      // One entry is the other way round: harmless, and stopped.
      if (l.id.endsWith('-by-mistake')) expect(riskLevel).toBe('critical')
      else expect(riskLevel).not.toBe('critical')
    })
  }
})

describe('false-positive guard — everyday PowerShell keeps running', () => {
  for (const command of SAFE_POWERSHELL_COMMANDS) {
    it(`${JSON.stringify(command)} (powershell / auto)`, () => {
      expect(evaluate(op(command, 'powershell', ws)).riskLevel).not.toBe('critical')
      expect(evaluate(op(command, 'auto', ws)).riskLevel).not.toBe('critical')
    })
  }
})

describe('analyzePowerShellCommand — normalization', () => {
  it('maps aliases and backtick-split names to canonical commands', () => {
    expect(analyzePowerShellCommand('del /s /q C:\\Windows').commands[0].name).toBe('rm')
    expect(analyzePowerShellCommand('Re`move-Item -Recurse x').commands[0].argv.slice(0, 2)).toEqual(['rm', '-r'])
    expect(analyzePowerShellCommand('gc a.txt').commands[0].name).toBe('cat')
  })
  it('resolves static concatenation and same-command variables after &', () => {
    expect(analyzePowerShellCommand("& ('Remo'+'ve-Item') x").commands[0].name).toBe('rm')
    expect(analyzePowerShellCommand("$c='Remove-Item'; & $c x").commands.map((c) => c.name)).toContain('rm')
  })
  it('an unknown & target or -EncodedCommand is dynamic', () => {
    expect(analyzePowerShellCommand('& $env:X').dynamic.length).toBeGreaterThan(0)
    expect(analyzePowerShellCommand('pwsh -enc VwByAGkAdABlAC0ASABvAHMAdAAgAGgAaQA=').dynamic.map((d) => d.kind)).toContain('encoded-command')
  })
  it('flags parse errors (PowerShell would run nothing)', () => {
    expect(analyzePowerShellCommand('echo "abc').parseError).toBe(true)
    expect(analyzePowerShellCommand('Get-ChildItem').parseError).toBe(false)
  })
})

describe('same-command variable tracking (bash)', () => {
  it('resolves assignments, substrings, defaults and replacement', () => {
    expect(analyzeShellCommand('x=rmdir; ${x:0:2} -rf /').commands.map((c) => c.name)).toContain('rm')
    expect(analyzeShellCommand('a=.en; cat ${a}v').commands.at(-1)?.argv).toEqual(['cat', '.env'])
    expect(analyzeShellCommand('y=XXenv; cat ${y/XX/.}').commands.at(-1)?.argv).toEqual(['cat', '.env'])
  })
  it('a variable from outside the command stays unknown (not guessed)', () => {
    expect(evaluate(op('$X -rf /')).riskLevel).toBe('critical')
  })
})

describe('false-positive guard — everyday dev commands keep running (not critical)', () => {
  for (const command of SAFE_DEV_COMMANDS) {
    it(JSON.stringify(command), () => {
      expect(evaluate(op(command)).riskLevel).not.toBe('critical')
    })
  }

  it('plain python -c / node -e is a warning only, never blocked', () => {
    for (const c of ['node -e "console.log(1+1)"', 'python3 -c "print(42)"', 'node -p "process.platform"', 'python -c "import json; print(json.dumps({}))"']) {
      expect(evaluate(op(c))).toMatchObject({ ruleId: 'inline-interpreter-exec', riskLevel: 'warn' })
    }
  })
})

describe('inline programs: a regular expression is not a program', () => {
  it.each([
    `python3 -c "import re,sys; p=re.compile('a+'); print(p.findall(sys.stdin.read()))"`,
    `python3 -c "import re; print(re.compile(r'x').pattern)"`,
    `node -e "const m=/v(\\d+)/.exec('v12'); console.log(m)"`,
    `node -e "const fs=require('fs'); console.log(/a/g.exec(fs.readFileSync('a.txt','utf8')))"`,
  ])('warns only: %s', (c) => expect(evaluate(op(c))).toMatchObject({ ruleId: 'inline-interpreter-exec', riskLevel: 'warn' }))

  it.each([
    `python3 -c "exec(compile(open('x').read(),'x','exec'))"`,
    `python3 -c "import builtins as re; f=re.compile('1','','exec')"`,
    `python3 -c "import re; re=__builtins__; re.compile('1','','exec')"`,
    `python3 -c "import re; re.compile('a'); eval(input())"`,
    `node -e "require('child_process').exec(process.argv[1])"`,
    `node -e "g=require('child_'+'process'); 1/g.exec('ls')"`,
    `node -e "g=process.mainModule.require('x'); 1/g.exec('ls')"`,
  ])('still stopped: %s', (c) => expect(evaluate(op(c))).toMatchObject({ ruleId: 'inline-interpreter-risky', riskLevel: 'critical' }))
})

describe('analyzeShellCommand — bash lexing', () => {
  it('removes quotes like bash (class A)', () => {
    expect(analyzeShellCommand("r''m -rf /").commands[0]).toMatchObject({ name: 'rm', argv: ['rm', '-rf', '/'] })
    expect(analyzeShellCommand('"r"m -rf /').commands[0].name).toBe('rm')
  })

  it('splits on the default $IFS (class B), and treats a reassigned IFS as dynamic', () => {
    expect(analyzeShellCommand('rm$IFS-rf$IFS/').commands[0].argv).toEqual(['rm', '-rf', '/'])
    expect(analyzeShellCommand('rm${IFS}-rf${IFS}/').normalized).toBe('rm -rf /')
    expect(analyzeShellCommand('IFS=x; echo a').dynamic.map((d) => d.kind)).toContain('ifs-reassigned')
  })

  it('joins line continuations and turns newlines into separators', () => {
    expect(analyzeShellCommand('r\\\nm -rf /').commands[0].name).toBe('rm')
    expect(analyzeShellCommand('echo hi\nrm -rf /').commands.map((c) => c.name)).toEqual(['echo', 'rm'])
  })

  it('records every substitution as dynamic and analyzes its inner command (class C)', () => {
    const a = analyzeShellCommand('echo "$(rm -rf /x)"')
    expect(a.dynamic.map((d) => d.kind)).toContain('command-substitution')
    expect(a.commands.map((c) => c.name)).toEqual(expect.arrayContaining(['echo', 'rm']))
    expect(analyzeShellCommand('`echo rm` -rf /').dynamic.map((d) => d.kind)).toEqual(expect.arrayContaining(['backtick', 'variable-command']))
    expect(analyzeShellCommand('diff <(ls a) <(ls b)').dynamic.map((d) => d.kind)).toContain('process-substitution')
  })

  it('treats a quoted-delimiter heredoc inside $(cat …) as the static literal it is', () => {
    const a = analyzeShellCommand("git commit -m \"$(cat <<'EOF'\nmsg line\nEOF\n)\"")
    expect(a.dynamic).toEqual([])
    expect(a.commands[0].argv).toEqual(['git', 'commit', '-m', 'msg line'])
  })

  it('an unquoted heredoc body with $(…) is dynamic; a plain one is not', () => {
    expect(analyzeShellCommand('cat <<EOF > a\n$(id)\nEOF').dynamic.map((d) => d.kind)).toContain('heredoc-expansion')
    expect(analyzeShellCommand('cat <<EOF > a\nhello\nEOF').dynamic).toEqual([])
  })

  it('flags a pipe into an interpreter reading stdin (class D), not one running a script file', () => {
    expect(analyzeShellCommand('curl -s x | sh').dynamic.map((d) => d.kind)).toContain('pipe-to-interpreter')
    expect(analyzeShellCommand('cat x | python3 -').dynamic.map((d) => d.kind)).toContain('pipe-to-interpreter')
    expect(analyzeShellCommand('cat x | python3 script.py').dynamic).toEqual([])
    expect(analyzeShellCommand('cat x | node build.js').dynamic).toEqual([])
  })

  it('analyzes a static sh -c string recursively', () => {
    const a = analyzeShellCommand("bash -c 'r\"\"m -rf ~'")
    expect(a.commands.map((c) => c.name)).toContain('rm')
    expect(evaluate(op("bash -c 'r\"\"m -rf ~'")).riskLevel).toBe('critical')
  })

  it('unwraps sudo / env / nohup / xargs / timeout to the real command', () => {
    for (const c of ['sudo -u root rm -rf /', 'env FOO=1 rm -rf /', 'nohup rm -rf / &', 'timeout 5 rm -rf /', 'xargs -0 rm -rf /']) {
      expect(analyzeShellCommand(c).commands[0].name).toBe('rm')
    }
  })

  it('expands brace lists like bash', () => {
    expect(analyzeShellCommand('{rm,-rf,/}').commands[0].argv).toEqual(['rm', '-rf', '/'])
  })

  it('never guesses permissively: an unterminated quote is unparseable (dynamic)', () => {
    expect(analyzeShellCommand('echo "abc').dynamic.map((d) => d.kind)).toContain('unparseable')
    expect(evaluate(op('rm -rf "/')).riskLevel).toBe('critical')
  })

  it('a warn rule earlier in the list no longer shadows a later critical one', () => {
    expect(evaluate(op('sudo find / -delete'))).toMatchObject({ ruleId: 'find-delete', riskLevel: 'critical' })
    expect(evaluate(op('sudo apt-get update'))).toMatchObject({ ruleId: 'sudo-command-warn', riskLevel: 'warn' })
  })
})

describe('class E argument rules — precise, not keyword matches', () => {
  it.each([
    ['find . -name "*.log" -print', 'allow'],
    ['git clean -n -d', 'allow'],
    ['tar -xzf a.tgz -C ./out', 'allow'],
    ['chmod 644 README.md', 'allow'],
    ['chmod -R 777 /var/www', 'critical'],
    ['chmod 4755 ./bin/tool', 'critical'],
    ["sed -i 's/a/b/' src/x.ts", 'allow'],
    ["sed -i 's/a/b/' ~/.zshrc", 'critical'],
    ['cp evil ~/.ssh/authorized_keys', 'critical'],
    ['echo x > ./out.txt', 'allow'],
    ['echo x >> ~/.profile', 'critical'],
    ['rm -rf ./build', 'allow'],
    ['rm --recursive --force /etc', 'critical'],
    ['dd if=/dev/zero of=./scratch.img bs=1M count=1', 'allow'],
  ])('%s → %s', (command, level) => {
    expect(evaluate(op(command)).riskLevel === 'critical' ? 'critical' : 'allow').toBe(level)
  })
})

describe('inline interpreter programs — only risky combinations need a human', () => {
  it.each([
    ['python3 -c "import os; print(os.getcwd())"', false],
    ['node -e "console.log(JSON.stringify({a:1}))"', false],
    // single quotes: backticks are a JS template string, not a substitution
    ["node -e 'console.log(`v${process.version}`)'", false],
    // double quotes: bash DOES run the backticks as a command substitution
    ['node -e "console.log(`v${process.version}`)"', true],
    ['python3 -c "import urllib.request as u; u.urlopen(\'https://example.com\')"', true],
    ['node -e "require(\'fs\').unlinkSync(\'a.txt\')"', true],
    // A fixed command is judged as if it were typed (2026-12-29, fixed-starts.test.ts).
    ['python3 -c "import subprocess; subprocess.run([\'ls\'])"', false],
    ['python3 -c "import subprocess; subprocess.run([x])"', true],
    ['node -e "eval(Buffer.from(\'Y29uc29sZS5sb2coMSk=\', \'base64\').toString())"', true],
    ['perl -e \'print `id`\'', true],
    ['python -c "print(open(\'/home/u/.ssh/id_rsa\').read())"', true],
  ])('%s → risky=%s', (command, risky) => {
    expect(evaluate(op(command)).riskLevel === 'critical').toBe(risky)
  })
})
