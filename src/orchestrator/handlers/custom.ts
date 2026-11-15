/**
 * Handler: custom
 *
 * Executes a custom Sub-Link. The payload contains a custom capability
 * definition that the Orchestrator doesn't have a specific handler for.
 * This is the "catch-all" handler for capabilities the Orchestrator
 * doesn't know how to process yet.
 */

import { SubLinkPayload, SubLinkResult } from '../../types';

export async function handleCustom(payload: SubLinkPayload): Promise<SubLinkResult> {
  // Custom capabilities require user approval
  return {
    status: 'approved',
    reason: 'Custom capability requires manual review',
    payload,
    output: {
      type: 'custom',
      description: payload.description,
      note: 'This capability was gifted by LLM2 and requires manual review before execution.',
    },
  };
}
