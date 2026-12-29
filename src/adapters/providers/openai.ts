import type { LLMProvider, ModelMessage, ToolCall } from '../../ports/llm_provider.js';
import type { ModelTransport } from '../../ports/model_transport.js';
import { err, ok } from '../../domain/result.js';
import {
  asArray,
  asCount,
  asObject,
  asText,
  CircuitBreaker,
  encodeRequest,
  estimateDraftTokens,
  exchangeWithModel,
  parseJsonText,
  type Json,
  type ParsedCompletion,
} from './errors.js';

export const OPENAI_DEFAULT_URL = 'https://api.openai.com';

export interface OpenAiOptions {
  readonly transport: ModelTransport;
  /** Sent only as a header. Never part of a message, log, or payload. */
  readonly apiKey: string;
  readonly baseUrl?: string;
}

function messageOf(message: ModelMessage): Json {
  if (message.role === 'user') return { role: 'user', content: message.text };
  if (message.role === 'tool') return { role: 'tool', tool_call_id: message.toolCallId, content: message.text };
  return {
    role: 'assistant',
    content: message.text,
    ...(message.toolCalls.length === 0
      ? {}
      : {
          tool_calls: message.toolCalls.map((call) => ({
            id: call.id,
            type: 'function',
            function: {
              name: call.name,
              arguments: typeof call.input === 'string' ? call.input : JSON.stringify(call.input ?? {}),
            },
          })),
        }),
  };
}

const STOP_REASONS: Readonly<Record<string, ParsedCompletion['stopReason']>> = {
  stop: 'finished',
  tool_calls: 'tool_call',
  length: 'length',
  content_filter: 'refused',
};

function parse(body: Json): ParsedCompletion | null {
  const choice = asObject(asArray(body['choices'])[0]);
  if (choice['message'] === undefined) return null;
  const message = asObject(choice['message']);
  const toolCalls: ToolCall[] = asArray(message['tool_calls']).map((item) => {
    const call = asObject(item);
    const fn = asObject(call['function']);
    return { id: asText(call['id']), name: asText(fn['name']), input: parseJsonText(asText(fn['arguments'])) };
  });
  const usage = asObject(body['usage']);
  const refused = asText(message['refusal']) !== '';
  return {
    stopReason: refused ? 'refused' : (STOP_REASONS[asText(choice['finish_reason'])] ?? 'error'),
    toolCalls,
    outputJson: toolCalls.length > 0 ? null : parseJsonText(asText(message['content'])),
    inputTokens: asCount(usage['prompt_tokens']),
    cachedInputTokens: asCount(asObject(usage['prompt_tokens_details'])['cached_tokens']),
    outputTokens: asCount(usage['completion_tokens']),
  };
}

export function createOpenAiProvider(options: OpenAiOptions): LLMProvider {
  const base = (options.baseUrl ?? OPENAI_DEFAULT_URL).replace(/\/+$/, '');
  const breaker = new CircuitBreaker();

  return {
    describe: () => ({
      name: 'openai',
      supportsTools: true,
      supportsStructuredOutput: true,
      contextTokens: 128_000,
      local: false,
    }),
    countTokens: async (draft) => ok({ tokens: estimateDraftTokens(draft), exact: false }),
    prepare: (draft) =>
      ok(
        encodeRequest(`${base}/v1/chat/completions`, draft, {
          model: draft.modelId,
          max_completion_tokens: draft.maxOutputTokens,
          messages: [{ role: 'system', content: draft.systemText }, ...draft.messages.map(messageOf)],
          ...(draft.tools.length === 0
            ? {
                response_format: {
                  type: 'json_schema',
                  json_schema: { name: 'verdict', schema: draft.outputSchema },
                },
              }
            : {
                tools: draft.tools.map((tool) => ({
                  type: 'function',
                  function: { name: tool.name, description: tool.description, parameters: tool.inputSchema },
                })),
              }),
        }),
      ),
    complete: (request, receipt, signal) =>
      exchangeWithModel(
        {
          provider: 'openai',
          transport: options.transport,
          breaker,
          request,
          receipt,
          headers: { 'content-type': 'application/json', authorization: `Bearer ${options.apiKey}` },
          parse,
        },
        signal,
      ),
    health: async () =>
      options.apiKey === '' ? err({ kind: 'auth', message: 'OPENAI_API_KEY is not set' }) : ok(undefined),
  };
}
