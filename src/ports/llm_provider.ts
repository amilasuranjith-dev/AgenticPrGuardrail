import type { Result } from '../domain/result.js';
import type { EgressReceipt } from '../domain/types.js';

export interface ProviderDescription {
  readonly name: string;
  readonly supportsTools: boolean;
  readonly supportsStructuredOutput: boolean;
  readonly contextTokens: number;
  readonly local: boolean;
}

export interface TokenCount {
  readonly tokens: number;
  /** False means a safe high estimate. */
  readonly exact: boolean;
}

export interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

export interface ToolCall {
  readonly id: string;
  readonly name: string;
  readonly input: unknown;
}

export type ModelMessage =
  | { readonly role: 'user'; readonly text: string }
  | { readonly role: 'assistant'; readonly text: string; readonly toolCalls: readonly ToolCall[] }
  | { readonly role: 'tool'; readonly toolCallId: string; readonly text: string };

export interface CompletionDraft {
  readonly requestId: string;
  readonly modelId: string;
  readonly systemText: string;
  readonly messages: readonly ModelMessage[];
  readonly tools: readonly ToolDefinition[];
  readonly outputSchema: Readonly<Record<string, unknown>>;
  readonly maxOutputTokens: number;
  readonly timeoutMs: number;
}

/** The exact request bytes, built with no network call. */
export interface PreparedRequest {
  readonly requestId: string;
  readonly url: string;
  readonly body: Uint8Array;
  readonly timeoutMs: number;
}

export interface Completion {
  readonly stopReason: 'finished' | 'tool_call' | 'length' | 'refused' | 'error';
  readonly toolCalls: readonly ToolCall[];
  readonly outputJson: unknown;
  readonly inputTokens: number | null;
  readonly cachedInputTokens: number | null;
  readonly outputTokens: number | null;
  readonly latencyMs: number;
  readonly providerRequestId: string | null;
}

export interface ProviderError {
  readonly kind: 'timeout' | 'rate_limited' | 'auth' | 'invalid_request' | 'unavailable' | 'unknown';
  readonly message: string;
}

export interface LLMProvider {
  describe(): ProviderDescription;
  countTokens(draft: CompletionDraft, signal: AbortSignal): Promise<Result<TokenCount, ProviderError>>;
  prepare(draft: CompletionDraft): Result<PreparedRequest, ProviderError>;
  complete(
    request: PreparedRequest,
    receipt: EgressReceipt,
    signal: AbortSignal,
  ): Promise<Result<Completion, ProviderError>>;
  /** Checks the setup without sending source code. */
  health(signal: AbortSignal): Promise<Result<void, ProviderError>>;
}
