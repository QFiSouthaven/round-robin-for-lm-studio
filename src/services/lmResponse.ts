/**
 * Shared normalisation for OpenAI-compatible chat-completion payloads.
 *
 * Used by BOTH the Express server (server.ts) and the browser service layer, so the
 * two can never disagree about what a model response means.
 *
 * Why this exists: reasoning models served by LM Studio (Qwen3 / DeepSeek-R1 style)
 * return their answer in `message.content` and their chain-of-thought in a SEPARATE
 * `message.reasoning_content` field, and reasoning tokens are billed against
 * `max_tokens`. When the thinking budget swallows the whole completion, `content`
 * comes back as an empty string with finish_reason "length" — which previously
 * rendered as a blank chat bubble while the GPU was happily generating tokens.
 */

export type ReasoningEffort = 'auto' | 'none' | 'low' | 'medium' | 'high';

export type TurnWarningCode =
  | 'REASONING_EXHAUSTED'
  | 'EMPTY_COMPLETION'
  | 'TRUNCATED';

export interface TurnWarning {
  code: TurnWarningCode;
  message: string;
}

export interface NormalizedTurn {
  /** The visible answer. May be empty — check `warning` when it is. */
  text: string;
  /** Chain-of-thought, if the model produced any. */
  thinking?: string;
  finishReason?: string;
  reasoningTokens?: number;
  contentTokens?: number;
  warning?: TurnWarning;
}

/** `content` is string | array-of-parts | null depending on server/model. */
function flattenContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object') {
          const p = part as Record<string, unknown>;
          if (typeof p.text === 'string') return p.text;
          if (typeof p.content === 'string') return p.content;
        }
        return '';
      })
      .join('');
  }
  return '';
}

/** Pull inline `<think>…</think>` blocks out of a content string. */
function splitInlineThinking(raw: string): { text: string; thinking?: string } {
  const match = raw.match(/<think[^>]*>([\s\S]*?)<\/think>/i);
  if (!match) return { text: raw.trim() };
  return {
    text: raw.replace(/<think[^>]*>[\s\S]*?<\/think>/gi, '').trim(),
    thinking: match[1].trim() || undefined,
  };
}

/**
 * Normalise a full non-streaming `/chat/completions` payload.
 */
export function normalizeChatCompletion(data: unknown): NormalizedTurn {
  const root = (data ?? {}) as Record<string, any>;
  const choice = Array.isArray(root.choices) ? root.choices[0] : undefined;
  const message = (choice?.message ?? {}) as Record<string, any>;

  const usage = (root.usage ?? {}) as Record<string, any>;
  const details = (usage.completion_tokens_details ?? {}) as Record<string, any>;
  const finishReason: string | undefined = choice?.finish_reason ?? undefined;

  const separated = splitInlineThinking(flattenContent(message.content));
  const thinking =
    flattenContent(message.reasoning_content).trim() ||
    flattenContent(message.reasoning).trim() ||
    separated.thinking ||
    undefined;

  const text = separated.text;
  const reasoningTokens =
    typeof details.reasoning_tokens === 'number' ? details.reasoning_tokens : undefined;
  const contentTokens =
    typeof usage.completion_tokens === 'number' ? usage.completion_tokens : undefined;

  return {
    text,
    thinking,
    finishReason,
    reasoningTokens,
    contentTokens,
    warning: diagnose({ text, thinking, finishReason, reasoningTokens }),
  };
}

/**
 * Explain an unhelpful completion in terms the operator can act on.
 * Returning a diagnostic beats rendering an empty bubble.
 */
function diagnose(args: {
  text: string;
  thinking?: string;
  finishReason?: string;
  reasoningTokens?: number;
}): TurnWarning | undefined {
  const { text, thinking, finishReason } = args;

  if (!text && thinking) {
    return finishReason === 'length'
      ? {
          code: 'REASONING_EXHAUSTED',
          message:
            `The model spent the entire max-token budget on hidden reasoning and never emitted an answer. ` +
            `Raise "Response Max Tokens" for this agent, or set its Thinking budget to "off".`,
        }
      : {
          code: 'EMPTY_COMPLETION',
          message:
            'The model returned only reasoning content with no visible answer. ' +
            'Showing the reasoning instead — consider raising max tokens or disabling thinking.',
        };
  }

  if (!text && !thinking) {
    return finishReason === 'length'
      ? {
          code: 'REASONING_EXHAUSTED',
          message:
            'Empty completion: the token budget ran out before any text was produced. ' +
            'Raise "Response Max Tokens" for this agent.',
        }
      : {
          code: 'EMPTY_COMPLETION',
          message:
            'The model returned an empty response with no reasoning either. ' +
            'The loaded model may not support this prompt format — try another model.',
        };
  }

  if (finishReason === 'length') {
    return {
      code: 'TRUNCATED',
      message:
        'Response was cut off at the max-token limit. Raise "Response Max Tokens" for a full answer.',
    };
  }

  return undefined;
}

/**
 * Accumulated streaming state, shared by client and server so partial turns are
 * diagnosed with exactly the same rules as complete ones.
 */
export interface StreamAccumulator {
  content: string;
  reasoning: string;
  finishReason?: string;
  usage?: Record<string, any>;
}

export function createStreamAccumulator(): StreamAccumulator {
  return { content: '', reasoning: '' };
}

export function finalizeStream(acc: StreamAccumulator): NormalizedTurn {
  const separated = splitInlineThinking(acc.content);
  const thinking = acc.reasoning.trim() || separated.thinking || undefined;
  const text = separated.text;
  const details = (acc.usage?.completion_tokens_details ?? {}) as Record<string, any>;

  return {
    text,
    thinking,
    finishReason: acc.finishReason,
    reasoningTokens:
      typeof details.reasoning_tokens === 'number' ? details.reasoning_tokens : undefined,
    contentTokens:
      typeof acc.usage?.completion_tokens === 'number'
        ? acc.usage.completion_tokens
        : undefined,
    warning: diagnose({ text, thinking, finishReason: acc.finishReason }),
  };
}

/**
 * Build the chat-completions request body.
 *
 * `reasoning_effort` is only sent when explicitly chosen — some servers reject the
 * field outright, so 'auto' means "don't touch it".
 */
export function buildChatRequestBody(args: {
  model: string;
  messages: Array<{ role: string; content: string }>;
  temperature: number;
  maxTokens: number;
  stream: boolean;
  reasoningEffort?: ReasoningEffort;
}): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: args.model || 'default',
    messages: args.messages,
    temperature: Number.isFinite(args.temperature) ? args.temperature : 0.7,
    max_tokens: Number.isFinite(args.maxTokens) ? args.maxTokens : 600,
    stream: args.stream,
  };

  if (args.reasoningEffort && args.reasoningEffort !== 'auto') {
    body.reasoning_effort = args.reasoningEffort;
  }

  return body;
}
