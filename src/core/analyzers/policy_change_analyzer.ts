import { computeFingerprint, findingId, type Fingerprinter } from '../../domain/fingerprint.js';
import { matchesAny } from '../../domain/glob.js';
import type { Finding, Policy } from '../../domain/types.js';
import { ARCHITECTURE_RULES } from '../rules/architecture_rules.js';

export const POLICY_CHANGE_ANALYZER_VERSION = '0.1.0';

/** Files that decide what gets checked. The policy itself cannot take a path off this list. */
const WATCHED = ['.guardrail.yml', '.guardrail/**', '.github/workflows/**'];

export interface ChangedPath {
  readonly path: string;
  readonly previousPath: string | null;
  readonly status: string;
  /** The first changed line, on the new side unless the change only removes lines. */
  readonly line: number;
  readonly side: 'RIGHT' | 'LEFT';
}

export interface PolicyChangeInput {
  readonly files: readonly ChangedPath[];
  readonly policy: Policy;
  readonly run: Finding['run'];
  readonly nowMs: number;
  readonly fingerprint?: Fingerprinter;
}

export function analyzePolicyChanges(input: PolicyChangeInput): Finding[] {
  const rule = ARCHITECTURE_RULES.GR_POLICY_CHANGE;
  const override = input.policy.rules?.['GR_POLICY_CHANGE'];
  const findings: Finding[] = [];

  for (const file of input.files) {
    const watched =
      matchesAny(WATCHED, file.path) || (file.previousPath !== null && matchesAny(WATCHED, file.previousPath));
    if (!watched) continue;

    const fingerprint = (input.fingerprint ?? computeFingerprint)({
      ruleId: 'GR_POLICY_CHANGE',
      path: file.path,
      symbol: null,
      normalizedSink: file.status,
      occurrence: 1,
    });
    const line = Math.max(1, file.line);

    findings.push({
      schema_version: '1.0',
      finding_id: findingId(fingerprint),
      fingerprint,
      rule_id: 'GR_POLICY_CHANGE',
      title: rule.title,
      category: rule.category,
      cwe: [],
      severity: override?.severity ?? rule.severity,
      confidence: 1,
      confidence_band: 'high',
      origin: 'deterministic',
      analyzers: [{ name: 'policy_engine', version: POLICY_CHANGE_ANALYZER_VERSION }],
      verdict: 'not_required',
      // Always shown, whatever the mode says, and blocking only when the policy asks for it.
      disposition: override?.mode === 'enforce' ? 'blocking' : 'advisory',
      status: 'open',
      location: { path: file.path, start_line: line, end_line: line, side: file.side, symbol: null, in_diff: true },
      evidence: [
        {
          role: 'context',
          path: file.path,
          start_line: line,
          end_line: line,
          commit_sha: input.run.head_sha,
          snippet: `${file.status}: ${file.path}`.slice(0, 600),
        },
      ],
      message: rule.message,
      remediation: {
        summary: rule.remediation,
        example_before: null,
        example_after: null,
        auto_applicable: false,
      },
      suppression: null,
      run: input.run,
      created_at_ms: input.nowMs,
    });
  }
  return findings;
}
