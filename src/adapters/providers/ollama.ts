import type { CompletionDraft, LLMProvider, ModelMessage, ToolCall } from '../../ports/llm_provider.js';
import type { ModelTransport, TransportError } from '../../ports/model_transport.js';
import { err, ok, type Result } from '../../domain/result.js';
import {
  asArray,
  asCount,
  asObject,
  asText,
  CircuitBreaker,
  classifyTransport,
  encodeRequest,
  estimateDraftTokens,
  exchangeWithModel,
  parseJsonText,
  type Json,
  type ParsedCompletion,
} from './errors.js';

export const OLLAMA_DEFAULT_URL = 'http://127.0.0.1:11434';

export interface OllamaOptions {
  readonly transport: ModelTransport;
  readonly baseUrl?: string;
  /** Some local models cannot call tools. */
  readonly supportsTools?: boolean;
  readonly probe: (address: string, signal: AbortSignal) => Promise<Result<void, TransportError>>;
}

function messagesOf(draft: CompletionDraft): Json[] {
  const names = new Map<string, string>();
  const mapped = draft.messages.map((message: ModelMessage): Json => {
    if (message.role === 'user') return { role: 'user', content: message.text };
    if (message.role === 'tool') {
      return { role: 'tool', tool_name: names.get(message.toolCallId) ?? '', content: message.text };
    }
    for (const call of message.toolCalls) names.set(call.id, call.name);
    return {
      role: 'assistant',
      content: message.text,
      tool_calls: message.toolCalls.map((call) => ({
        function: { name: call.name, arguments: asObject(call.input) },
      })),
    };
  });
  return [{ role: 'system', content: draft.systemText }, ...mapped];
}

function parse(body: Json, requestId: string): ParsedCompletion | null {
  const message = asObject(body['message']);
  if (message['role'] !== 'assistant') return null;
  // Ollama gives no call IDs, and they must not repeat within one conversation.
  const toolCalls: ToolCall[] = asArray(message['tool_calls']).map((item, index) => {
    const call = asObject(asObject(item)['function']);
    return { id: `${requestId}-${index}`, name: asText(call['name']), input: call['arguments'] };
  });
  const reason = body['done_reason'];
  return {
    stopReason: toolCalls.length > 0 ? 'tool_call' : reason === 'length' ? 'length' : 'finished',
    toolCalls,
    outputJson: toolCalls.length > 0 ? null : parseJsonText(asText(message['content'])),
    inputTokens: asCount(body['prompt_eval_count']),
    cachedInputTokens: null,
    outputTokens: asCount(body['eval_count']),
  };
}

export function createOllamaProvider(options: OllamaOptions): LLMProvider {
  const base = (options.baseUrl ?? OLLAMA_DEFAULT_URL).replace(/\/+$/, '');
  const supportsTools = options.supportsTools ?? true;
  const breaker = new CircuitBreaker();

  return {
    describe: () => ({
      name: 'ollama',
      supportsTools,
      supportsStructuredOutput: true,
      contextTokens: 32_000,
      local: true,
    }),
    countTokens: async (draft) => ok({ tokens: estimateDraftTokens(draft), exact: false }),
    prepare: (draft) =>
      ok(
        encodeRequest(`${base}/api/chat`, draft, {
          model: draft.modelId,
          stream: false,
          messages: messagesOf(draft),
          ...(draft.tools.length === 0
            ? { format: draft.outputSchema }
            : {
                tools: draft.tools.map((tool) => ({
                  type: 'function',
                  function: { name: tool.name, description: tool.description, parameters: tool.inputSchema },
                })),
              }),
          options: { num_predict: draft.maxOutputTokens, temperature: 0 },
        }),
      ),
    complete: (request, receipt, signal) =>
      exchangeWithModel(
        {
          provider: 'ollama',
          transport: options.transport,
          breaker,
          request,
          receipt,
          headers: { 'content-type': 'application/json' },
          parse: (body) => parse(body, request.requestId),
        },
        signal,
      ),
    health: async (signal) => {
      const probed = await options.probe(base, signal);
      return probed.ok ? ok(undefined) : err(classifyTransport(probed.error));
    },
  };
}
