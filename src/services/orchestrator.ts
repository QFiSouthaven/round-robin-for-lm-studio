/**
 * Orchestrator Service — the service that runs the Orchestrator.
 *
 * This service manages the lifecycle of the Orchestrator (start/stop),
 * processes Sub-Link payloads, and handles user notifications.
 * It also implements the feedback loop: Marcus (LLM1) reports back
 * to Elena (LLM2) after using a Sub-Link.
 */

import { Orchestrator } from '../orchestrator';
import { SubLinkPayload, SubLinkResult, SubLinkFeedback } from '../types';

// Feedback message type
export interface OrchestratorFeedback extends SubLinkFeedback {}

export class OrchestratorService {
  private orchestrator: Orchestrator;
  private autoGift: boolean = false;
  private maxGiftsPerRound: number = 3;
  private userApprovalRequired: boolean = true;
  private giftCount: number = 0;
  private feedbackHistory: SubLinkFeedback[] = [];

  constructor() {
    this.orchestrator = new Orchestrator();
  }

  /** Start the orchestrator service */
  start() {
    this.orchestrator.start();
    this.giftCount = 0;
  }

  /** Stop the orchestrator service */
  stop() {
    this.orchestrator.stop();
  }

  /** Toggle auto-gift mode */
  setAutoGift(enabled: boolean) {
    this.autoGift = enabled;
  }

  /** Set max gifts per round */
  setMaxGiftsPerRound(max: number) {
    this.maxGiftsPerRound = max;
  }

  /** Set user approval required */
  setUserApprovalRequired(required: boolean) {
    this.userApprovalRequired = required;
  }

  /**
   * Process a Sub-Link (called by LLM2 to gift a capability to LLM1)
   *
   * If auto-gift is ON and user approval is OFF, the Sub-Link is executed immediately.
   * If user approval is ON, the Sub-Link is presented to the user for approval.
   *
   * @param onApprove - Optional callback for UI-based approval (returns boolean)
   */
  async processSubLink(
    payload: SubLinkPayload,
    onApprove?: () => Promise<boolean>,
  ): Promise<SubLinkResult> {
    // Check gift limit
    if (this.giftCount >= this.maxGiftsPerRound) {
      return {
        status: 'rejected',
        reason: `Max gifts per round (${this.maxGiftsPerRound}) reached`,
        payload,
      };
    }

    this.giftCount++;

    // If user approval is required, present to user
    if (this.userApprovalRequired && !this.autoGift) {
      let approved = false;
      if (onApprove) {
        approved = await onApprove();
      } else {
        approved = await this.presentToUser(payload);
      }
      if (!approved) {
        return {
          status: 'rejected',
          reason: 'User rejected the Sub-Link',
          payload,
        };
      }
    }

    // Execute through the Orchestrator
    const result = await this.orchestrator.process(payload);

    // FEEDBACK LOOP: After execution, Marcus (LLM1) reports back
    if (result.status === 'executed' || result.status === 'failed') {
      await this.collectFeedback(payload, result);
    }

    return result;
  }

  /** Present a Sub-Link to the user for approval */
  private async presentToUser(payload: SubLinkPayload): Promise<boolean> {
    // TODO: Show toast notification with Approve/Reject buttons
    // For now, auto-approve (replace with real UI)
    console.log(`[Orchestrator Service] Sub-Link presented to user:`, payload);
    return true;
  }

  /**
   * FEEDBACK LOOP: Marcus (LLM1) reports back to Elena (LLM2)
   * after using a Sub-Link.
   *
   * This is the critical missing piece from the original design.
   * Without feedback, Elena can't learn which gifts were good.
   */
  private async collectFeedback(
    payload: SubLinkPayload,
    result: SubLinkResult,
  ): Promise<void> {
    const feedback: SubLinkFeedback = {
      subLinkId: payload.id,
      success: result.status === 'executed',
      summary: result.status === 'executed'
        ? `Sub-Link "${payload.name}" was used successfully. Output: ${JSON.stringify(result.output).substring(0, 200)}`
        : `Sub-Link "${payload.name}" failed: ${result.reason || 'Unknown error'}`,
      timestamp: new Date().toISOString(),
    };

    this.feedbackHistory.push(feedback);

    // Send feedback to Elena (LLM2)
    // This is injected into Elena's next turn as context
    const feedbackInjection = `[FEEDBACK]: Marcus used your Sub-Link "${payload.name}". ${feedback.summary}`;

    console.log(`[Orchestrator Service] Feedback sent to Elena:`, feedbackInjection);
    // TODO: Inject feedbackInjection into Elena's next system prompt
    // TODO: Show feedback in the FullChatPanel as a system message
  }

  /** Get feedback history */
  getFeedbackHistory(): SubLinkFeedback[] {
    return [...this.feedbackHistory];
  }

  /** Check if auto-gift is enabled */
  get isAutoGift() {
    return this.autoGift;
  }

  /** Check if user approval is required */
  get requiresUserApproval() {
    return this.userApprovalRequired;
  }

  /** Get current gift count */
  get giftsThisRound() {
    return this.giftCount;
  }
}

export const orchestratorService = new OrchestratorService();