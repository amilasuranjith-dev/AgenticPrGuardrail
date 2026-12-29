import { deduplicate } from '../../domain/deduplicate.js';
import { applyPublishingGate } from '../../domain/publishing_gate.js';
import type { Finding, Policy } from '../../domain/types.js';
import { applySuppressions, type SuppressionOptions } from '../policy/suppressions.js';
import { RULES } from '../rules/registry.js';

/** The last step of every run: merge duplicates, hide what was suppressed, then decide what may block. */
export function finalizeFindings(
  findings: readonly Finding[],
  policy: Policy,
  suppression?: SuppressionOptions,
): readonly Finding[] {
  const unique = deduplicate(findings, suppression?.previousFingerprints);
  return applyPublishingGate(suppression === undefined ? unique : applySuppressions(unique, suppression), {
    ...(policy.confidence === undefined ? {} : { thresholds: policy.confidence }),
    strict: policy.review?.strict === true,
    modeOf: (ruleId) => policy.rules?.[ruleId]?.mode ?? RULES.get(ruleId)?.default_mode,
  }).findings;
}
