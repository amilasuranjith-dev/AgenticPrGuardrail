import { err, ok, type Result } from '../../domain/result.js';
import type { Finding, Suppression } from '../../domain/types.js';
import { validateSuppressionFile } from '../../generated/validators.js';

export const SUPPRESSION_FILE = '.guardrail/suppressions.json';
export const MAX_SUPPRESSION_BYTES = 512 * 1024;
export const MAX_SUPPRESSION_DAYS = 180;
const MAX_SUPPRESSION_MS = MAX_SUPPRESSION_DAYS * 24 * 60 * 60 * 1000;

export interface SuppressionError {
  readonly message: string;
}

/** Reads the text of the suppression file. A broken file is an error and never "no suppressions". */
export function parseSuppressions(text: string): Result<readonly Suppression[], SuppressionError> {
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    return err({ message: `${SUPPRESSION_FILE}: the file is not valid JSON` });
  }
  const checked = validateSuppressionFile(document);
  if (!checked.ok) {
    return err({
      message: checked.error.map(({ path, message }) => `${SUPPRESSION_FILE}${path}: ${message}`).join('\n'),
    });
  }
  return ok(checked.value.suppressions);
}

export interface SuppressionOptions {
  readonly suppressions: readonly Suppression[];
  readonly nowMs: number;
  /** Maps a fingerprint to the one the same finding had before a rename. */
  readonly previousFingerprints?: ReadonlyMap<string, string>;
}

/** Why an entry has no effect, or null when it is in force. */
export function suppressionProblem(entry: Suppression, nowMs: number): string | null {
  const expires = entry.expires_at_ms;
  if (entry.actor.trim() === '') return 'it names no author';
  if (expires === undefined || expires === null) return 'it has no expiry date';
  if (expires <= nowMs) return 'it has expired';
  // Both bounds: a creation date in the future must not buy a longer window.
  if (expires - entry.created_at_ms > MAX_SUPPRESSION_MS || expires - nowMs > MAX_SUPPRESSION_MS) {
    return `it lasts longer than ${MAX_SUPPRESSION_DAYS} days`;
  }
  return null;
}

/** One line for each entry that is ignored, so that a reader can fix it. */
export function suppressionNotes(suppressions: readonly Suppression[], nowMs: number): string[] {
  return suppressions.flatMap((entry) => {
    const problem = suppressionProblem(entry, nowMs);
    return problem === null ? [] : [`Suppression ${entry.fingerprint.slice(0, 12)} is ignored: ${problem}.`];
  });
}

/** Marks suppressed findings. They stay in the list, so reports can show what was hidden and why. */
export function applySuppressions(findings: readonly Finding[], options: SuppressionOptions): Finding[] {
  const active = new Map<string, Suppression>();
  for (const entry of options.suppressions) {
    if (suppressionProblem(entry, options.nowMs) === null) active.set(entry.fingerprint, entry);
  }
  return findings.map((finding) => {
    const previous = options.previousFingerprints?.get(finding.fingerprint);
    const entry = active.get(finding.fingerprint) ?? (previous === undefined ? undefined : active.get(previous));
    if (entry === undefined) return finding;
    return {
      ...finding,
      disposition: 'suppressed',
      status: entry.reason === 'accepted_risk' || entry.reason === 'fix_planned' ? 'accepted' : 'dismissed',
      suppression: {
        reason: entry.reason,
        ...(entry.comment === undefined ? {} : { comment: entry.comment }),
        actor: entry.actor,
        expires_at_ms: entry.expires_at_ms ?? null,
      },
    };
  });
}
