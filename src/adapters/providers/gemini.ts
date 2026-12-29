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

export const GEMINI_DEFAULT_URL = 'https://generativelanguage.googleapis.com';

export interface GeminiOptions {
  readonly transport: ModelTransport;
  /** Sent only as a header, never in the URL. */
  readonly apiKey: string;
  readonly baseUrl?: string;
}

/** `signatures` holds the thought signature of each call, which must be sent back with it. */
function contentsOf(messages: readonly ModelMessage[], signatures: ReadonlyMap<string, string>): Json[] {
  const names = new Map<string, string>();
  const turns: Array<{ role: 'user' | 'model'; parts: Json[] }> = [];
  for (const message of messages) {
    const role = message.role === 'assistant' ? 'model' : 'user';
    const parts: Json[] = [];
    if (message.role === 'tool') {
      parts.push({
        functionResponse: { name: names.get(message.toolCallId) ?? '', response: { result: message.text } },
      });
    } else if (message.text !== '') {
      parts.push({ text: message.text });
    }
    if (message.role === 'assistant') {
      for (const call of message.toolCalls) {
        names.set(call.id, call.name);
        const signature = signatures.get(call.id);
        parts.push({
          functionCall: { name: call.name, args: asObject(call.input) },
          ...(signature === undefined ? {} : { thoughtSignature: signature }),
        });
      }
    }
    const last = turns.at(-1);
    if (last?.role === role) last.parts.push(...parts);
    else turns.push({ role, parts });
  }
  return turns;
}

function parse(body: Json, requestId: string, signatures: Map<string, string>): ParsedCompletion | null {
  const candidate = asObject(asArray(body['candidates'])[0]);
  const blocked = asText(asObject(body['promptFeedback'])['blockReason']) !== '';
  if (candidate['content'] === undefined && candidate['finishReason'] === undefined && !blocked) return null;

  const parts = asArray(asObject(candidate['content'])['parts']).map(asObject);
  const toolCalls: ToolCall[] = [];
  let text = '';
  for (const part of parts) {
    if (part['functionCall'] !== undefined) {
      const call = asObject(part['functionCall']);
      const id = `${requestId}-${toolCalls.length}`;
      const signature = asText(part['thoughtSignature']);
      if (signature !== '') signatures.set(id, signature);
      toolCalls.push({ id, name: asText(call['name']), input: call['args'] });
    } else if (part['thought'] !== true) {
      text += asText(part['text']);
    }
  }

  const finish = asText(candidate['finishReason']);
  const usage = asObject(body['usageMetadata']);
  const output = asCount(usage['candidatesTokenCount']);
  const thoughts = asCount(usage['thoughtsTokenCount']) ?? 0;
  return {
    stopReason: blocked
      ? 'refused'
      : finish === 'MAX_TOKENS'
        ? 'length'
        : finish === 'SAFETY' || finish === 'RECITATION' || finish === 'PROHIBITED_CONTENT'
          ? 'refused'
          : toolCalls.length > 0
            ? 'tool_call'
            : finish === 'STOP'
              ? 'finished'
              : 'error',
    toolCalls,
    outputJson: toolCalls.length > 0 ? null : parseJsonText(text),
    inputTokens: asCount(usage['promptTokenCount']),
    cachedInputTokens: asCount(usage['cachedContentTokenCount']),
    outputTokens: output === null ? null : output + thoughts,
  };
}

export function createGeminiProvider(options: GeminiOptions): LLMProvider {
  const base = (options.baseUrl ?? GEMINI_DEFAULT_URL).replace(/\/+$/, '');
  const breaker = new CircuitBreaker();
  const signatures = new Map<string, string>();

  return {
    describe: () => ({
      name: 'gemini',
      supportsTools: true,
      supportsStructuredOutput: true,
      contextTokens: 128_000,
      local: false,
    }),
    countTokens: async (draft) => ok({ tokens: estimateDraftTokens(draft), exact: false }),
    prepare: (draft) =>
      ok(
        encodeRequest(`${base}/v1beta/models/${encodeURIComponent(draft.modelId)}:generateContent`, draft, {
          systemInstruction: { parts: [{ text: draft.systemText }] },
          contents: contentsOf(draft.messages, signatures),
          ...(draft.tools.length === 0
            ? {}
            : {
                tools: [
                  {
                    functionDeclarations: draft.tools.map((tool) => ({
                      name: tool.name,
                      description: tool.description,
                      parametersJsonSchema: tool.inputSchema,
                    })),
                  },
                ],
              }),
          generationConfig: {
            maxOutputTokens: draft.maxOutputTokens,
            ...(draft.tools.length === 0
              ? { responseMimeType: 'application/json', responseJsonSchema: draft.outputSchema }
              : {}),
          },
        }),
      ),
    complete: (request, receipt, signal) =>
      exchangeWithModel(
        {
          provider: 'gemini',
          transport: options.transport,
          breaker,
          request,
          receipt,
          headers: { 'content-type': 'application/json', 'x-goog-api-key': options.apiKey },
          parse: (body) => parse(body, request.requestId, signatures),
        },
        signal,
      ),
    health: async () =>
      options.apiKey === '' ? err({ kind: 'auth', message: 'GEMINI_API_KEY is not set' }) : ok(undefined),
  };
}
