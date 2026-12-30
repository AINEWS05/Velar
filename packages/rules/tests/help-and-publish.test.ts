import { describe, expect, it } from 'vitest'
import { evaluate } from '../src/index'

/**
 * Commands that are only asked for their help, and `twine upload`, `cargo
 * publish`, `gem push` (2026-12-29). Each form that runs stands next to one
 * that looks like it and is stopped; more pairs are in `cases/*.txt`. Every
 * command is only judged, never run.
 */
const judge = (command: string) => evaluate({ operationType: 'bash', command, cwd: '/home/u/proj', shellDialect: 'bash' })

describe('asked for the help only', () => {
  it.each([
    ['terraform destroy --help', 'terraform destroy --help; terraform destroy', 'terraform-apply-or-destroy'],
    ['terraform destroy -auto-approve -help', 'terraform destroy -auto-approve -- -help', 'terraform-apply-or-destroy'],
    ['tofu destroy -help', 'tofu destroy -input=false', 'terraform-apply-or-destroy'],
    ['kubectl delete ns shop --help', 'kubectl delete ns shop -n --help', 'kubectl-delete-broad'],
    ['helm uninstall web --help', 'helm uninstall web -n --help', 'helm-uninstall'],
    ['docker push --help', 'docker push web', 'docker-push'],
    ['pulumi destroy --help', 'pulumi destroy -s --help', 'pulumi-up-destroy-refresh'],
    ['vercel --prod --help', 'vercel --prod --token --help', 'deploy-to-production'],
    ['gh repo delete a/b --help', 'gh repo delete a/b -R --help', 'hosted-repo-delete'],
    ['npm publish --help', 'npm publish --help false', 'npm-publish'],
  ])('%s runs; %s is stopped', (runs, stopped, ruleId) => {
    expect(judge(runs).riskLevel).not.toBe('critical')
    expect(judge(stopped)).toMatchObject({ ruleId, riskLevel: 'critical' })
  })

  it('a word that is not fixed could be `--`, or take the option as its value', () => {
    expect(judge('terraform destroy $X --help').riskLevel).toBe('critical')
    expect(judge('echo --help | xargs terraform destroy').riskLevel).toBe('critical')
  })
})

describe('publishing a package', () => {
  it.each([
    ['twine check dist/*', 'twine upload dist/*'],
    ['python3 -m twine check dist/*', 'python3 -m twine upload dist/*'],
    ['cargo publish --dry-run', 'cargo publish'],
    ['cargo +nightly publish --dry-run', 'cargo +nightly publish'],
    ['cargo package', 'cargo publish --registry --dry-run'],
    ['gem build web.gemspec', 'gem push web-1.0.gem'],
    ['bundle exec gem build web.gemspec', 'bundle exec gem push web-1.0.gem'],
  ])('%s runs; %s is stopped', (runs, stopped) => {
    expect(judge(runs).riskLevel).not.toBe('critical')
    expect(judge(stopped)).toMatchObject({ ruleId: 'npm-publish', riskLevel: 'critical' })
  })
})
