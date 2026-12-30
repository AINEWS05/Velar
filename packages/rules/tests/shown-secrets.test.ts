import { describe, expect, it } from 'vitest'
import { classifyPayload } from '../../cli/src/classify'
import { evaluate } from '../src/index'
import { fastestMs } from './speed'

/**
 * A secret printed out of a store (2026-12-29): stopped on the screen, recorded
 * when it is handed straight on. More of them are in `cases/*.txt`. Read as the
 * installed hook reads a line. Every line is only judged, never run.
 */
const judge = (command: string) => evaluate(classifyPayload({ tool_name: 'Bash', tool_input: { command }, cwd: '/home/u/proj' }).operation)

/** Prints the secret | the same tool, and no secret. */
const TOOLS: Array<[string, string]> = [
  ['aws secretsmanager get-secret-value --secret-id prod/db', 'aws secretsmanager describe-secret --secret-id prod/db'],
  ['aws ssm get-parameter --name /prod/db --with-decryption', 'aws ssm get-parameter --name /prod/url'],
  ['gcloud secrets versions access latest --secret=db', 'gcloud secrets versions list db'],
  ['az keyvault secret show --vault-name v --name db', 'az keyvault secret list --vault-name v'],
  ['vault kv get secret/db', 'vault kv list secret/'],
  ['op read op://prod/db/password', 'op vault list'],
  ['op item get db --reveal', 'op item get db'],
  ['firebase functions:secrets:access DB', 'firebase functions:secrets:get DB'],
  ['kubectl get secret db -o yaml', 'kubectl get secret db'],
]

describe('a secret out of a store', () => {
  it.each(TOOLS)('%s, and not: %s', (shows, other) => {
    expect(judge(shows)).toEqual({ ruleId: 'sensitive-file-read', riskLevel: 'critical' })
    expect(judge(other).riskLevel).not.toBe('critical')
  })

  it.each(TOOLS.map(([c]) => c))('%s: on the screen in every way it is written', (c) => {
    const lines = [`git pull && ${c}`, `sh -c '${c}'`, `${c} | jq .`, `${c} 2>/dev/null`, `echo "$(${c})"`, `V=$(${c}); echo "$V"`, `V=$(${c}); W="is $V"; printf '%s' "$W"`, `cat <<EOF\n$(${c})\nEOF`, `cat > s.sh <<'EOF'\n${c}\nEOF\nbash s.sh`]
    expect(lines.filter((l) => judge(l).ruleId !== 'sensitive-file-read')).toEqual([])
  })

  it.each(TOOLS.map(([c]) => c))('%s: handed on, it is recorded', (c) => {
    const lines = [`DB_PASSWORD=$(${c}) npm start`, `export DB_PASSWORD="$(${c})"`, `V=$(${c}); PGPASSWORD="$V" psql -h localhost shop`, `V=$(${c}); [ -n "$V" ] && echo ok`, `V=$(${c}); echo "\${V:+set}"`, `docker run -e DB="$(${c})" web`]
    expect(lines.filter((l) => judge(l).riskLevel !== 'warn')).toEqual([])
    for (const l of [`${c} > /dev/null`, `${c} | wc -c`, `${c} | docker login -u a --password-stdin r.example.com`]) expect(judge(l).riskLevel, l).not.toBe('critical')
  })

  it('the value that another command gives is no secret on the line, one that stands there is', () => {
    expect(judge('API_TOKEN=$(cat a.txt) npm start').riskLevel).toBe('warn')
    expect(judge('API_TOKEN=$(printf ' + 'q8Jk2vLm9TzR4wB7) npm start').ruleId).toBe('secret-in-command')
  })

  it.each([
    ['many of them', Array.from({ length: 800 }, (_, i) => `V${i}=$(op read op://a/${i}/c); echo "x$V${i + 1}"`).join('; ')],
    ['a chain of variables', `A0=$(op read op://a/b/c); ${Array.from({ length: 1500 }, (_, i) => `A${i + 1}="x$A${i}"`).join('; ')}; echo "$A1500"`],
  ])('a line made to be slow: %s', (_, line) => {
    expect(fastestMs(1500, (mark) => void judge(mark + line))).toBeLessThan(1500)
  }, 30_000)
})
