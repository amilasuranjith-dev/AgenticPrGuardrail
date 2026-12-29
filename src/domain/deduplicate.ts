import type { Finding } from '../generated/types.js';

const MAX_EVIDENCE = 8;

const SEVERITY_RANK = { critical: 4, high: 3, medium: 2, low: 1, info: 0 } as const;
const VERDICT_RANK = { not_required: 4, confirmed: 3, refuted: 2, uncertain: 1, not_verified: 0 } as const;
const ORIGIN_RANK = { hybrid: 2, deterministic: 1, llm_only: 0 } as const;

/** Positive when `a` has the stronger proof. A model only finding never outranks an analyzer. */
function compareProof(a: Finding, b: Finding): number {
  return (
    Number(a.origin !== 'llm_only') - Number(b.origin !== 'llm_only') ||
    VERDICT_RANK[a.verdict] - VERDICT_RANK[b.verdict] ||
    ORIGIN_RANK[a.origin] - ORIGIN_RANK[b.origin] ||
    a.evidence.length - b.evidence.length ||
    a.confidence - b.confidence
  );
}

function sameProblem(a: Finding, b: Finding, previous: ReadonlyMap<string, string>): boolean {
  if (a.fingerprint === b.fingerprint) return true;
  // A renamed file gives a new fingerprint. The one from before the rename still matches.
  if (previous.get(a.fingerprint) === b.fingerprint || previous.get(b.fingerprint) === a.fingerprint) return true;
  const [left, right] = [a.location, b.location];
  return (
    a.category === b.category &&
    left.symbol !== null &&
    left.symbol === right.symbol &&
    left.path === right.path &&
    left.side === right.side &&
    left.start_line <= right.end_line &&
    right.start_line <= left.end_line
  );
}

function merge(a: Finding, b: Finding): Finding {
  const [kept, other] = compareProof(b, a) > 0 ? [b, a] : [a, b];
  const evidence = new Map(
    [...kept.evidence, ...other.evidence].map((item) => [
      JSON.stringify([item.role, item.path, item.start_line, item.end_line, item.snippet]),
      item,
    ]),
  );
  const analyzers = new Map([...kept.analyzers, ...other.analyzers].map((item) => [item.name, item]));
  return {
    ...kept,
    severity: SEVERITY_RANK[other.severity] > SEVERITY_RANK[kept.severity] ? other.severity : kept.severity,
    confidence: other.verdict === kept.verdict ? Math.max(kept.confidence, other.confidence) : kept.confidence,
    confidence_band:
      other.verdict === kept.verdict && other.confidence > kept.confidence
        ? other.confidence_band
        : kept.confidence_band,
    analyzers: [...analyzers.values()] as Finding['analyzers'],
    evidence: [...evidence.values()].slice(0, MAX_EVIDENCE) as Finding['evidence'],
  };
}

/**
 * Keeps the order of first appearance.
 * `previousFingerprints` maps a fingerprint to the one the same finding had before a rename.
 */
export function deduplicate(
  findings: readonly Finding[],
  previousFingerprints: ReadonlyMap<string, string> = new Map(),
): Finding[] {
  const unique: Finding[] = [];
  for (const finding of findings) {
    const at = unique.findIndex((known) => sameProblem(known, finding, previousFingerprints));
    if (at === -1) unique.push(finding);
    else unique[at] = merge(unique[at] as Finding, finding);
  }
  return unique;
}
