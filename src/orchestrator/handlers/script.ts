/**
 * Handler: script
 *
 * Executes a script Sub-Link in a sandboxed environment.
 * The payload contains a script (Python, Bash, etc.) and execution parameters.
 */

import { SubLinkPayload, SubLinkResult } from '../../types';

export async function handleScriptExecution(payload: SubLinkPayload): Promise<SubLinkResult> {
  const script = payload.payload.script as string;
  const language = payload.payload.language as string;
  const maxIterations = payload.payload.maxIterations as number || 100;

  // Validate the script is safe
  if (script.includes('os.remove') || script.includes('rm -rf') || script.includes('sudo')) {
    return {
      status: 'rejected',
      reason: 'Script contains dangerous operations — rejected',
      payload,
    };
  }

  // Validate loop protection
  if (maxIterations > 100) {
    return {
      status: 'rejected',
      reason: `Max iterations (${maxIterations}) exceeds limit (100)`,
      payload,
    };
  }

  // Execute the script in a sandbox (simulated — replace with real sandbox execution)
  try {
    const result = await executeScript(script, language, maxIterations);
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

/** Execute a script in a sandbox (simulated) */
async function executeScript(script: string, language: string, maxIterations: number): Promise<unknown> {
  // TODO: Replace with real sandbox execution (e.g., Docker, isolated process)
  console.log(`[Script Handler] Executing ${language} script (max ${maxIterations} iterations):`, script);
  return { success: true, output: `Script executed successfully` };
}
