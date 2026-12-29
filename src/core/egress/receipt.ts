import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { err, ok, type Result } from '../../domain/result.js';
import type { EgressReceipt } from '../../domain/types.js';
import type { Clock } from '../../ports/clock.js';

export const GATE_VERSION = '1';
export const RECEIPT_TTL_MS = 60_000;

export interface ReceiptError {
  readonly message: string;
}

/** What the receipt must match at the moment of sending. */
export interface SendTarget {
  readonly body: Uint8Array;
  readonly provider: string;
  readonly host: string;
  readonly runId: string;
}

export interface ReceiptFields {
  readonly body: Uint8Array;
  readonly provider: string;
  readonly host: string;
  readonly runId: string;
}

type Use = { state: 'sending' | 'retry_allowed' | 'spent'; attempts: number };

export const sha256Hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** Issues and checks receipts with a random key that lives only in this process. */
export class ReceiptAuthority {
  private readonly key = randomBytes(32);
  private readonly uses = new Map<string, Use>();
  private readonly clock: Clock;

  constructor(clock: Clock) {
    this.clock = clock;
  }

  issue(fields: ReceiptFields): EgressReceipt {
    const unsigned = {
      payloadSha256: sha256Hex(fields.body),
      provider: fields.provider,
      host: fields.host,
      runId: fields.runId,
      nonce: randomBytes(16).toString('hex'),
      expiresAtMs: this.clock.nowMs() + RECEIPT_TTL_MS,
    };
    return { ...unsigned, hmac: this.sign(unsigned) };
  }

  /** Checks a receipt without using it up. */
  verify(receipt: EgressReceipt, target: SendTarget): Result<void, ReceiptError> {
    const refuse = (message: string): Result<never, ReceiptError> => err({ message: `receipt refused: ${message}` });
    const expected = Buffer.from(this.sign(receipt), 'hex');
    const given = Buffer.from(receipt.hmac, 'hex');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return refuse('bad signature');
    if (this.clock.nowMs() >= receipt.expiresAtMs) return refuse('expired');
    if (receipt.provider !== target.provider) return refuse('wrong provider');
    if (receipt.host !== target.host) return refuse('wrong host');
    if (receipt.runId !== target.runId) return refuse('wrong run');
    if (receipt.payloadSha256 !== sha256Hex(target.body)) return refuse('the payload changed');
    return ok(undefined);
  }

  /** Verifies and marks one attempt. Call `settle` when the attempt ends. */
  redeem(receipt: EgressReceipt, target: SendTarget): Result<void, ReceiptError> {
    const checked = this.verify(receipt, target);
    if (!checked.ok) return checked;
    const use = this.uses.get(receipt.nonce);
    if (use !== undefined && use.state !== 'retry_allowed') return err({ message: 'receipt refused: already used' });
    this.uses.set(receipt.nonce, { state: 'sending', attempts: (use?.attempts ?? 0) + 1 });
    return ok(undefined);
  }

  /** Only a first attempt that failed in a retryable way may be repeated, and only once. */
  settle(receipt: EgressReceipt, retryable: boolean): void {
    const use = this.uses.get(receipt.nonce);
    if (use === undefined) return;
    use.state = retryable && use.attempts === 1 ? 'retry_allowed' : 'spent';
  }

  private sign(fields: Omit<EgressReceipt, 'hmac'>): string {
    const text = JSON.stringify([
      GATE_VERSION,
      fields.payloadSha256,
      fields.provider,
      fields.host,
      fields.runId,
      fields.nonce,
      fields.expiresAtMs,
    ]);
    return createHmac('sha256', this.key).update(text, 'utf8').digest('hex');
  }
}
