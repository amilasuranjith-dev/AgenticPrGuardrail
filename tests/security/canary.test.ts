import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createModelTransport } from '../../src/adapters/transport/model_transport.js';
import { EgressGate } from '../../src/core/egress/gate.js';
import { ReceiptAuthority } from '../../src/core/egress/receipt.js';
import { SecretRedactor } from '../../src/core/secrets/redactor.js';
import { awsKey, PROVIDER_SECRETS } from '../support/fake_secrets.js';

let server: Server;
let url = '';
let bytesReceived = 0;

beforeAll(async () => {
  server = createServer((request, response) => {
    request.on('data', (chunk: Buffer) => (bytesReceived += chunk.length));
    request.on('end', () => response.end('{}'));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/chat`;
});

afterAll(() => new Promise<void>((done) => server.close(() => done())));

const clock = { nowMs: () => 1_000_000 };
const authority = new ReceiptAuthority(clock);
const redactor = new SecretRedactor();
const gate = new EgressGate({ authority, redactor, provider: 'ollama', runId: 'run_1' });
const encode = (text: string) => ({ requestId: 'r', url, body: new TextEncoder().encode(text), timeoutMs: 5_000 });

/** JSON with every character escaped, so only the decoded string shows the value. */
const escaped = (value: string): string =>
  `{"a":"${[...value].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`).join('')}"}`;

describe('secret canaries never leave', () => {
  it.each(PROVIDER_SECRETS.map((s) => [s.ruleId, s.value]))('refuses %s, plain, escaped or nested', (_id, value) => {
    for (const body of [
      JSON.stringify({ content: `key = "${value}"` }),
      escaped(value),
      JSON.stringify({ arguments: JSON.stringify({ note: value }) }),
    ]) {
      expect(gate.approve(encode(body)).ok).toBe(false);
    }
  });

  it('does not echo the secret in the refusal', () => {
    const result = gate.approve(encode(JSON.stringify({ content: awsKey })));
    expect(JSON.stringify(result)).not.toContain(awsKey);
  });

  it('fails closed when the scan or the redactor throws or fails', () => {
    const broken = [
      new EgressGate({
        authority,
        redactor,
        provider: 'ollama',
        runId: 'run_1',
        scan: () => {
          throw new Error('scanner broke');
        },
      }),
      new EgressGate({
        authority,
        redactor: {
          redact: () => {
            throw new Error('redactor broke');
          },
        },
        provider: 'ollama',
        runId: 'run_1',
      }),
    ];
    for (const each of broken) expect(each.approve(encode('{"content":"ok"}')).ok).toBe(false);
    expect(gate.approve(encode('not json')).ok).toBe(false);
  });

  it('sends 0 bytes without a receipt from the gate', async () => {
    const transport = createModelTransport({ authority, provider: 'ollama', runId: 'run_1', allowExternalEgress: false });
    const request = encode(JSON.stringify({ content: awsKey }));
    const forged = new ReceiptAuthority(clock).issue({
      body: request.body,
      provider: 'ollama',
      host: new URL(url).host,
      runId: 'run_1',
    });
    const result = await transport.send(
      { url, headers: {}, body: request.body, receipt: forged, timeoutMs: 5_000 },
      new AbortController().signal,
    );
    expect(result).toMatchObject({ ok: false, error: { kind: 'receipt_rejected' } });
    expect(bytesReceived).toBe(0);
  });
});
