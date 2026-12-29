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

export const ANTHROPIC_DEFAULT_URL = 'https://api.anthropic.com';
const API_VERSION = '2023-06-01';

export interface AnthropicOptions {
  readonly transport: ModelTransport;
  /** Sent only as a header. Never part of a message, log, or payload. */
  readonly apiKey: string;
  readonly baseUrl?: string;
}

/** Tool results that follow each other belong to one user turn. */
function messagesOf(messages: readonly ModelMessage[]): Json[] {
  const turns: Array<{ role: 'user' | 'assistant'; content: Json[] }> = [];
  for (const message of messages) {
    const role = message.role === 'assistant' ? 'assistant' : 'user';
    const content: Json[] =
      message.role === 'tool'
        ? [{ type: 'tool_result', tool_use_id: message.toolCallId, content: message.text }]
        : message.text === ''
          ? []
          : [{ type: 'text', text: message.text }];
    if (message.role === 'assistant') {
      for (const call of message.toolCalls) {
        content.push({ type: 'tool_use', id: call.id, name: call.name, input: asObject(call.input) });
      }
    }
    const last = turns.at(-1);
    if (last?.role === role) last.content.push(...content);
    else turns.push({ role, content });
  }
  return turns;
}

const STOP_REASONS: Readonly<Record<string, ParsedCompletion['stopReason']>> = {
  end_turn: 'finished',
  stop_sequence: 'finished',
  tool_use: 'tool_call',
  max_tokens: 'length',
  refusal: 'refused',
};

function parse(body: Json): ParsedCompletion | null {
  if (!Array.isArray(body['content'])) return null;
  const blocks = asArray(body['content']).map(asObject);
  const toolCalls: ToolCall[] = blocks
    .filter((block) => block['type'] === 'tool_use')
    .map((block) => ({ id: asText(block['id']), name: asText(block['name']), input: block['input'] }));
  const text = blocks
    .filter((block) => block['type'] === 'text')
    .map((block) => asText(block['text']))
    .join('');
  const usage = asObject(body['usage']);
  const input = asCount(usage['input_tokens']);
  const cached = asCount(usage['cache_read_input_tokens']);
  const written = asCount(usage['cache_creation_input_tokens']) ?? 0;
  return {
    stopReason: STOP_REASONS[asText(body['stop_reason'])] ?? 'error',
    toolCalls,
    outputJson: toolCalls.length > 0 ? null : parseJsonText(text),
    inputTokens: input === null ? null : input + (cached ?? 0) + written,
    cachedInputTokens: cached,
    outputTokens: asCount(usage['output_tokens']),
  };
}

export function createAnthropicProvider(options: AnthropicOptions): LLMProvider {
  const base = (options.baseUrl ?? ANTHROPIC_DEFAULT_URL).replace(/\/+$/, '');
  const breaker = new CircuitBreaker();

  return {
    describe: () => ({
      name: 'anthropic',
      supportsTools: true,
      supportsStructuredOutput: false,
      contextTokens: 200_000,
      local: false,
    }),
    countTokens: async (draft) => ok({ tokens: estimateDraftTokens(draft), exact: false }),
    prepare: (draft) =>
      ok(
        encodeRequest(`${base}/v1/messages`, draft, {
          model: draft.modelId,
          max_tokens: draft.maxOutputTokens,
          system: draft.systemText,
          messages: messagesOf(draft.messages),
          ...(draft.tools.length === 0
            ? {}
            : {
                tools: draft.tools.map((tool) => ({
                  name: tool.name,
                  description: tool.description,
                  input_schema: tool.inputSchema,
                })),
              }),
        }),
      ),
    complete: (request, receipt, signal) =>
      exchangeWithModel(
        {
          provider: 'anthropic',
          transport: options.transport,
          breaker,
          request,
          receipt,
          headers: {
            'content-type': 'application/json',
            'x-api-key': options.apiKey,
            'anthropic-version': API_VERSION,
          },
          parse,
        },
        signal,
      ),
    health: async () =>
      options.apiKey === '' ? err({ kind: 'auth', message: 'ANTHROPIC_API_KEY is not set' }) : ok(undefined),
  };
}
