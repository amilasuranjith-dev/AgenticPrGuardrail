import type { Finding } from '../generated/types.js';

export const DEFAULT_THRESHOLDS = { blocking: 0.8, inline: 0.6, summary: 0.4 } as const;
export const MAX_INLINE = 10;
export const MAX_INLINE_PER_FILE = 3;

export interface GateOptions {
  readonly thresholds?: { readonly blocking?: number; readonly inline?: number; readonly summary?: number };
  /** Lets `medium` findings block. It changes nothing else. */
  readonly strict?: boolean;
  readonly modeOf: (ruleId: string) => string | undefined;
}

export interface GateResult {
  /** Every finding, in the order given, with its final disposition. */
  readonly findings: readonly Finding[];
  readonly inline: readonly Finding[];
  readonly summary: readonly Finding[];
  readonly jsonOnly: readonly Finding[];
  /** Findings that were moved from inline to the summary by a limit. */
  readonly overflow: number;
}

const SEVERITY_RANK = { critical: 4, high: 3, medium: 2, low: 1, info: 0 } as const;

const isSevere = (finding: Finding): boolean => finding.severity === 'critical' || finding.severity === 'high';

export function canBlock(finding: Finding, options: GateOptions): boolean {
  return (
    finding.origin !== 'llm_only' &&
    (finding.verdict === 'confirmed' || finding.verdict === 'not_required') &&
    finding.confidence >= (options.thresholds?.blocking ?? DEFAULT_THRESHOLDS.blocking) &&
    (isSevere(finding) || (options.strict === true && finding.severity === 'medium')) &&
    options.modeOf(finding.rule_id) === 'enforce'
  );
}

/** Blocking first, then the worst and most certain. Ties are settled by place, so runs agree. */
function byImportance(a: Finding, b: Finding): number {
  return (
    Number(b.disposition === 'blocking') - Number(a.disposition === 'blocking') ||
    SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] ||
    b.confidence - a.confidence ||
    (a.location.path < b.location.path ? -1 : a.location.path > b.location.path ? 1 : 0) ||
    a.location.start_line - b.location.start_line ||
    (a.fingerprint < b.fingerprint ? -1 : a.fingerprint > b.fingerprint ? 1 : 0)
  );
}

/** The gate only lowers a disposition. It never makes a finding block. */
export function applyPublishingGate(findings: readonly Finding[], options: GateOptions): GateResult {
  const gated = findings.map((finding) =>
    finding.disposition === 'blocking' && !canBlock(finding, options)
      ? { ...finding, disposition: 'advisory' as const }
      : finding,
  );

  const inlineFrom = options.thresholds?.inline ?? DEFAULT_THRESHOLDS.inline;
  const summaryFrom = options.thresholds?.summary ?? DEFAULT_THRESHOLDS.summary;
  const inline: Finding[] = [];
  const summary: Finding[] = [];
  const jsonOnly: Finding[] = [];
  const perFile = new Map<string, number>();
  let overflow = 0;

  for (const finding of [...gated].sort(byImportance)) {
    if (finding.disposition === 'suppressed') {
      // A refuted serious finding of an analyzer stays visible as "checked and lowered".
      const lowered = finding.verdict === 'refuted' && finding.origin !== 'llm_only' && isSevere(finding);
      (lowered ? summary : jsonOnly).push(finding);
    } else if (finding.confidence >= inlineFrom && finding.location.in_diff) {
      const used = perFile.get(finding.location.path) ?? 0;
      if (inline.length < MAX_INLINE && used < MAX_INLINE_PER_FILE) {
        inline.push(finding);
        perFile.set(finding.location.path, used + 1);
      } else {
        summary.push(finding);
        overflow += 1;
      }
    } else if (finding.confidence >= summaryFrom || finding.disposition === 'blocking') {
      summary.push(finding);
    } else {
      jsonOnly.push(finding);
    }
  }

  return { findings: gated, inline, summary, jsonOnly, overflow };
}
