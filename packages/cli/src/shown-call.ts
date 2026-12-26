import type { Judged } from './judge-call'
import { maskedCommand } from './masked-command'

/** What the call was, without anything that belongs to the person. */
export function shownCall(judged: Judged, tool: string): string {
  const { operation } = judged
  if (operation.command) return maskedCommand(operation.command)
  if (operation.operationType === 'mcp_tool_call') return 'MCP …'
  if (operation.operationType === 'file_read' || operation.operationType === 'file_write') {
    const name = (operation.path ?? '').replace(/^.*[\\/]/, '')
    return `${operation.operationType === 'file_read' ? 'Read' : 'Write'} ${maskedCommand(`cat ${/^\.?[\w.]+$/.test(name) ? name : 'x'}`).slice(4)}`
  }
  return /^(?:WebFetch|WebSearch)$/.test(tool) ? `${tool} …` : '…'
}
