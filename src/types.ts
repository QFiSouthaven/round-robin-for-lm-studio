import type { ReasoningEffort, TurnWarning } from './services/lmResponse';

export type { ReasoningEffort, TurnWarning };

export type AgentId = 'llm1' | 'llm2';

export type ParameterTab = 'Persona' | 'turns' | 'eager' | 'variables';

export interface AgentConfig {
  id: AgentId;
  name: string;
  badge: string;
  avatarUrl: string;
  model: string;
  systemPrompt: string;
  activeTab: ParameterTab;
  temperature: number; // eager slider
  maxTokens: number;
  maxTurns: number;
  variables: Record<string, string>;
  mode: 'active' | 'muted' | 'referee';
  /**
   * Thinking budget for reasoning models (Qwen3 / DeepSeek-R1 style).
   * 'auto' leaves the model default untouched; 'none' disables chain-of-thought,
   * which frees the whole max-token budget for visible text.
   */
  reasoningEffort: ReasoningEffort;
}

export interface ChatMessage {
  id: string;
  agentId: AgentId | 'user' | 'system';
  speakerName: string;
  avatarUrl?: string;
  content: string;
  thinking?: string;
  timestamp: string;
  turnIndex: number;
  model?: string;
  tokensCount?: number;
  fromSimulation?: boolean; // true if this came from offline simulation, not real LM Studio
  /** Set while tokens are still arriving. */
  streaming?: boolean;
  finishReason?: string;
  reasoningTokens?: number;
  /** Present when the turn was empty or truncated — explains an otherwise blank bubble. */
  warning?: TurnWarning;
}

export interface LMStudioStatus {
  online: boolean;
  checkedAt: string;
  error?: string;
  endpoint: string;
  models: string[];
}

export type ExecutionProvider = 'lmstudio' | 'simulation' | 'auto';

/** RTX4070 mode: simulates single-GPU VRAM constraint — only one model loaded at a time. */
export interface Rtx4070Config {
  enabled: boolean;
  ejectToLoadDelayMs: number; // fixed delay (ms) between self-eject and next model load
  turnLimit: number;          // max total turns before auto-stop
}

export type Rtx4070State = 'loading' | 'ejecting' | null;

// Sub-Link / Orchestrator types
export type SubLinkType = 'tool' | 'prompt' | 'script' | 'api' | 'file' | 'custom';

export interface SubLinkPayload {
  id: string;
  type: SubLinkType;
  name: string;
  description: string;
  payload: Record<string, unknown>;
  owner: 'llm2';
  recipient: 'llm1';
  scope: 'user' | 'llm1' | 'llm2' | 'system';
  expires: string | null;
  status: 'pending' | 'approved' | 'rejected' | 'executed' | 'failed';
}

// Sub-Link status type alias (for clarity)
export type SubLinkStatus = 'pending' | 'approved' | 'rejected' | 'executed' | 'failed';

// Result of processing a Sub-Link
export interface SubLinkResult {
  status: 'approved' | 'rejected' | 'executed' | 'failed';
  reason?: string;
  payload: SubLinkPayload;
  output?: unknown;
  error?: string;
}

// Feedback from Marcus (LLM1) after using a Sub-Link
export interface SubLinkFeedback {
  subLinkId: string;
  success: boolean;
  summary: string;
  timestamp: string;
}

// Validation result for a single rule
export interface ValidationRule {
  name: string;
  valid: boolean;
  reason?: string;
}

// Validation result for the entire payload
export interface PayloadValidation {
  valid: boolean;
  failures: ValidationRule[];
  reason: string;
}
