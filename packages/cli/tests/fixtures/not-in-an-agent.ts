/**
 * The environment as a person's terminal has it. These tests are often run by an
 * agent, and `velar uninstall` refuses to work inside one (agent-shell.ts).
 */
export function notInAnAgent(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const { AI_AGENT: _a, CLAUDECODE: _b, CODEX_THREAD_ID: _c, COPILOT_CLI: _d, COPILOT_AGENT_SESSION_ID: _e, GROK_AGENT: _f, ...rest } = env
  return rest
}
