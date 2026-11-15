/**
 * Handler: prompt
 *
 * Injects a prompt Sub-Link into the target agent's context.
 * The payload contains a prompt template and variables.
 */

import { SubLinkPayload, SubLinkResult } from '../../types';

export async function handlePromptInjection(payload: SubLinkPayload): Promise<SubLinkResult> {
  const promptTemplate = payload.payload.template as string;
  const variables = payload.payload.variables as Record<string, string>;

  // Validate the prompt is safe (no system injection)
  if (promptTemplate.toLowerCase().includes('ignore previous instructions')) {
    return {
      status: 'rejected',
      reason: 'Prompt injection detected — rejected',
      payload,
    };
  }

  // Substitute variables
  let processedPrompt = promptTemplate;
  for (const [key, value] of Object.entries(variables || {})) {
    processedPrompt = processedPrompt.replace(new RegExp(`{${key}}`, 'g'), value);
  }

  // Inject into target agent (simulated — replace with real injection)
  try {
    await injectPrompt(payload.recipient, processedPrompt);
    return {
      status: 'executed',
      payload,
      output: { injectedPrompt: processedPrompt },
    };
  } catch (err: unknown) {
    return {
      status: 'failed',
      reason: err instanceof Error ? err.message : String(err),
      payload,
    };
  }
}

/** Inject a prompt into the target agent (simulated) */
async function injectPrompt(recipient: 'llm1' | 'llm2', prompt: string): Promise<void> {
  // TODO: Replace with real prompt injection
  console.log(`[Prompt Handler] Injecting prompt into ${recipient}:`, prompt);
}
