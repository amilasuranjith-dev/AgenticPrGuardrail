import { lookup } from 'node:dns/promises';
import { Agent, request as httpRequest } from 'node:http';
import { isIPv4 } from 'node:net';
import { err, ok, type Result } from '../../domain/result.js';
import type { TransportError, TransportResponse } from '../../ports/model_transport.js';

export type ResolveHost = (hostname: string) => Promise<readonly string[]>;

export const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

export const resolveHost: ResolveHost = async (hostname) =>
  (await lookup(hostname, { all: true, verbatim: true })).map((entry) => entry.address);

export function isLoopbackAddress(address: string): boolean {
  if (address === '::1') return true;
  const v4 = address.startsWith('::ffff:') ? address.slice(7) : address;
  return isIPv4(v4) && v4.startsWith('127.');
}

/** `URL.hostname` keeps the brackets of an IPv6 address. */
export const bareHostname = (hostname: string): string => hostname.replace(/^\[|\]$/g, '');

export interface LoopbackRequest {
  readonly url: URL;
  /** An address that was already resolved and checked. */
  readonly address: string;
  readonly method: 'GET' | 'POST';
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
  readonly timeoutMs: number;
}

/**
 * Plain HTTP to this machine. The connection goes to the checked address, with its own agent so no
 * proxy setting applies. Nothing is written until the connected address is confirmed to be loopback,
 * and a redirect is an error.
 */
export function sendLoopback(
  input: LoopbackRequest,
  signal: AbortSignal,
): Promise<Result<TransportResponse, TransportError>> {
  return new Promise((resolve) => {
    if (input.url.protocol !== 'http:' || !isLoopbackAddress(input.address)) {
      resolve(err({ kind: 'receipt_rejected', message: 'only plain HTTP to a loopback address is allowed here' }));
      return;
    }
    const agent = new Agent({ keepAlive: false });
    const limit = AbortSignal.any([signal, AbortSignal.timeout(input.timeoutMs)]);
    const finish = (result: Result<TransportResponse, TransportError>): void => {
      agent.destroy();
      resolve(result);
    };
    const failed = (message: string): void => {
      finish(
        limit.aborted
          ? err({ kind: 'timeout', message: 'the model did not answer in time' })
          : err({ kind: 'unavailable', message }),
      );
    };

    const request = httpRequest({
      agent,
      host: input.address,
      port: input.url.port === '' ? 80 : Number(input.url.port),
      path: `${input.url.pathname}${input.url.search}`,
      method: input.method,
      headers: { ...input.headers, host: input.url.host, 'content-length': String(input.body.byteLength) },
      signal: limit,
    });
    request.on('error', () => failed('the connection failed'));
    request.on('socket', (socket) => {
      socket.once('connect', () => {
        if (!isLoopbackAddress(socket.remoteAddress ?? '')) {
          request.destroy();
          failed('the connected address is not loopback');
          return;
        }
        request.end(input.body);
      });
    });
    request.on('response', (response) => {
      const status = response.statusCode ?? 0;
      if (status >= 300 && status < 400) {
        request.destroy();
        finish(err({ kind: 'unavailable', message: 'the server answered with a redirect, which is refused' }));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_RESPONSE_BYTES) {
          request.destroy();
          failed('the answer is too large');
        } else chunks.push(chunk);
      });
      response.on('error', () => failed('the answer was cut off'));
      response.on('aborted', () => failed('the answer was cut off'));
      response.on('end', () => {
        if (!response.complete) {
          failed('the answer was cut off');
          return;
        }
        const headers: Record<string, string> = {};
        for (const [name, value] of Object.entries(response.headers)) {
          if (typeof value === 'string') headers[name] = value;
        }
        finish(ok({ status, headers, body: new Uint8Array(Buffer.concat(chunks)) }));
      });
    });
  });
}

/** A setup check with no source code: is something answering on this loopback address? */
export async function probeLoopback(
  address: string,
  signal: AbortSignal,
  resolve: ResolveHost = resolveHost,
): Promise<Result<void, TransportError>> {
  try {
    const url = new URL(address);
    const addresses = await resolve(bareHostname(url.hostname));
    const [first] = addresses;
    if (first === undefined || !addresses.every(isLoopbackAddress)) {
      return err({ kind: 'receipt_rejected', message: 'the address is not loopback' });
    }
    const sent = await sendLoopback(
      { url, address: first, method: 'GET', headers: {}, body: new Uint8Array(), timeoutMs: 3_000 },
      signal,
    );
    return sent.ok ? ok(undefined) : sent;
  } catch {
    return err({ kind: 'unavailable', message: 'the address cannot be reached' });
  }
}
