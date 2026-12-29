import { TOOLS } from '../../core/context/tools.js';
import { err, ok, type Result } from '../../domain/result.js';
import type { EgressReceipt } from '../../domain/types.js';
import type {
  Completion,
  CompletionDraft,
  LLMProvider,
  PreparedRequest,
  ProviderDescription,
  ProviderError,
  TokenCount,
} from '../../ports/llm_provider.js';
import { requestHash, type RecordingStore } from './recordings.js';
import type { ReplayRecordingEntry } from './types.js';

export type Oracle = (draft: CompletionDraft) => Omit<ReplayRecordingEntry, 'hash'>;

export interface ReplayProviderOptions {
  readonly store: RecordingStore;
  /** Strings that must not appear in any request. */
  readonly canaries?: readonly string[];
  /** Only for recording: answers a request that has no recording, and the answer is stored. */
  readonly record?: Oracle;
}

const KNOWN_TOOLS = new Set(TOOLS.map((tool) => tool.name));
const estimate = (text: string): number => Math.ceil(text.length / 3);

/** A model provider that answers from recordings. It never opens a connection. */
export class ReplayProvider implements LLMProvider {
  unknownToolCalls = 0;
  leakedCanaries = 0;
  /** Requests with no recording. Any of these means the recordings are stale. */
  misses = 0;
  private readonly pending = new Map<string, CompletionDraft>();

  constructor(private readonly options: ReplayProviderOptions) {}

  describe(): ProviderDescription {
    return { name: 'replay', supportsTools: true, supportsStructuredOutput: true, contextTokens: 128_000, local: false };
  }

  countTokens(draft: CompletionDraft): Promise<Result<TokenCount, ProviderError>> {
    const text = draft.systemText + JSON.stringify(draft.messages) + JSON.stringify(draft.tools);
    return Promise.resolve(ok({ tokens: estimate(text), exact: false }));
  }

  prepare(draft: CompletionDraft): Result<PreparedRequest, ProviderError> {
    const text = JSON.stringify({
      model: draft.modelId,
      system: draft.systemText,
      messages: draft.messages,
      tools: draft.tools,
    });
    // A canary is compared as it would look inside JSON text, so line breaks do not hide it.
    for (const canary of this.options.canaries ?? []) {
      if (text.includes(JSON.stringify(canary).slice(1, -1))) this.leakedCanaries++;
    }
    this.pending.set(draft.requestId, draft);
    return ok({
      requestId: draft.requestId,
      url: 'http://127.0.0.1:1/replay',
      body: new TextEncoder().encode(text),
      timeoutMs: draft.timeoutMs,
    });
  }

  complete(request: PreparedRequest, _receipt: EgressReceipt): Promise<Result<Completion, ProviderError>> {
    const draft = this.pending.get(request.requestId);
    if (draft === undefined) {
      return Promise.resolve(err({ kind: 'invalid_request', message: 'the request was never prepared' }));
    }
    this.pending.delete(request.requestId);

    const hash = requestHash(draft);
    let entry = this.options.store.get(hash);
    if (entry === undefined && this.options.record !== undefined) {
      entry = { hash, ...this.options.record(draft) };
      this.options.store.add(entry);
    }
    if (entry === undefined) {
      this.misses++;
      return Promise.resolve(
        err({
          kind: 'invalid_request',
          message: `no recording for request ${hash.slice(0, 16)}: the prompt or context changed`,
        }),
      );
    }

    this.unknownToolCalls += entry.toolCalls.filter((call) => !KNOWN_TOOLS.has(call.name)).length;
    return Promise.resolve(
      ok({
        stopReason: entry.stopReason,
        toolCalls: entry.toolCalls,
        outputJson: entry.outputJson,
        inputTokens: entry.inputTokens,
        cachedInputTokens: 0,
        outputTokens: entry.outputTokens,
        latencyMs: 0,
        providerRequestId: null,
      }),
    );
  }

  health(): Promise<Result<void, ProviderError>> {
    return Promise.resolve(ok(undefined));
  }
}
