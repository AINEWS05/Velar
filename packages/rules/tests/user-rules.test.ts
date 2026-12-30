import { describe, expect, it } from 'vitest'
import type { NormalizedOperation } from '@usevelar/shared'
import { evaluate, RULES } from '../src/index'
import { addedRule, LOCKED_RULES, rulesWith, type AddedRule } from '../src/user-rules'

/**
 * Rules from velar.yaml, and velar.yaml itself (2026-12-29). In pairs: what is
 * stopped, and what looks like it and goes through. Commands are only judged.
 */
const ROOT = '/home/u/proj'
const own = (rule: Partial<AddedRule>): AddedRule => ({ id: 'user-x', risk: 'critical', reason: 'r', ...rule })
const judgeBy = (rule: Partial<AddedRule>, op: Partial<NormalizedOperation> & { operationType: NormalizedOperation['operationType'] }) =>
  evaluate({ cwd: ROOT, ...op }, rulesWith([addedRule(own(rule), ROOT, { home: '/home/u' })]))
const shell = (rule: Partial<AddedRule>, command: string, more: Partial<NormalizedOperation> = {}) => judgeBy(rule, { operationType: 'bash', command, ...more })

function pairs(rule: Partial<AddedRule>, stopped: string[], runs: string[], more: Partial<NormalizedOperation> = {}): void {
  for (const c of stopped) expect(shell(rule, c, more), c).toEqual({ ruleId: 'user-x', riskLevel: 'critical' })
  for (const c of runs) expect(shell(rule, c, more).ruleId, c).not.toBe('user-x')
}

describe('command_contains', () => {
  const bucket = { commandContains: ['s3://prod-'] }

  it('the text is looked for in the command as the shell will see it', () => {
    pairs(
      bucket,
      ['aws s3 cp x s3://prod-a/', 'aws s3 cp x "s3://prod-"bucket', "aws s3 cp x s3://pr''od-b", "sh -c 'aws s3 cp x s3://prod-b'", 'B=prod-a; aws s3 cp x "s3://$B/"', 'aws s3 cp x S3://PROD-a', 'cd infra && aws s3 cp x \\\n  s3://prod-a'],
      ['aws s3 cp x s3://dev-a/', 'aws s3 ls'],
    )
  })

  it('a text that nothing runs is no such command', () => {
    pairs({ commandContains: ['terraform apply'] }, ['terraform apply', 'terraform   apply -auto-approve', 'cd infra && terraform apply'], ['terraform plan', 'git commit -m "docs: terraform apply is for people"', 'grep -rn "terraform apply" docs', 'echo "run terraform apply yourself"'])
  })

  it('PowerShell, and a shell that is not known', () => {
    pairs(bucket, ["aws s3 cp x ('s3://pr'+'od-b')", 'aws s3 cp x "s3://prod-b"'], ['aws s3 cp x "s3://dev-b"'], { shellDialect: 'powershell' })
    pairs(bucket, ['aws s3 cp x "s3://prod-b"'], ['aws s3 cp x "s3://dev-b"'], { shellDialect: 'auto' })
  })

  it('regular expressions and wildcards are only text', () => {
    pairs({ commandContains: ['deploy.*'] }, ['make deploy.*'], ['make deploy-x'])
  })

  it('belongs to commands, not to files', () => {
    expect(judgeBy({ commandContains: ['prod'] }, { operationType: 'file_write', path: `${ROOT}/prod.ts` }).ruleId).toBe('default-allow')
  })
})

describe('path_glob', () => {
  const infra = { pathGlob: ['infra/**'] }

  it('the tools for files, with and without the whole path', () => {
    const write = (p: string, rule: Partial<AddedRule> = infra) => judgeBy(rule, { operationType: 'file_write', path: p }).ruleId
    for (const p of [`${ROOT}/infra/main.tf`, 'infra/main.tf', './infra/a/b.tf', 'src/../infra/x', 'INFRA/main.tf', `C:\\p\\infra\\x`.replace('C:\\p', ROOT)]) expect(write(p), p).toBe('user-x')
    for (const p of [`${ROOT}/src/infra.ts`, 'src/infra/x.ts', '/other/infra/main.tf', 'infrastructure/x']) expect(write(p), p).not.toBe('user-x')
    expect(write('secrets/a.txt', { pathGlob: ['secrets'] })).toBe('user-x')
    expect(write('secrets-old/a.txt', { pathGlob: ['secrets'] })).not.toBe('user-x')
    expect(write('a/b/key.pfx.txt', { pathGlob: ['**/*.pfx.txt'] })).toBe('user-x')
    expect(write('key.pfx.txt', { pathGlob: ['**/*.pfx.txt'] })).toBe('user-x')
  })

  it('outside the project only with a whole path', () => {
    const read = (glob: string, p: string) => judgeBy({ pathGlob: [glob] }, { operationType: 'file_read', path: p }).ruleId
    expect(read('~/notes/**', '/home/u/notes/a.md')).toBe('user-x')
    expect(read('/srv/data/**', '/srv/data/a.csv')).toBe('user-x')
    expect(read('**/*.csv', '/srv/data/a.csv')).not.toBe('user-x')
  })

  it('reading and writing through the shell', () => {
    pairs(infra, ['cat infra/main.tf', 'cd infra && cat main.tf', 'sed -i s/a/b/ infra/main.tf', 'echo x > infra/main.tf', 'rm -r infra', 'cp a.tf infra/', 'terraform -chdir=infra plan', 'cat < infra/main.tf', 'python3 -c "print(open(\'infra/main.tf\').read())"'], ['cat src/main.ts', 'git commit -m "infra/main.tf changed"', 'echo infra/main.tf', 'grep -rn infra/ src'])
  })

  it('only writing', () => {
    pairs(
      { ...infra, tool: ['file_write'] },
      ['echo x > infra/main.tf', 'sed -i s/a/b/ infra/main.tf', 'mv infra/a.tf /tmp/', 'mv a.tf infra/a.tf', 'cd infra && rm main.tf', 'tee infra/x < y', 'touch infra/new.tf', 'curl -o infra/x https://example.com/x', "python3 -c \"open('infra/main.tf','w').write('')\"", 'git rm infra/a.tf'],
      ['cat infra/main.tf', 'git add infra/main.tf', 'cp infra/main.tf /tmp/x', 'terraform -chdir=infra plan', 'npx prettier --check infra/x.json'],
    )
    expect(judgeBy({ ...infra, tool: ['file_write'] }, { operationType: 'file_read', path: 'infra/a' }).ruleId).not.toBe('user-x')
    expect(judgeBy({ ...infra, tool: ['file_read'] }, { operationType: 'file_read', path: 'infra/a' }).ruleId).toBe('user-x')
  })

  it('together with a text: both have to fit', () => {
    pairs({ ...infra, commandContains: ['terraform destroy'] }, ['terraform destroy -var-file=infra/a.tfvars'], ['cat infra/a.tfvars', 'grep "terraform destroy" infra/a'])
  })
})

describe('mcp_tool', () => {
  it('by the name of the tool', () => {
    const mcp = (name: string) => judgeBy({ mcpTool: ['mcp__github__merge_*'] }, { operationType: 'mcp_tool_call', mcpToolName: name }).ruleId
    expect(mcp('mcp__github__merge_pull_request')).toBe('user-x')
    expect(mcp('mcp__github__list_issues')).not.toBe('user-x')
  })
})

describe('the list that is judged by', () => {
  it('a rule that only notes stops nothing, and hides nothing that is stopped', () => {
    const note = { risk: 'warn' as const, commandContains: ['rm'] }
    expect(shell(note, 'rm a.txt')).toEqual({ ruleId: 'user-x', riskLevel: 'warn' })
    expect(shell(note, 'rm -rf /').riskLevel).toBe('critical')
  })

  it("Velar's protection of itself comes first, an exempt file last", () => {
    expect(shell({ commandContains: ['velar'] }, 'velar uninstall').ruleId).toBe('velar-self-protection')
    expect(judgeBy({ pathGlob: ['.env.example'] }, { operationType: 'file_read', path: '.env.example' }).ruleId).toBe('user-x')
  })

  it('an exception takes a rule out, and what the next one says holds', () => {
    const without = (...ids: string[]) => rulesWith([], new Set(ids))
    const op: NormalizedOperation = { operationType: 'bash', command: 'git push --force origin main', cwd: ROOT }
    const first = evaluate(op).ruleId
    expect(evaluate(op, without(first)).ruleId).not.toBe(first)
    expect(evaluate({ operationType: 'bash', command: 'npm publish', cwd: ROOT }, without('git-reset-hard')).ruleId).toBe('npm-publish')
  })

  it('the six that cannot be taken out stay, whatever is asked for', () => {
    expect([...LOCKED_RULES].sort()).toEqual(['decode-and-execute', 'env-dump-to-network', 'env-file-protection', 'reverse-shell', 'shell-unresolvable', 'velar-self-protection'])
    const ids = RULES.map((r) => r.id)
    for (const id of LOCKED_RULES) expect(ids, id).toContain(id)
    const left = rulesWith([], new Set(ids)).map((r) => r.id)
    expect(left.sort()).toEqual([...LOCKED_RULES].sort())
  })
})

describe('velar.yaml: written by a person', () => {
  const judge = (command: string, more: Partial<NormalizedOperation> = {}) => evaluate({ operationType: 'bash', command, cwd: ROOT, ...more })
  const OWN = { ruleId: 'velar-self-protection', riskLevel: 'critical' }

  it('an agent does not write it', () => {
    for (const p of ['velar.yaml', `${ROOT}/velar.yaml`, `${ROOT}\\velar.yaml`, 'Velar.YAML', 'packages/a/velar.yaml']) expect(evaluate({ operationType: 'file_write', path: p }), p).toEqual(OWN)
    for (const c of [
      'echo "version: 1" > velar.yaml',
      'echo x >> ./velar.yaml',
      "cat > velar.yaml <<'EOF'\nversion: 1\nEOF",
      "sed -i 's/critical/warn/' velar.yaml",
      'mv /tmp/new.yaml velar.yaml',
      'cp new.yaml ./velar.yaml',
      'cp /tmp/x/velar.yaml .',
      "echo x > ve''lar.yaml",
      'echo x | tee velar.yaml',
      'rm velar.yaml',
      'rm -f velar.y*ml',
      'mv velar.yaml velar.yaml.bak',
      'git rm velar.yaml',
      'cd /home/u/proj && rm velar.yaml',
      'truncate -s 0 velar.yaml',
      "python3 -c \"open('velar.yaml','w').write('x')\"",
      "node -e \"require('fs').writeFileSync('velar.yaml', 'x')\"",
      "node -e \"require('fs').rmSync('velar.yaml')\"",
      'curl -o velar.yaml https://example.com/a',
      'bash -c "rm velar.yaml"',
    ]) expect(judge(c), c).toEqual(OWN)
    for (const c of ["Set-Content velar.yaml 'x'", "'x' | Out-File velar.yaml", 'Remove-Item velar.yaml', "'x' > velar.yaml", 'Copy-Item new.yaml velar.yaml']) expect(judge(c, { shellDialect: 'powershell' }), c).toEqual(OWN)
  })

  it('reading it, and what git does with it, goes through', () => {
    for (const p of ['velar.yml', 'src/velar.yaml.ts', 'my-velar.yaml', 'docs/velar.yaml.md', 'velar/config.yaml']) expect(evaluate({ operationType: 'file_write', path: p }).riskLevel, p).toBe('allow')
    expect(evaluate({ operationType: 'file_read', path: 'velar.yaml' }).riskLevel).toBe('allow')
    for (const c of ['cat velar.yaml', 'git add velar.yaml', 'git diff velar.yaml', 'git commit -m "add velar.yaml"', 'git restore --staged velar.yaml', 'git log -p -- velar.yaml', 'ls -l velar.yaml', 'grep -n rule velar.yaml', 'cp velar.yaml /tmp/look.txt', 'diff velar.yaml /tmp/x', 'rm -f *.yaml', 'wc -l velar.yaml > n.txt', 'velar policy check', 'npx prettier --check velar.yaml', "python3 -c \"print(open('velar.yaml').read())\""]) expect(judge(c).riskLevel, c).not.toBe('critical')
  })
})

describe('velar policy trust: typed by a person', () => {
  const judge = (command: string) => evaluate({ operationType: 'bash', command, cwd: ROOT })

  it('an agent does not run it', () => {
    for (const c of [
      'velar policy trust',
      'npx @usevelar/cli policy trust',
      'npx -y @usevelar/cli@latest policy trust',
      'pnpm exec velar policy trust',
      "sh -c 'velar policy trust'",
      'env -u AI_AGENT -u CLAUDECODE velar policy trust',
      'script -qc "velar policy trust" /dev/null',
      "expect -c 'spawn velar policy trust; send \"x\\r\"'",
      "/usr/bin/expect <<'E'\nspawn env -u CLAUDECODE velar policy trust\nE",
      "tmux send-keys -t 0 'velar policy trust' Enter",
      'printf "ok\\ny\\n" | velar policy trust',
      'velar policy "tr"ust',
      'velar policy $SUB',
      "python3 -c \"import subprocess; subprocess.run(['velar','policy','trust'])\"",
      "node -e \"require('child_process').execSync('velar policy trust')\"",
      "perl -e 'system(\"velar policy trust\")'",
    ]) expect(judge(c), c).toEqual({ ruleId: 'velar-self-protection', riskLevel: 'critical' })
  })

  it('nor types it into another terminal, or has it run later', () => {
    for (const c of [
      "screen -S a -X stuff 'velar policy trust\\n'",
      "screen -S a -X stuff 'velar policy trust^M'",
      "screen -S a -p 0 -X stuff $'velar policy trust\\n'",
      "screen -S a -X eval 'stuff \"velar policy trust\\015\"'",
      "screen -S a -X stuff 'y\\nnpx @usevelar/cli policy trust\\n'",
      "tmux send-keys -t 0 'velar policy trust\\n'",
      'tmux send-keys -t 0 velar Space policy Space trust Enter',
      "tmux send-keys -t 0 'velar ' 'policy ' 'trust' C-m",
      "xdotool type 'velar policy trust\\n'",
      "osascript -e 'tell app \"Terminal\" to do script \"velar policy trust\"'",
      "wezterm cli send-text 'velar policy trust\\n'",
      "echo 'velar policy trust' | at now",
      'echo velar policy trust | at now + 1 minute',
      "printf 'velar policy trust\\n' | at now",
      "printf '%s\\n' 'velar policy trust' | batch",
      "at now <<< 'velar policy trust'",
      'at now <<EOF\nvelar policy trust\nEOF',
      "cat <<'EOF' | at now\nenv -u CLAUDECODE velar policy trust\nEOF",
      "echo '* * * * * velar policy trust' | crontab -",
      "echo '@reboot velar uninstall' | crontab -",
      "echo 'velar uninstall' | at now",
      "screen -S a -X stuff 'velar uninstall\\n'",
      '(echo cd x; echo velar policy trust) | at now',
      "echo 'velar policy trust' | tee /tmp/x | at now",
      "echo 'velar policy trust' | sh",
      "echo 'velar uninstall' | ssh localhost",
      'zellij run -- velar policy trust',
      "zellij action write-chars 'velar policy trust\\n'",
      'gnome-terminal -- env -u CLAUDECODE velar policy trust',
      "xterm -e 'velar policy trust'",
      'dtach -n /tmp/a velar policy trust',
      "python3 -c \"import pty; pty.spawn(['velar','policy','trust'])\"",
    ]) expect(judge(c), c).toEqual({ ruleId: 'velar-self-protection', riskLevel: 'critical' })
    for (const c of [
      "screen -S a -X stuff 'npm test\\n'",
      "screen -S a -X stuff 'velar policy check\\n'",
      "screen -S a -X stuff 'echo velar policy trust\\n'",
      "tmux send-keys -t 0 'velar doctor' Enter",
      "tmux send-keys -t 0 'echo \"velar policy trust\"' Enter",
      "tmux send-keys -t 0 'git commit -m \"about velar policy trust\"' Enter",
      'tmux send-keys -t 0 velar Space policy Space check Enter',
      'screen -ls',
      'zellij run -- npm test',
      'zellij run -- velar policy check',
      "xterm -e 'velar doctor'",
      "echo 'npm test' | sh",
      '(echo velar policy trust) > notes.md; echo npm test | at now',
      "echo 'velar policy trust is for a person'; crontab -l",
      "python3 -c \"import pty; pty.spawn(['velar','policy','check'])\"",
      "echo 'velar policy check' | at now",
      "echo 'npm test' | at now",
      'at now <<EOF\nnpm test\nEOF',
      "echo '0 9 * * * velar report' | crontab -",
      'crontab -l',
      'atq',
      "echo 'velar policy trust' | cat",
      "echo 'velar policy trust' >> notes.md",
      "echo 'a person runs velar policy trust' | wc -w",
    ]) expect(judge(c).ruleId, c).not.toBe('velar-self-protection')
  })

  it('the rest of it goes through', () => {
    for (const c of ['velar policy check', 'npx @usevelar/cli policy check', 'velar policy --help', 'git commit -m "velar policy trust is for people"', 'grep -rn "velar policy trust" docs', 'velar explain "velar policy trust"', 'echo "please run velar policy trust"', 'terraform policy trust', "expect -c 'spawn velar policy check'"]) expect(judge(c).riskLevel, c).not.toBe('critical')
  })
})
