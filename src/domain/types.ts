import type { Finding, GuardrailPolicy, Verdict } from '../generated/types.js';

export type {
  BenchmarkCase,
  Candidate,
  Finding,
  RuleMetadata,
  SuppressionFile,
  Verdict,
} from '../generated/types.js';

export type Policy = GuardrailPolicy;
export type Suppression = import('../generated/types.js').SuppressionFile['suppressions'][number];

export type Category = Finding['category'];
export type Severity = Finding['severity'];
export type Origin = Finding['origin'];
export type Disposition = Finding['disposition'];
export type FindingStatus = Finding['status'];
export type FindingVerdict = Finding['verdict'];
export type ModelVerdict = Verdict['verdict'];
export type FindingLocation = Finding['location'];
export type Evidence = Finding['evidence'][number];

/** Money is always a whole number of millionths of a US dollar. */
export type MicroUsd = number;

/** Proof that the redaction gate approved one exact payload. */
export interface EgressReceipt {
  readonly payloadSha256: string;
  readonly provider: string;
  readonly host: string;
  readonly runId: string;
  /** Random ID. A receipt is used once, plus one planned retry. */
  readonly nonce: string;
  readonly expiresAtMs: number;
  readonly hmac: string;
}
