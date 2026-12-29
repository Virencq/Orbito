import { describe, it, expect } from 'vitest'
import { parseMcpImport } from '../src/utils/parseMcpImport'

describe('explicit native MCP import intent', () => {
  it('supports the Sellbird Windows working directory without a hardcoded server', () => {
    expect(parseMcpImport('Import Sellbird MCP from Claude Desktop with working directory E:\\sellbird'))
      .toEqual({ name: 'Sellbird', cwd: 'E:\\sellbird' })
    expect(parseMcpImport('Add other-server MCP server from Claude Desktop cwd "C:\\Program Files\\Other"'))
      .toEqual({ name: 'other-server', cwd: 'C:\\Program Files\\Other' })
  })
  it('does not intercept ordinary chat, questions, or quoted instructions', () => {
    expect(parseMcpImport('How do I import Sellbird MCP from Claude Desktop?')).toBeNull()
    expect(parseMcpImport('Summarize: import Sellbird MCP from Claude Desktop')).toBeNull()
  })
})
