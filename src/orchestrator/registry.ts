/**
 * Handler Registry — maps payload types to their handlers.
 *
 * Each handler is a function that knows how to process one type of Sub-Link.
 * New types are added by registering a new handler here.
 */

import { SubLinkPayload, SubLinkResult } from '../types';

export type Handler = (payload: SubLinkPayload) => Promise<SubLinkResult>;

// The registry — add new handlers here (dynamic imports return Promise<Handler>)
export const handlerRegistry: Record<string, Promise<Handler>> = {
  tool: import('./handlers/tool').then(m => m.handleToolCall),
  prompt: import('./handlers/prompt').then(m => m.handlePromptInjection),
  script: import('./handlers/script').then(m => m.handleScriptExecution),
  api: import('./handlers/api').then(m => m.handleAPICall),
  file: import('./handlers/file').then(m => m.handleFileWrite),
  custom: import('./handlers/custom').then(m => m.handleCustom),
};

// Synchronous version for the Orchestrator (loads handlers on demand)
export async function getHandler(type: string): Promise<Handler | null> {
  const handler = handlerRegistry[type];
  if (!handler) return null;
  // Load the handler (it's a dynamic import)
  const module = await handler;
  // Get the first exported function
  const handlerFn = Object.values(module)[0] as Handler;
  return handlerFn;
}
