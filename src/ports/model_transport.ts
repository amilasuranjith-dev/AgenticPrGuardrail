import type { Result } from '../domain/result.js';
import type { EgressReceipt } from '../domain/types.js';

export interface TransportRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  /** The exact bytes that the receipt covers. */
  readonly body: Uint8Array;
  readonly receipt: EgressReceipt;
  readonly timeoutMs: number;
}

export interface TransportResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

export interface TransportError {
  readonly kind: 'receipt_rejected' | 'timeout' | 'unavailable';
  readonly message: string;
}

export interface ModelTransport {
  send(request: TransportRequest, signal: AbortSignal): Promise<Result<TransportResponse, TransportError>>;
}
