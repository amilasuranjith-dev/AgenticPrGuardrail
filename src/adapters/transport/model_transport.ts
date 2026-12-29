import type { ReceiptAuthority } from '../../core/egress/receipt.js';
import { err, ok, type Result } from '../../domain/result.js';
import type {
  ModelTransport,
  TransportError,
  TransportRequest,
  TransportResponse,
} from '../../ports/model_transport.js';
import {
  bareHostname,
  isLoopbackAddress,
  MAX_RESPONSE_BYTES,
  resolveHost,
  sendLoopback,
  type ResolveHost,
} from './loopback.js';

const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504, 529]);

export interface TransportOptions {
  readonly authority: ReceiptAuthority;
  readonly provider: string;
  readonly runId: string;
  readonly allowExternalEgress: boolean;
  readonly resolve?: ResolveHost;
}

const refused = (message: string): Result<never, TransportError> => err({ kind: 'receipt_rejected', message });

export function createModelTransport(options: TransportOptions): ModelTransport {
  const resolve = options.resolve ?? resolveHost;

  async function send(
    request: TransportRequest,
    signal: AbortSignal,
  ): Promise<Result<TransportResponse, TransportError>> {
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return refused('the address is not valid');
    }
    if (url.username !== '' || url.password !== '') return refused('the address must not carry credentials');

    // Copy first, so the bytes that are checked are the bytes that are sent.
    const body = new Uint8Array(request.body);
    const target = { body, provider: options.provider, host: url.host, runId: options.runId };
    const verified = options.authority.verify(request.receipt, target);
    if (!verified.ok) return refused(verified.error.message);

    let addresses: readonly string[];
    try {
      addresses = await resolve(bareHostname(url.hostname));
    } catch {
      return err({ kind: 'unavailable', message: 'the host name cannot be resolved' });
    }
    const [first] = addresses;
    if (first === undefined) return err({ kind: 'unavailable', message: 'the host name has no address' });
    const local = addresses.every(isLoopbackAddress);
    if (!local) {
      if (!options.allowExternalEgress) {
        return refused('the host is not on this machine and privacy.allow_external_egress is off');
      }
      if (url.protocol !== 'https:') return refused('a remote model needs https');
    }

    // Redeemed last and in one step, so two callers cannot both use one receipt.
    const redeemed = options.authority.redeem(request.receipt, target);
    if (!redeemed.ok) return refused(redeemed.error.message);

    let result: Result<TransportResponse, TransportError>;
    try {
      result = local
        ? await sendLoopback(
            { url, address: first, method: 'POST', headers: request.headers, body, timeoutMs: request.timeoutMs },
            signal,
          )
        : await sendRemote(url, request, body, signal);
    } catch {
      result = err({ kind: 'unavailable', message: 'the connection failed' });
    }
    options.authority.settle(
      request.receipt,
      result.ok ? RETRYABLE_STATUS.has(result.value.status) : result.error.kind !== 'receipt_rejected',
    );
    return result;
  }

  return { send };
}

async function sendRemote(
  url: URL,
  request: TransportRequest,
  body: Uint8Array,
  signal: AbortSignal,
): Promise<Result<TransportResponse, TransportError>> {
  const limit = AbortSignal.any([signal, AbortSignal.timeout(request.timeoutMs)]);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { ...request.headers },
      body: new Uint8Array(body),
      redirect: 'error',
      signal: limit,
    });
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
      size += chunk.byteLength;
      if (size > MAX_RESPONSE_BYTES) return err({ kind: 'unavailable', message: 'the answer is too large' });
      chunks.push(chunk);
    }
    return ok({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: new Uint8Array(Buffer.concat(chunks)),
    });
  } catch {
    return limit.aborted
      ? err({ kind: 'timeout', message: 'the model did not answer in time' })
      : err({ kind: 'unavailable', message: 'the connection failed' });
  }
}
