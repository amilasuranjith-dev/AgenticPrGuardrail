import { err, ok, type Result } from '../../domain/result.js';
import type { EgressReceipt } from '../../domain/types.js';
import type { PreparedRequest } from '../../ports/llm_provider.js';
import type { Redactor } from '../../ports/redactor.js';
import type { ReceiptAuthority } from './receipt.js';
import { secondScan, type Scan } from './second_scan.js';

export interface EgressError {
  readonly message: string;
}

export interface GateOptions {
  readonly authority: ReceiptAuthority;
  readonly redactor: Redactor;
  readonly provider: string;
  readonly runId: string;
  readonly scan?: Scan;
}

export interface EgressApprover {
  approve(prepared: PreparedRequest): Result<EgressReceipt, EgressError>;
}

/**
 * The only way to get a receipt. It fails closed: a finding or any error means no receipt,
 * so nothing can be sent. Messages never carry payload text.
 */
export class EgressGate implements EgressApprover {
  constructor(private readonly options: GateOptions) {}

  approve(prepared: PreparedRequest): Result<EgressReceipt, EgressError> {
    const { authority, redactor, provider, runId, scan } = this.options;
    try {
      const url = new URL(prepared.url);
      if (url.username !== '' || url.password !== '' || url.search !== '') {
        return err({ message: 'the request URL must not carry credentials or a query' });
      }
      // Copy first: what is checked and hashed cannot be changed by the caller in between.
      const body = new Uint8Array(prepared.body);
      const scanned = secondScan(body, scan);
      if (!scanned.ok) return scanned;

      // Redaction check: the redactor must have nothing left to replace.
      for (const text of scanned.value) {
        const redacted = redactor.redact({ text, origin: 'egress' });
        if (!redacted.ok) return err({ message: 'the redaction check failed' });
        if (redacted.value.text !== text) return err({ message: 'the payload was not fully redacted' });
      }
      return ok(authority.issue({ body, provider, host: url.host, runId }));
    } catch {
      return err({ message: 'the egress gate failed, so nothing is sent' });
    }
  }
}
