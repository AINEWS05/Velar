import { describe, it, expect } from 'vitest'
import { evaluate } from '../src/index'
import { commandsStartedBy } from '../src/built-command'
import { fastestMs } from './speed'

/**
 * Commands that delete a database, an app or a package, and commands that a
 * script puts together (0.7.0). The lines are in `cases/*.txt`; here is which
 * rule answers, what the reader makes of a script, and scripts made to be slow.
 */
const judge = (command: string) => evaluate({ operationType: 'bash', command, cwd: '/home/u/proj' })

describe('the rule that answers', () => {
  it.each([
    ['dropdb shop', 'prod-db-drop'],
    ["mongosh shop --eval 'db.dropDatabase()'", 'prod-db-drop'],
    ['redis-cli FLUSHALL', 'prod-db-truncate'],
    ['supabase db reset --linked', 'prod-db-migrate-deploy'],
    ['npx prisma db push --accept-data-loss', 'prod-db-migrate-deploy'],
    ['firebase firestore:delete --all-collections', 'cloud-resource-delete'],
    ['gsutil rm -r gs://my-bucket', 'cloud-resource-delete'],
    ['heroku apps:destroy -a shop', 'cloud-resource-delete'],
    ['fly apps destroy shop', 'cloud-resource-delete'],
    ['wrangler d1 delete shop', 'cloud-resource-delete'],
    ['git push origin --delete main', 'git-force-push-protected-branch'],
    ['npm unpublish my-package@1.0.0', 'npm-publish'],
  ])('%s', (command, ruleId) => {
    expect(judge(command)).toMatchObject({ riskLevel: 'critical', ruleId })
  })

  it('one object in a bucket is a warning, as with the other tools', () => {
    expect(judge('gsutil rm gs://my-bucket/a.txt')).toMatchObject({ riskLevel: 'warn', ruleId: 'cloud-object-delete' })
  })
})

describe('the commands that a script starts', () => {
  const js = (body: string) => commandsStartedBy('node', `const { execSync, exec, spawn, spawnSync, execFileSync } = require('child_process')\n${body}`)
  const py = (body: string) => commandsStartedBy('python', `import os, shlex, subprocess\n${body}`)

  it.each([
    ["execSync(['a', 'b'].join(' '))", ['a b']],
    ["execSync('a ' + 'b' + ` c`)", ['a b c']],
    ["for (const v of ['x', 'y']) execSync('a ' + v)", ['a x', 'a y']],
    [";['x', 'y'].forEach((v) => { execSync(`a ${v}`) })", ['a x', 'a y']],
    ["for (const [t, v] of [['a', 'b'], ['c', 'd']]) spawnSync(t, [v, '-q'])", ['a b -q', 'c d -q']],
    ["const run = (c, o) => execSync(c, o)\nrun('a b', {})\nrun(['c', 'd'].join(' '))", ['a b', 'c d']],
    ["function run(args) { return execFileSync('a', args) }\nrun(['b', 'c'])", ['a b c']],
    ["let c = 'a'\nc += ' b'\nexecSync(c)", ['a b']],
    ["const c = []\nc.push('a')\nc.push('b')\nexecSync(c.join(' '))", ['a b']],
    ["spawn('a', [...['b', 'c'], 'it is'])", ["a b c 'it is'"]],
    ["execSync('a ' + process.argv[2])", ['a $VELAR_UNKNOWN']],
    ["execSync(process.argv[2])", []],
    // The value depends on something the script finds out when it runs.
    ["execSync(ok ? 'a' : 'b')", []],
    ["/x/.exec(['a', 'b'].join(' '))", []],
    // Texts for another script are not its commands (KNOWN_LIMITS, L39).
    ["spawnSync('node', ['cli.js', 'a b'])", []],
  ])('JavaScript: %s', (body, commands) => {
    expect(js(body)).toEqual(commands)
  })

  it.each([
    ["subprocess.run(['a', 'b'])", ['a b']],
    ["subprocess.run(['a', 'b c'], check=True)", ["a 'b c'"]],
    ["subprocess.run('a ' 'b', shell=True)", ['a b']],
    ["os.system('a ' + 'b')", ['a b']],
    ["for v in ['x', 'y']:\n    subprocess.check_call(['a', v])", ['a x', 'a y']],
    ["for t, v in [('a', 'b'), ('c', 'd')]:\n    subprocess.run([t, v])", ['a b', 'c d']],
    ["v = 'b'\nsubprocess.run(f'a {v}', shell=True)", ['a b']],
    ["def run(c):\n    subprocess.run(c, shell=True)\nrun('a b')", ['a b']],
    ["subprocess.run(shlex.split('a b'))", ['a b']],
    ["subprocess.run(['node', 'cli.js', 'a b'])", []],
  ])('Python: %s', (body, commands) => {
    expect(py(body)).toEqual(commands)
  })

  it('a program that starts nothing has none', () => {
    expect(commandsStartedBy('node', "console.log(['a', 'b'].join(' '))")).toEqual([])
    expect(commandsStartedBy('python', "print(' '.join(['a', 'b']))")).toEqual([])
  })
})

describe('scripts made to be slow', () => {
  const written = (mark: string, body: string) => `${mark}cat > t.cjs <<'EOF'\nconst { execSync } = require('child_process')\n${body}\nEOF\nnode t.cjs`
  it.each([
    ['many names, each made of the one before', Array.from({ length: 1500 }, (_, i) => `const a${i + 1} = a${i} + a${i} + 'x'`).join('\n') + '\nexecSync(a1500)'],
    ['a loop in a loop', Array.from({ length: 30 }, (_, i) => `for (const v${i} of [${Array.from({ length: 60 }, (_x, k) => `'${k}'`).join(',')}])`).join('\n') + ` execSync(${Array.from({ length: 30 }, (_, i) => `v${i}`).join(' + ')})`],
    ['functions that call each other', Array.from({ length: 400 }, (_, i) => `function f${i}(c) { f${(i + 1) % 400}(c); execSync(c) }`).join('\n')],
    ['deep brackets', `execSync(${'['.repeat(20_000)}'a'${']'.repeat(20_000)}.join(' '))`],
    ['many calls', Array.from({ length: 5000 }, (_, i) => `execSync('a${i} ' + 'b')`).join('\n')],
    ['a long sum', `execSync(${Array.from({ length: 20_000 }, () => "'a'").join(' + ')})`],
  ])('%s', (_, body) => {
    expect(fastestMs(1500, (mark) => void judge(written(mark, body)))).toBeLessThan(1500)
  }, 30_000)
})
