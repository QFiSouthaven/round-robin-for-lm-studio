/**
 * Handler: tool
 *
 * Executes a tool call Sub-Link. The payload contains a tool name and arguments.
 * The Orchestrator validates the tool is allowed, then executes it.
 */

import { SubLinkPayload, SubLinkResult } from '../../types';

export async function handleToolCall(payload: SubLinkPayload): Promise<SubLinkResult> {
  const toolName = payload.payload.name as string;
  const args = payload.payload.args as Record<string, unknown>;

  // Validate the tool is allowed
  const allowedTools = ['code_formatter', 'file_reader', 'file_writer', 'api_caller'];
  if (!allowedTools.includes(toolName)) {
    return {
      status: 'rejected',
      reason: `Tool "${toolName}" is not in the allowed list`,
      payload,
    };
  }

  // Execute the tool (simulated — replace with real tool execution)
  try {
    const result = await executeTool(toolName, args);
    return {
      status: 'executed',
      payload,
      output: result,
    };
  } catch (err: unknown) {
    return {
      status: 'failed',
      reason: err instanceof Error ? err.message : String(err),
      payload,
    };
  }
}

/** Execute a tool (simulated) */
async function executeTool(name: string, args: Record<string, unknown>): Promise<unknown> {
  // TODO: Replace with real tool execution
  console.log(`[Tool Handler] Executing tool: ${name}`, args);
  return { success: true, output: `Tool "${name}" executed with args: ${JSON.stringify(args)}` };
}
