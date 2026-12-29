/** SARIF 2.1.0. The same findings always give the same bytes. */
import type { Finding, Severity } from '../../domain/types.js';
import type { Reporter, RunReport } from '../../ports/reporter.js';
import { err, ok } from '../../domain/result.js';

export const MAX_SARIF_BYTES = 10 * 1024 * 1024;
export const MAX_SARIF_RESULTS = 25_000;
const SCHEMA = 'https://json.schemastore.org/sarif-2.1.0.json';
const INFORMATION_URI = 'https://github.com/amilasuranjith-dev/AgenticPrGuardrail';

const LEVEL = { critical: 'error', high: 'error', medium: 'warning', low: 'note', info: 'note' } as const;
const SECURITY_SEVERITY = { critical: '9.5', high: '8.0', medium: '5.5', low: '3.0', info: '1.0' } as const;
const RANK = { critical: 4, high: 3, medium: 2, low: 1, info: 0 } as const satisfies Record<Severity, number>;
const ARCHITECTURE = new Set<string>(['architecture_boundary', 'restricted_import', 'policy_change', 'syntax']);

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** A path inside the repository, URI encoded. An absolute path is cut to its file name. */
function artifactUri(path: string): string {
  const slashed = path.replaceAll('\\', '/').replace(/^(?:\.\/)+/, '');
  const absolute = slashed.startsWith('/') || /^[A-Za-z]:/.test(slashed) || slashed.split('/').includes('..');
  const safe = absolute ? (slashed.split('/').at(-1) ?? 'unknown') : slashed;
  return safe.split('/').map(encodeURIComponent).join('/');
}

// Absolute paths can reach a message through an error text.
const scrubPaths = (text: string): string =>
  text.replace(/(?<![\w./-])(?:[A-Za-z]:[\\/]|\/(?:home|Users|root|tmp|var|private|github|runner)\/)[^\s'"`)]*/g, '<path>');

const physical = (path: string, startLine: number, endLine: number) => ({
  physicalLocation: {
    artifactLocation: { uri: artifactUri(path), uriBaseId: 'SRCROOT' },
    region: { startLine: Math.max(1, startLine), endLine: Math.max(1, startLine, endLine) },
  },
});

function rule(id: string, findings: readonly Finding[]) {
  const [sample] = findings as [Finding, ...Finding[]];
  const severity = findings.reduce<Severity>(
    (worst, item) => (RANK[item.severity] > RANK[worst] ? item.severity : worst),
    'info',
  );
  const security = !ARCHITECTURE.has(sample.category);
  return {
    id,
    shortDescription: { text: sample.title },
    fullDescription: { text: sample.title },
    help: { text: scrubPaths(sample.remediation.summary) },
    defaultConfiguration: { level: LEVEL[severity] },
    properties: {
      tags: [sample.category, ...(security ? ['security'] : []), ...sample.cwe],
      ...(security ? { 'security-severity': SECURITY_SEVERITY[severity] } : {}),
    },
  };
}

function result(finding: Finding, ruleIndex: number) {
  const { location, suppression } = finding;
  return {
    ruleId: finding.rule_id,
    ruleIndex,
    level: LEVEL[finding.severity],
    message: { text: scrubPaths(finding.message) },
    locations: [physical(location.path, location.start_line, location.end_line)],
    relatedLocations: finding.evidence.map((item, index) => ({
      id: index + 1,
      message: { text: item.role },
      ...physical(item.path, item.start_line, item.end_line),
    })),
    partialFingerprints: { 'guardrailFingerprint/v1': finding.fingerprint },
    ...(suppression === null
      ? {}
      : {
          suppressions: [
            { kind: 'external', justification: scrubPaths(suppression.comment ?? suppression.reason) },
          ],
        }),
    properties: {
      confidence: finding.confidence,
      origin: finding.origin,
      verdict: finding.verdict,
      disposition: finding.disposition,
    },
  };
}

function document(findings: readonly Finding[], version: string, dropped: number): string {
  const byRule = new Map<string, Finding[]>();
  for (const finding of findings) {
    const group = byRule.get(finding.rule_id);
    if (group === undefined) byRule.set(finding.rule_id, [finding]);
    else group.push(finding);
  }
  const ids = [...byRule.keys()].sort(compare);
  const ordered = [...findings].sort(
    (a, b) =>
      compare(artifactUri(a.location.path), artifactUri(b.location.path)) ||
      a.location.start_line - b.location.start_line ||
      compare(a.rule_id, b.rule_id) ||
      compare(a.fingerprint, b.fingerprint),
  );
  const notice =
    dropped === 0
      ? {}
      : {
          invocations: [
            {
              executionSuccessful: true,
              toolExecutionNotifications: [
                {
                  level: 'warning',
                  message: {
                    text: `The report was truncated: ${dropped} less severe result(s) were left out to stay within the size limits.`,
                  },
                },
              ],
            },
          ],
        };
  return `${JSON.stringify({
    $schema: SCHEMA,
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'AgenticPrGuardrail',
            version,
            informationUri: INFORMATION_URI,
            rules: ids.map((id) => rule(id, byRule.get(id) as Finding[])),
          },
        },
        columnKind: 'utf16CodeUnits',
        ...notice,
        results: ordered.map((finding) => result(finding, ids.indexOf(finding.rule_id))),
      },
    ],
  })}\n`;
}

export interface SarifLimits {
  readonly maxBytes?: number;
  readonly maxResults?: number;
}

export function formatSarif(run: RunReport, version: string, limits: SarifLimits = {}): string {
  const maxBytes = limits.maxBytes ?? MAX_SARIF_BYTES;
  // Most severe first, so that truncation drops the least important results.
  const ranked = [...run.findings].sort(
    (a, b) => RANK[b.severity] - RANK[a.severity] || compare(a.fingerprint, b.fingerprint),
  );
  let count = Math.min(ranked.length, limits.maxResults ?? MAX_SARIF_RESULTS);
  for (;;) {
    const text = document(ranked.slice(0, count), version, ranked.length - count);
    const bytes = Buffer.byteLength(text, 'utf8');
    if (bytes <= maxBytes || count === 0) return text;
    count = Math.min(count - 1, Math.floor((count * maxBytes) / bytes));
  }
}

export class SarifReporter implements Reporter {
  constructor(
    private readonly write: (text: string) => void | Promise<void>,
    private readonly version: string,
  ) {}

  async report(run: RunReport) {
    try {
      await this.write(formatSarif(run, this.version));
      return ok(undefined);
    } catch (error) {
      return err({ message: `cannot write the SARIF report: ${error instanceof Error ? error.message : 'unknown'}` });
    }
  }
}
