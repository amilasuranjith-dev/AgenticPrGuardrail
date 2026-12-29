import { createHash } from 'node:crypto';

export const FINGERPRINT_VERSION = 1;

/** A line number is never part of a fingerprint, so it survives a rebase. */
export interface FingerprintInput {
  readonly ruleId: string;
  /** Repository relative path. */
  readonly path: string;
  readonly symbol: string | null;
  /**
   * Sink text with comments removed, whitespace collapsed and literals replaced by a type name.
   * For a secret this is the secret type and variable name, never the secret or its hash.
   */
  readonly normalizedSink: string;
  /** Occurrence number inside the symbol. */
  readonly occurrence: number;
}

export function normalizePath(path: string): string {
  return path.replaceAll('\\', '/').replace(/^(?:\.\/)+/, '');
}

export function computeFingerprint(input: FingerprintInput): string {
  const parts = [
    FINGERPRINT_VERSION,
    input.ruleId,
    normalizePath(input.path),
    input.symbol,
    input.normalizedSink,
    input.occurrence,
  ];
  return createHash('sha256').update(JSON.stringify(parts), 'utf8').digest('hex');
}

export function findingId(fingerprint: string): string {
  return `F${fingerprint.slice(0, 16)}`;
}

export interface RenameFingerprints {
  readonly current: string;
  /** Used to match suppressions that were written before the rename. */
  readonly previous: string;
}

export function computeRenameFingerprints(
  input: FingerprintInput,
  previousPath: string,
): RenameFingerprints {
  return {
    current: computeFingerprint(input),
    previous: computeFingerprint({ ...input, path: previousPath }),
  };
}
