/**
 * Orchestrator — the three-phase handler for Sub-Link payloads.
 *
 * Flow: Architectural Design → Task Call → Task Tracker
 * Each phase is a step in the lifecycle of a Sub-Link capability.
 */

import { SubLinkPayload, SubLinkResult, SubLinkStatus } from '../types';
import { handlerRegistry } from './registry';
import { validatePayload } from './validation';

export type OrchestratorPhase = 'architectural-design' | 'task-call' | 'task-tracker';

export class Orchestrator {
  private active: boolean = false;
  private phase: OrchestratorPhase = 'architectural-design';

  /** Start the orchestrator (enables Sub-Link processing) */
  start() {
    this.active = true;
    this.phase = 'architectural-design';
  }

  /** Stop the orchestrator (disables Sub-Link processing) */
  stop() {
    this.active = false;
    this.phase = 'architectural-design';
  }

  /** Process a Sub-Link payload through all three phases */
  async process(payload: SubLinkPayload): Promise<SubLinkResult> {
    if (!this.active) {
      return {
        status: 'rejected',
        reason: 'Orchestrator is not active',
        payload,
      };
    }

    // Phase 1: Architectural Design — validate and select handler
    const validation = validatePayload(payload);
    if (!validation.valid) {
      return {
        status: 'rejected',
        reason: validation.reason,
        payload,
      };
    }

    // Phase 2: Task Call — execute the handler
    const handlerPromise = handlerRegistry[payload.type];
    if (!handlerPromise) {
      return {
        status: 'rejected',
        reason: `No handler registered for type: ${payload.type}`,
        payload,
      };
    }

    const handler = await handlerPromise;
    const result = await handler(payload);

    // Phase 3: Task Tracker — log and notify
    this.track(result);

    return result;
  }

  /** Track the result (log, update status, notify) */
  private track(result: SubLinkResult) {
    console.log(`[Orchestrator] Sub-Link processed:`, result);
    // TODO: notify user, notify agents, update status
  }

  get isActive() {
    return this.active;
  }

  get currentPhase() {
    return this.phase;
  }
}

export const orchestrator = new Orchestrator();
