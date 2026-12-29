import { afterEach, describe, expect, it } from 'vitest';
import { createAnthropicProvider } from '../../src/adapters/providers/anthropic.js';
import { createGeminiProvider } from '../../src/adapters/providers/gemini.js';
import { createOllamaProvider } from '../../src/adapters/providers/ollama.js';
import { createOpenAiProvider } from '../../src/adapters/providers/openai.js';
import { probeLoopback } from '../../src/adapters/transport/loopback.js';
import { createModelTransport } from '../../src/adapters/transport/model_transport.js';
import { EgressGate } from '../../src/core/egress/gate.js';
import { ReceiptAuthority } from '../../src/core/egress/receipt.js';
import { SecretRedactor } from '../../src/core/secrets/redactor.js';
import type { CompletionDraft, LLMProvider } from '../../src/ports/llm_provider.js';
import type { ModelTransport } from '../../src/ports/model_transport.js';
import { cut, hang, reply, startModelServer, type FakeModelServer, type Reply } from '../helpers/fake_model_server.js';
import { filler } from '../support/fake_secrets.js';

const API_KEY = ['test', 'key', filler(24)].join('-');

interface Adapter {
  readonly name: string;
  readonly path: RegExp;
  readonly answer: unknown;
  create(transport: ModelTransport, baseUrl: string): LLMProvider;
}

const ADAPTERS: readonly Adapter[] = [
  {
    name: 'ollama',
    path: /^\/api\/chat$/,
    answer: {
      message: { role: 'assistant', content: '{"a":1}' },
      done_reason: 'stop',
      prompt_eval_count: 10,
      eval_count: 5,
    },
    create: (transport, baseUrl) => createOllamaProvider({ transport, baseUrl, probe: probeLoopback }),
  },
  {
    name: 'anthropic',
    path: /^\/v1\/messages$/,
    answer: {
      content: [{ type: 'text', text: '{"a":1}' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 10, output_tokens: 5 },
    },
    create: (transport, baseUrl) => createAnthropicProvider({ transport, baseUrl, apiKey: API_KEY }),
  },
  {
    name: 'openai',
    path: /^\/v1\/chat\/completions$/,
    answer: {
      choices: [{ message: { content: '{"a":1}' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    },
    create: (transport, baseUrl) => createOpenAiProvider({ transport, baseUrl, apiKey: API_KEY }),
  },
  {
    name: 'gemini',
    path: /^\/v1beta\/models\/test-model:generateContent$/,
    answer: {
      candidates: [{ content: { parts: [{ text: '{"a":1}' }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
    },
    create: (transport, baseUrl) => createGeminiProvider({ transport, baseUrl, apiKey: API_KEY }),
  },
];

const draft: CompletionDraft = {
  requestId: 'r1',
  modelId: 'test-model',
  systemText: 'Answer with JSON.',
  messages: [{ role: 'user', text: 'hello' }],
  tools: [],
  outputSchema: { type: 'object' },
  maxOutputTokens: 100,
  timeoutMs: 500,
};

let server: FakeModelServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

async function connect(adapter: Adapter, handle: Reply) {
  server = await startModelServer(handle);
  const authority = new ReceiptAuthority({ nowMs: () => Date.now() });
  const shared = { authority, provider: adapter.name, runId: 'run_test' };
  const transport = createModelTransport({ ...shared, allowExternalEgress: false });
  const gate = new EgressGate({ ...shared, redactor: new SecretRedactor() });
  const provider = adapter.create(transport, server.url);
  const call = async () => {
    const prepared = provider.prepare(draft);
    if (!prepared.ok) throw new Error(prepared.error.message);
    const receipt = gate.approve(prepared.value);
    if (!receipt.ok) throw new Error(receipt.error.message);
    return provider.complete(prepared.value, receipt.value, new AbortController().signal);
  };
  return { provider, call, received: server.received };
}

describe.each(ADAPTERS)('$name adapter', (adapter) => {
  it('sends the request and reads the answer', async () => {
    const { call, received } = await connect(adapter, reply(200, adapter.answer));
    const result = await call();

    expect(result).toMatchObject({
      ok: true,
      value: { stopReason: 'finished', outputJson: { a: 1 }, inputTokens: 10, outputTokens: 5 },
    });
    expect(received).toHaveLength(1);
    expect(received[0]?.path).toMatch(adapter.path);
    expect(received[0]?.path).not.toContain(API_KEY);
    expect(received[0]?.body).not.toContain(API_KEY);
  });

  it.each([
    ['429', reply(429, { error: 'slow down' }), 'rate_limited'],
    ['500', reply(500, { error: 'broken' }), 'unavailable'],
    ['timeout', hang, 'timeout'],
    ['a cut answer', cut, 'unavailable'],
    ['invalid JSON', reply(200, '{"broken'), 'unknown'],
  ] as const)('classifies %s', async (_label, handle, kind) => {
    const { call } = await connect(adapter, handle);
    expect(await call()).toMatchObject({ ok: false, error: { kind } });
  });

  it('stops calling after three failures', async () => {
    const { call, received } = await connect(adapter, reply(500, {}));
    for (let attempt = 0; attempt < 3; attempt++) await call();

    expect(await call()).toMatchObject({ ok: false, error: { kind: 'unavailable' } });
    expect(received).toHaveLength(3);
  });
});
