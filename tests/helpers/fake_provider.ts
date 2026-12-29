import { err, ok, type Result } from '../../src/domain/result.js';
import type { EgressReceipt } from '../../src/domain/types.js';
import type {
  Completion,
  CompletionDraft,
  LLMProvider,
  PreparedRequest,
  ProviderDescription,
  ProviderError,
  ToolCall,
} from '../../src/ports/llm_provider.js';

export type Script = (draft: CompletionDraft, turn: number) => Partial<Completion> | ProviderError;

/** A model that does what the test says. It opens no connection. */
export class FakeProvider implements LLMProvider {
  readonly drafts: CompletionDraft[] = [];
  readonly sent: PreparedRequest[] = [];
  private readonly prepared = new Map<string, CompletionDraft>();

  constructor(
    private readonly script: Script,
    private readonly supportsTools = true,
  ) {}

  describe(): ProviderDescription {
    return {
      name: 'fake',
      supportsTools: this.supportsTools,
      supportsStructuredOutput: true,
      contextTokens: 100_000,
      local: true,
    };
  }

  async countTokens(draft: CompletionDraft) {
    return ok({ tokens: Math.ceil(JSON.stringify(draft.messages).length / 3), exact: false });
  }

  prepare(draft: CompletionDraft): Result<PreparedRequest, ProviderError> {
    this.prepared.set(draft.requestId, draft);
    return ok({
      requestId: draft.requestId,
      url: 'http://127.0.0.1:1/fake',
      body: new TextEncoder().encode(JSON.stringify({ system: draft.systemText, messages: draft.messages })),
      timeoutMs: draft.timeoutMs,
    });
  }

  async complete(request: PreparedRequest, _receipt: EgressReceipt): Promise<Result<Completion, ProviderError>> {
    const draft = this.prepared.get(request.requestId)!;
    this.drafts.push(draft);
    this.sent.push(request);
    const answer = this.script(draft, this.drafts.length);
    if ('kind' in answer) return err(answer);
    return ok({
      stopReason: (answer.toolCalls?.length ?? 0) > 0 ? 'tool_call' : 'finished',
      toolCalls: [],
      outputJson: null,
      inputTokens: 100,
      cachedInputTokens: 0,
      outputTokens: 50,
      latencyMs: 1,
      providerRequestId: null,
      ...answer,
    });
  }

  async health() {
    return ok(undefined);
  }
}

export const toolCall = (name: string, input: unknown, id = `call_${name}`): ToolCall => ({ id, name, input });
