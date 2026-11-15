/**
 * Handler: file
 *
 * Performs a file operation Sub-Link (read, write, delete).
 * The payload contains the operation, path, and data.
 * The Orchestrator validates the path is in an allowed directory.
 */

import { SubLinkPayload, SubLinkResult } from '../../types';

export async function handleFileWrite(payload: SubLinkPayload): Promise<SubLinkResult> {
  const operation = payload.payload.operation as string;
  const path = payload.payload.path as string;
  const data = payload.payload.data as string;

  // Validate the path is in an allowed directory
  const allowedDirs = ['/tmp', '/workspace'];
  const isInAllowedDir = allowedDirs.some(dir => path.startsWith(dir));
  if (!isInAllowedDir) {
    return {
      status: 'rejected',
      reason: `Path "${path}" is not in an allowed directory`,
      payload,
    };
  }

  // Validate file size
  if (data.length > 10_000_000) {
    return {
      status: 'rejected',
      reason: 'File data exceeds 10MB limit',
      payload,
    };
  }

  // Execute the file operation (simulated — replace with real fs operations)
  try {
    const result = await executeFileOperation(operation, path, data);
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

/** Execute a file operation (simulated) */
async function executeFileOperation(operation: string, path: string, data: string): Promise<unknown> {
  // TODO: Replace with real fs operations
  console.log(`[File Handler] ${operation} ${path}`, { data });
  return { success: true, output: `File ${operation} at ${path} succeeded` };
}
