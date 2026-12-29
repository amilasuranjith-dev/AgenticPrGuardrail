import type { Completion, CompletionDraft, PreparedRequest, ProviderError } from '../../ports/llm_provider.js';
import type { ModelTransport, TransportError, TransportResponse } from '../../ports/model_transport.js';
import type { EgressReceipt } from '../../domain/types.js';
import { err, ok, type Result } from '../../domain/result.js';

export const BREAKER_THRESHOLD = 3;

/** Opens after consecutive failed calls and stays open for the rest of the run. */
export class CircuitBreaker {
  private failures = 0;

  isOpen(): boolean {
    return this.failures >= BREAKER_THRESHOLD;
  }

  success(): void {
    this.failures = 0;
  }

  failure(): void {
    this.failures += 1;
  }
}

const providerError = (kind: ProviderError['kind'], message: string): ProviderError => ({ kind, message });

/** The response body is never copied into the message: it can echo the request or the key. */
export function classifyStatus(provider: string, status: number): ProviderError {
  const message = `${provider} returned HTTP ${status}`;
  if (status === 401 || status === 403) return providerError('auth', message);
  if (status === 429) return providerError('rate_limited', message);
  if (status === 408 || status === 504) return providerError('timeout', message);
  if (status >= 500) return providerError('unavailable', message);
  if (status >= 400) return providerError('invalid_request', message);
  return providerError('unknown', message);
}

export function classifyTransport(error: TransportError): ProviderError {
  const kind = error.kind === 'receipt_rejected' ? 'invalid_request' : error.kind;
  return providerError(kind, error.message);
}

export type Json = Record<string, unknown>;

export const asObject = (value: unknown): Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : {};
export const asArray = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
export const asText = (value: unknown): string => (typeof value === 'string' ? value : '');
export const asCount = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;

/** The text itself is kept when it is not JSON, so the schema check can reject it. */
export function parseJsonText(text: string): unknown {
  if (text === '') return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

export function encodeRequest(url: string, draft: CompletionDraft, payload: Json): PreparedRequest {
  return {
    requestId: draft.requestId,
    url,
    body: new TextEncoder().encode(JSON.stringify(payload)),
    timeoutMs: draft.timeoutMs,
  };
}

/** A rough count used only to reserve budget. */
export function estimateDraftTokens(draft: CompletionDraft): number {
  const text = JSON.stringify([draft.systemText, draft.messages, draft.tools, draft.outputSchema]);
  return Math.ceil((new TextEncoder().encode(text).length / 3) * 1.1);
}

export type ParsedCompletion = Omit<Completion, 'latencyMs' | 'providerRequestId'>;

export interface Exchange {
  provider: string;
  transport: ModelTransport;
  breaker: CircuitBreaker;
  request: PreparedRequest;
  receipt: EgressReceipt;
  headers: Record<string, string>;
  parse: (body: Json) => ParsedCompletion | null;
}

function readResponse(
  exchange: Exchange,
  response: TransportResponse,
  latencyMs: number,
): Result<Completion, ProviderError> {
  if (response.status < 200 || response.status >= 300) {
    return err(classifyStatus(exchange.provider, response.status));
  }
  const unreadable = providerError('unknown', `${exchange.provider} returned a response that cannot be read`);
  try {
    const body = asObject(JSON.parse(new TextDecoder().decode(response.body)));
    const parsed = exchange.parse(body);
    if (!parsed) return err(unreadable);
    const id = response.headers['request-id'] ?? response.headers['x-request-id'];
    return ok({ ...parsed, latencyMs, providerRequestId: id ?? (asText(body['id']) || null) });
  } catch {
    return err(unreadable);
  }
}

/** One send, no retry here: the review session owns the single retry and reuses the receipt. */
export async function exchangeWithModel(
  exchange: Exchange,
  signal: AbortSignal,
): Promise<Result<Completion, ProviderError>> {
  const { breaker, request, receipt } = exchange;
  if (breaker.isOpen()) {
    return err(
      providerError('unavailable', `${exchange.provider} is disabled after ${BREAKER_THRESHOLD} failed calls`),
    );
  }
  const started = performance.now();
  const sent = await exchange.transport.send(
    {
      url: request.url,
      headers: exchange.headers,
      body: request.body,
      receipt,
      timeoutMs: request.timeoutMs,
    },
    signal,
  );
  const result = sent.ok
    ? readResponse(exchange, sent.value, Math.round(performance.now() - started))
    : err(classifyTransport(sent.error));
  if (result.ok) breaker.success();
  else breaker.failure();
  return result;
}
