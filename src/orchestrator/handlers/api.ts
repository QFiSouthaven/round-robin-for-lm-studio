/**
 * Handler: api
 *
 * Makes an API call Sub-Link. The payload contains a URL, method, headers, and body.
 * The Orchestrator validates the host is allowed before executing.
 */

import { SubLinkPayload, SubLinkResult } from '../../types';

export async function handleAPICall(payload: SubLinkPayload): Promise<SubLinkResult> {
  const url = payload.payload.url as string;
  const method = payload.payload.method as string;
  const headers = payload.payload.headers as Record<string, string>;
  const body = payload.payload.body as string;

  // Validate the host is allowed
  const allowedHosts = ['localhost', 'api.example.com'];
  const hostname = new URL(url).hostname;
  if (!allowedHosts.includes(hostname)) {
    return {
      status: 'rejected',
      reason: `Host "${hostname}" is not in the allowed list`,
      payload,
    };
  }

  // Execute the API call (simulated — replace with real fetch)
  try {
    const result = await executeAPI(url, method, headers, body);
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

/** Execute an API call (simulated) */
async function executeAPI(url: string, method: string, headers: Record<string, string>, body: string): Promise<unknown> {
  // TODO: Replace with real fetch
  console.log(`[API Handler] Calling ${method} ${url}`, { headers, body });
  return { success: true, output: `API call to ${url} succeeded` };
}
