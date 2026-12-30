import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { NormalizedOperation } from '@usevelar/shared'
import { evaluate } from '../src/index'

/**
 * GitHub through its API and through a connector (2026-12-29). The shapes of
 * `gh api`, curl and `gh pr merge` are in cases/stopped.txt and runs.txt; here
 * is what the lists cannot hold. The names and arguments of the tools are those
 * of github.com/github/github-mcp-server, read on 2026-12-29.
 */
const bash = (command: string) => evaluate({ operationType: 'bash', command, cwd: '/home/u/proj' })

describe('which rule stops it', () => {
  it.each([
    ['gh api -X DELETE repos/o/r', 'hosted-repo-delete'],
    ['gh api -X DELETE repos/o/r/git/refs/heads/x', 'hosted-repo-delete'],
    ['gh api -X DELETE repos/o/r/branches/main/protection', 'git-force-push-protected-branch'],
    ['gh api -X PUT repos/o/r/rulesets/1 -f enforcement=disabled', 'git-force-push-protected-branch'],
    ['gh pr merge 1 --admin', 'git-force-push-protected-branch'],
    ['aws s3 sync . s3://b --acl public-read', 'repo-made-public'],
  ])('%s', (command, ruleId) => expect(bash(command)).toEqual({ ruleId, riskLevel: 'critical' }))

  it('an ordinary merge is recorded, not stopped', () => {
    for (const command of ['gh pr merge 1 --squash', 'gh -R o/r pr merge 1', 'cd a && gh pr merge --auto']) expect(bash(command), command).toEqual({ ruleId: 'external-http-generic', riskLevel: 'warn' })
    expect(bash('gh pr view 1').riskLevel).toBe('allow')
  })
})

describe('the GitHub connector', () => {
  let tmp: string
  let repo: string
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' })
  beforeAll(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'velar connector ')))
    repo = path.join(tmp, 'repo')
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true })
    git('init', '-q')
    git('remote', 'add', 'origin', 'git@github.com:Acme/app.git')
    git('remote', 'add', 'upstream', 'https://github.com/base-org/app')
  })
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }))

  const call = (tool: string, input: Record<string, unknown>, cwd: string | undefined = repo): NormalizedOperation => ({ operationType: 'mcp_tool_call', mcpToolName: `mcp__github__${tool}`, mcpToolInputText: JSON.stringify(input), cwd })
  const RECORDED = { ruleId: 'mcp-unknown-tool-default', riskLevel: 'warn' }

  it('a public repository is stopped; `private` left out means private', () => {
    expect(evaluate(call('create_repository', { name: 'x', private: false }))).toEqual({ ruleId: 'repo-made-public', riskLevel: 'critical' })
    expect(evaluate(call('create_repository', { name: 'x', organization: 'acme', private: 'false' })).riskLevel).toBe('critical')
    expect(evaluate({ ...call('create_repository', { name: 'x', private: false }), mcpToolName: 'mcp__plugin_github_github__create_repository' }).riskLevel).toBe('critical')
    expect(evaluate(call('create_repository', { name: 'x', private: true }))).toEqual(RECORDED)
    expect(evaluate(call('create_repository', { name: 'x', description: 'private: false' }))).toEqual(RECORDED)
  })

  it('files for another owner than the remotes here are stopped', () => {
    const files = [{ path: 'a.ts', content: 'x' }]
    for (const tool of ['push_files', 'create_or_update_file']) {
      expect(evaluate(call(tool, { owner: 'stranger', repo: 'app', branch: 'main', files })), tool).toEqual({ ruleId: 'git-push-exfiltration', riskLevel: 'critical' })
      expect(evaluate(call(tool, { owner: 'stranger', repo: 'app', branch: 'main', files }, path.join(repo, 'src'))).riskLevel, tool).toBe('critical')
      for (const owner of ['acme', 'ACME', 'base-org']) expect(evaluate(call(tool, { owner, repo: 'other', branch: 'main', files })), tool).toEqual(RECORDED)
    }
    // An owner in the text of a file is not the owner of the repository.
    expect(evaluate(call('push_files', { owner: 'acme', repo: 'app', files: [{ path: 'a.json', content: '{"owner":"stranger"}' }] }))).toEqual(RECORDED)
    // Cut at 64 KB: the short values come first.
    expect(evaluate({ ...call('push_files', {}), mcpToolInputText: '"repo":"app","owner":"stranger","content":"xxxx' }).riskLevel).toBe('critical')
  })

  it('without a repository or a remote here there is nothing to compare with', () => {
    expect(evaluate(call('push_files', { owner: 'stranger', repo: 'app', files: [] }, tmp))).toEqual(RECORDED)
    expect(evaluate(call('push_files', { owner: 'stranger', repo: 'app', files: [] }, path.join(tmp, 'not', 'there')))).toEqual(RECORDED)
  })

  it('reading, and text for another owner, is recorded', () => {
    for (const tool of ['get_file_contents', 'create_pull_request', 'issue_write', 'add_issue_comment', 'merge_pull_request']) expect(evaluate(call(tool, { owner: 'stranger', repo: 'app', body: 'x' })), tool).toEqual(RECORDED)
  })
})
