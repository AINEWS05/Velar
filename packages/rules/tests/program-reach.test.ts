import { describe, expect, it } from 'vitest'
import { startsOnlyLooking, withoutOwnFolders } from '../src/harmless-calls.js'
import { inlineCodeRisks } from '../src/inline-code.js'
import { nodePaths } from '../src/node-reach.js'
import { partsOf } from '../src/program-text.js'
import { pythonReach } from '../src/python-reach.js'

/**
 * Which files a small program can open, and which of its calls do no harm
 * (2026-12-29). The programs are only read here, never run.
 * null: not known, so every text in the program counts.
 */
const PYTHON: Array<[program: string, opens: string[] | null]> = [
  ["n = ['a']\nn.append('.env')\nprint(open(n[1]).read())", ['.env']],
  ["a = []\nb = a\nb.append('.env')\nopen(a[0])", ['.env']],
  ["d = {'k': '.env', 'z': 'other'}\nopen(d['k'])", ['.env']],
  ["def f(x, y='.env'):\n  return y\nopen(f('q'))", ['.env']],
  ["open('list','w').write('.env')\nfor l in open('list'): print(open(l.strip()).read())", ['list', '.env']],
  ["from pathlib import Path\nb = Path('a')\nprint((b / '.env').read_text())", ['a', '.env']],
  ["print(open('.e' 'nv').read())", ['.env']],
  ["f = open\nf('.env')", null],
  ["import shutil\nfor a, b in [('.env','x')]: shutil.copy(a, 'q')", ['.env', 'q']],
  ["for a, b in zip(['k'], ['.env']): open(b)", ['.env']],
  ["for i, b in enumerate(['.env']): open(b)", ['.env']],
  ["x = lambda p: open(p)\nx('.env')", null],
  ["p = 'a' if 1 else '.env'\nopen(p)", ['a', '.env']],
  ["ps = {}\nps['x'] = '.env'\nfor k, v in ps.items(): open(v)", ['.env']],
  ["r = [x for x in ['.env', 'b'] if x]\nopen(r[0])", ['.env', 'b']],
  ["r = ['b', '.env']\nr.reverse()\nopen(r[0])", ['.env', 'b']],
  ["r = ['b', '.env']\nr.pop(0)\nopen(r[0])", ['.env']],
  ["r = sorted(['z', '.env'])\nopen(r[0])", ['.env']],
  ["def g(*a):\n  open(a[0])\ng('.env')", null],
  ["def g(**a):\n  open(a['p'])\ng(p='.env')", null],
  ["def g(a, *, p):\n  open(p)\ng('x', p='.env')", ['.env']],
  ["def g(p):\n  open(p)\nh = g\nh('.env')", null],
  ["a, b = 'x', '.env'\nopen(b)", ['.env']],
  ["a, b = ['x', '.env'][::-1]\nopen(a)", ['.env']],
  ["with open('a') as f, open('.env') as g: print(g.read())", ['a', '.env']],
  ["import glob\nfor p in glob.glob('*') + ['.env']: open(p)", ['*', '.env']],
  ["def rd(p):\n    return open(p).read()\nprint([rd(p) for p in ('.env',)])", ['.env']],
  ["import re\ndef sub(m): return open(m.group(1)).read()\nprint(re.sub('(.*)', sub, '.env'))", null],
  ["x = ''\nx += '.env'\nopen(x)", ['.env']],
  ["import os\nopen(os.path.join('a', '.env'))", ['.env']],
  ["import argparse\nap = argparse.ArgumentParser()\nap.add_argument('--f', default='.env')\nopen(ap.parse_args().f)", ['.env']],
]
/** The text is compared, replaced or counted. */
const PYTHON_WORDS = [
  "p='a.md'\ns=open(p).read()\ns=s.replace('.env','x')\nopen(p,'w').write(s)",
  "import sys\nprint(open(sys.argv[1]).read().count('.env'))",
  "import os\nos.rename('a','b')\nx = 'zz'\nassert x == '.env'",
  "def edit(p, reps):\n    s=open(p).read()\n    for a,b in reps:\n        assert s.count(a)==1; s=s.replace(a,b)\n    open(p,'w').write(s)\nedit('src/x.ts',[('cat .env','no')])",
]

const NODE: Array<[program: string, opens: string[] | null]> = [
  ["const fs=require('fs'); console.log(fs.readFileSync('.env','utf8'))", ['.env']],
  ["const {readFileSync:r}=require('fs'); r('.env')", null],
  ["const {readFileSync}=require('node:fs'); const p='.env'; readFileSync(p)", ['.env']],
  ["const fs=require('fs'); let p='a'; p='.env'; fs.readFileSync(p)", null],
  ["const fs=require('fs'); for (const p of ['.env']) fs.readFileSync(p)", null],
  ["const fs=require('fs'); const rd=(p)=>fs.readFileSync(p); rd('.env')", null],
  ["const g=require('fs'); g.readFileSync('.env')", ['.env']],
  ["const fs=require('fs'); const r=fs.readFileSync; r('.env')", null],
  ["const fs=require('fs'); fs['readFileSync']('.env')", null],
  ["const fs=require('fs'),path=require('path'); fs.copyFileSync(path.join('a','.env'),'b')", ['.env', 'b']],
  ["const fs=require('fs'); fs.promises.readFile('.env')", null],
]
const NODE_WORDS = [
  "const fs=require('fs'); let n=0; for (const l of fs.readFileSync(process.argv[1],'utf8').split('\\n')) if (l.includes('.env')) n++; console.log(n)",
  "const fs=require('fs'); const file='a.md'; const t=fs.readFileSync(file,'utf8'); fs.writeFileSync(file, t.replace('.env','x'))",
]

describe('the files a program opens', () => {
  it.each(PYTHON)('python: %j', (program, opens) => {
    const { code, literals } = partsOf('python', program)!
    const reach = pythonReach(code, literals)
    if (opens === null) expect(reach).toBeNull()
    else expect(reach!.used).toEqual(expect.arrayContaining(opens))
  })
  it.each(PYTHON_WORDS)('python, only a word: %j', (program) => {
    const { code, literals } = partsOf('python', program)!
    expect(pythonReach(code, literals)!.used).not.toEqual(expect.arrayContaining([expect.stringContaining('.env')]))
  })
  it.each(NODE)('node: %j', (program, opens) => {
    const paths = nodePaths(partsOf('node', program)!)
    if (opens === null) expect(paths).toBeNull()
    else expect(paths).toEqual(expect.arrayContaining(opens))
  })
  it.each(NODE_WORDS)('node, only a word: %j', (program) => {
    expect(nodePaths(partsOf('node', program)!)).not.toContain('.env')
  })
})

describe('calls that do no harm', () => {
  it.each([
    ['node', "require('child_process').execFileSync('git',['show','HEAD:a.ts'])", true],
    ['node', "require('child_process').execFileSync('git',['push','origin','main'])", false],
    ['node', "require('child_process').execFileSync('git',['-c','alias.x=!sh','x'])", false],
    ['node', "require('child_process').execFileSync(process.argv[1],['show'])", false],
    ['python', "import subprocess\nsubprocess.run(['git','ls-files'])", true],
    ['python', "import subprocess\nsubprocess.run(['git','reset','--hard'])", false],
    ['python', "import subprocess\nsubprocess.run(['curl','https://example.com'])", false],
  ] as const)('%s: %j only looks: %s', (language, program, expected) => {
    expect(startsOnlyLooking(language, program)).toBe(expected)
  })

  it.each([
    ['node', "const net=require('net'); net.connect(3000,'localhost')", false],
    ['node', "const net=require('net'); net.connect(3000,'example.com')", true],
    ['node', "const net=require('net'); net.connect(3000,process.argv[1])", true],
    ['node', "const net=require('net'); net.connect({port:1,host:'127.0.0.1.example.com'})", true],
    ['node', "fetch('http://localhost:3000/a')", false],
    ['node', "fetch('http://localhost:3000@example.com/a')", true],
    ['python', "import socket\ns=socket.socket()\ns.connect_ex(('127.0.0.1',3000))", false],
    ['python', "import socket\ns=socket.socket()\ns.connect_ex(('example.com',3000))", true],
    ['python', "import socket\ns=socket.socket()\ns.connect(('127.0.0.1',3000))\nt=socket.socket()\nt.connect((h,1))", true],
  ] as const)('%s: %j talks to another machine: %s', (interpreter, code, expected) => {
    expect(inlineCodeRisks({ interpreter, code }).includes('network')).toBe(expected)
  })

  it('leaves out the delete of a folder that the program made, and no other', () => {
    const made = "const fs=require('fs'); const d=fs.mkdtempSync('/tmp/x-'); fs.rmSync(d,{recursive:true})"
    expect(withoutOwnFolders('node', made)).not.toMatch(/rmSync/)
    expect(withoutOwnFolders('node', made.replace('rmSync(d', "rmSync('src'"))).toMatch(/rmSync/)
    expect(withoutOwnFolders('node', made.replace('const d', 'let d').replace('; fs.rm', "; d='src'; fs.rm"))).toMatch(/rmSync/)
  })
})
