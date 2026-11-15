/**
 * Sub-Link Service — creates Sub-Link payloads.
 *
 * This is the service that LLM2 (Elena) calls to gift a capability to LLM1 (Marcus).
 * It creates a structured Sub-Link payload that the Orchestrator can process.
 */

import { SubLinkPayload, SubLinkStatus } from '../types';

// Generate a unique ID for a Sub-Link
function generateId(): string {
  return `sublink-${Date.now()}-${Math.random().toString(36).substring(2, 10)}`;
}

/**
 * Create a Sub-Link payload (called by LLM2 to gift a capability to LLM1)
 *
 * @param type - What kind of capability (tool, prompt, script, api, file, custom)
 * @param name - Human-readable name
 * @param description - What it does
 * @param payload - The actual capability data (type-specific)
 * @param scope - Who can execute it
 * @param expires - When it expires (null = never)
 */
export function createSubLink(
  type: SubLinkPayload['type'],
  name: string,
  description: string,
  payload: Record<string, unknown>,
  scope: SubLinkPayload['scope'] = 'llm1',
  expires: string | null = null,
): SubLinkPayload {
  return {
    id: generateId(),
    type,
    name,
    description,
    payload,
    owner: 'llm2',
    recipient: 'llm1',
    scope,
    expires,
    status: 'pending' as SubLinkStatus,
  };
}

/**
 * Create a tool Sub-Link (shorthand)
 */
export function createToolSubLink(
  name: string,
  args: Record<string, unknown>,
  scope: SubLinkPayload['scope'] = 'llm1',
): SubLinkPayload {
  return createSubLink('tool', name, `Tool: ${name}`, { name, args }, scope);
}

/**
 * Create a prompt Sub-Link (shorthand)
 */
export function createPromptSubLink(
  template: string,
  variables: Record<string, string>,
  scope: SubLinkPayload['scope'] = 'llm1',
): SubLinkPayload {
  return createSubLink('prompt', 'Prompt Injection', `Prompt: ${template}`, { template, variables }, scope);
}

/**
 * Create a script Sub-Link (shorthand)
 */
export function createScriptSubLink(
  script: string,
  language: string,
  scope: SubLinkPayload['scope'] = 'llm1',
): SubLinkPayload {
  return createSubLink('script', `Script (${language})`, `Script: ${script.substring(0, 50)}...`, { script, language, maxIterations: 100 }, scope);
}

/**
 * Create an API Sub-Link (shorthand)
 */
export function createAPISubLink(
  url: string,
  method: string,
  headers: Record<string, string>,
  body: string,
  scope: SubLinkPayload['scope'] = 'llm1',
): SubLinkPayload {
  return createSubLink('api', `API Call (${method})`, `API: ${method} ${url}`, { url, method, headers, body }, scope);
}

/**
 * Create a file Sub-Link (shorthand)
 */
export function createFileSubLink(
  operation: string,
  path: string,
  data: string,
  scope: SubLinkPayload['scope'] = 'llm1',
): SubLinkPayload {
  return createSubLink('file', `File ${operation}`, `File: ${operation} ${path}`, { operation, path, data }, scope);
}

/**
 * Create a custom Sub-Link (shorthand)
 */
export function createCustomSubLink(
  name: string,
  definition: Record<string, unknown>,
  scope: SubLinkPayload['scope'] = 'llm1',
): SubLinkPayload {
  return createSubLink('custom', name, `Custom: ${name}`, definition, scope);
}
