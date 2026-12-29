import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { isLoopbackAddress } from '../../src/adapters/transport/loopback.js';
import { createModelTransport } from '../../src/adapters/transport/model_transport.js';
import { EgressGate } from '../../src/core/egress/gate.js';
import { ReceiptAuthority } from '../../src/core/egress/receipt.js';
import { SecretRedactor } from '../../src/core/secrets/redactor.js';
import type { EgressReceipt } from '../../src/domain/types.js';
import type { PreparedRequest } from '../../src/ports/llm_provider.js';

let server: Server;
let base = '';
let received: string[] = [];
let status = 200;

beforeAll(async () => {
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      received.push(Buffer.concat(chunks).toString('utf8'));
      if (request.url === '/redirect') response.writeHead(302, { location: '/other' }).end();
      else response.writeHead(status).end('{"ok":true}');
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((done) => server.close(() => done())));

beforeEach(() => {
  received = [];
  status = 200;
});

function setup(options: { allowExternalEgress?: boolean; resolve?: (host: string) => Promise<readonly string[]> } = {}) {
  let now = 1_000_000;
  const authority = new ReceiptAuthority({ nowMs: () => now });
  const gate = new EgressGate({ authority, redactor: new SecretRedactor(), provider: 'ollama', runId: 'run_1' });
  const transport = createModelTransport({
    authority,
    provider: 'ollama',
    runId: 'run_1',
    allowExternalEgress: options.allowExternalEgress ?? false,
    ...(options.resolve === undefined ? {} : { resolve: options.resolve }),
  });
  const send = (prepared: PreparedRequest, receipt: EgressReceipt) =>
    transport.send(
      { url: prepared.url, headers: {}, body: prepared.body, receipt, timeoutMs: prepared.timeoutMs },
      new AbortController().signal,
    );
  return { gate, send, advance: (ms: number) => (now += ms) };
}

const prepared = (url = `${base}/api/chat`, text = 'const a = 1;'): PreparedRequest => ({
  requestId: 'r1',
  url,
  body: new TextEncoder().encode(JSON.stringify({ messages: [{ content: text }] })),
  timeoutMs: 5_000,
});

function approve(gate: EgressGate, request: PreparedRequest): EgressReceipt {
  const receipt = gate.approve(request);
  if (!receipt.ok) throw new Error(receipt.error.message);
  return receipt.value;
}

describe('egress receipts', () => {
  it('sends the approved bytes once', async () => {
    const { gate, send } = setup();
    const request = prepared();
    const receipt = approve(gate, request);
    expect((await send(request, receipt)).ok).toBe(true);
    const again = await send(request, receipt);
    expect(again.ok).toBe(false);
    expect(received).toHaveLength(1);
  });

  it('allows one planned retry of a retryable answer and no more', async () => {
    const { gate, send } = setup();
    const request = prepared();
    const receipt = approve(gate, request);
    status = 429;
    await send(request, receipt);
    await send(request, receipt);
    const third = await send(request, receipt);
    expect(third.ok).toBe(false);
    expect(received).toHaveLength(2);
  });

  it.each([
    ['changed payload', (r: PreparedRequest) => prepared(r.url, 'something else')],
    ['wrong host', (r: PreparedRequest) => ({ ...r, url: r.url.replace('127.0.0.1', 'localhost') })],
  ])('rejects a %s without sending', async (_name, change) => {
    const { gate, send } = setup();
    const request = prepared();
    const result = await send(change(request), approve(gate, request));
    expect(result).toMatchObject({ ok: false, error: { kind: 'receipt_rejected' } });
    expect(received).toHaveLength(0);
  });

  it('rejects a forged signature and an expired receipt', async () => {
    const { gate, send, advance } = setup();
    const request = prepared();
    const receipt = approve(gate, request);
    const forged = await send(request, { ...receipt, expiresAtMs: receipt.expiresAtMs + 1 });
    expect(forged.ok).toBe(false);
    advance(61_000);
    expect((await send(request, receipt)).ok).toBe(false);
    expect(received).toHaveLength(0);
  });

  it('refuses a host that is not this machine unless egress is allowed, and then needs https', async () => {
    for (const allowExternalEgress of [false, true]) {
      const { gate, send } = setup({ allowExternalEgress, resolve: async () => ['127.0.0.1', '203.0.113.9'] });
      const request = prepared();
      const result = await send(request, approve(gate, request));
      expect(result).toMatchObject({ ok: false, error: { kind: 'receipt_rejected' } });
    }
    expect(received).toHaveLength(0);
  });

  it('refuses redirects', async () => {
    const { gate, send } = setup();
    const request = prepared(`${base}/redirect`);
    expect((await send(request, approve(gate, request))).ok).toBe(false);
    expect(received).toHaveLength(1);
  });

  it('ignores proxy settings for loopback', async () => {
    const before = process.env['HTTP_PROXY'];
    process.env['HTTP_PROXY'] = 'http://203.0.113.1:3128';
    try {
      const { gate, send } = setup();
      const request = prepared();
      expect((await send(request, approve(gate, request))).ok).toBe(true);
    } finally {
      if (before === undefined) delete process.env['HTTP_PROXY'];
      else process.env['HTTP_PROXY'] = before;
    }
  });

  it('knows which addresses are loopback', () => {
    for (const address of ['127.0.0.1', '127.8.8.8', '::1', '::ffff:127.0.0.1']) {
      expect(isLoopbackAddress(address)).toBe(true);
    }
    for (const address of ['0.0.0.0', '10.0.0.1', '::', '127.example.com', '::ffff:10.0.0.1']) {
      expect(isLoopbackAddress(address)).toBe(false);
    }
  });
});
