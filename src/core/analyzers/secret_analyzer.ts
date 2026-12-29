import { computeFingerprint, findingId, type Fingerprinter } from '../../domain/fingerprint.js';
import type { Finding } from '../../domain/types.js';
import { SECRET_FIX, SECRET_MESSAGE, SECRET_RULES, type SecretRule } from '../rules/secret_rules.js';
import { SECRET_TYPES } from '../secrets/patterns.js';
import { scanText } from '../secrets/scanner.js';

export const SECRET_ANALYZER_VERSION = '0.1.0';

/** Added lines that follow each other in one file. */
export interface AddedBlock {
  readonly path: string;
  readonly startLine: number;
  readonly lines: readonly string[];
}

export interface SecretAnalysisInput {
  readonly blocks: readonly AddedBlock[];
  readonly run: Finding['run'];
  readonly nowMs: number;
  readonly fingerprint?: Fingerprinter;
}

export function analyzeSecrets(input: SecretAnalysisInput): Finding[] {
  const findings: Finding[] = [];
  const occurrences = new Map<string, number>();

  for (const block of input.blocks) {
    const text = block.lines.join('\n');
    for (const match of scanText(text)) {
      const rule = SECRET_RULES[match.ruleId] as SecretRule;
      const startLine = block.startLine + match.line - 1;
      const endLine = startLine + text.slice(match.start, match.end).split('\n').length - 1;

      // The sink is the secret type and variable name, never the secret or a hash of it.
      const sink = `${SECRET_TYPES[match.ruleId]} ${match.name ?? ''}`;
      const key = JSON.stringify([block.path, sink]);
      const occurrence = (occurrences.get(key) ?? 0) + 1;
      occurrences.set(key, occurrence);
      const fingerprint = (input.fingerprint ?? computeFingerprint)({
        ruleId: match.ruleId,
        path: block.path,
        symbol: null,
        normalizedSink: sink,
        occurrence,
      });

      const confidence = match.checksumVerified ? 0.99 : rule.confidence;
      const shown = match.name === null ? match.preview : `${match.name} = ${match.preview}`;
      findings.push({
        schema_version: '1.0',
        finding_id: findingId(fingerprint),
        fingerprint,
        rule_id: match.ruleId,
        title: rule.title,
        category: 'secret',
        cwe: ['CWE798'],
        severity: rule.severity,
        confidence,
        confidence_band: confidence >= 0.8 ? 'high' : confidence >= 0.6 ? 'medium' : 'low',
        origin: 'deterministic',
        analyzers: [{ name: 'secret_scanner', version: SECRET_ANALYZER_VERSION }],
        verdict: 'not_required',
        disposition: rule.disposition,
        status: 'open',
        location: {
          path: block.path,
          start_line: startLine,
          end_line: endLine,
          side: 'RIGHT',
          symbol: null,
          in_diff: true,
        },
        evidence: [
          {
            role: 'sink',
            path: block.path,
            start_line: startLine,
            end_line: endLine,
            commit_sha: input.run.head_sha,
            snippet: shown,
          },
        ],
        message: SECRET_MESSAGE,
        remediation: {
          summary: SECRET_FIX,
          example_before: null,
          example_after: null,
          auto_applicable: false,
        },
        suppression: null,
        run: input.run,
        created_at_ms: input.nowMs,
      });
    }
  }
  return findings;
}
