import { describe, expect, it } from 'vitest';
import { formatSarif } from '../../../src/adapters/reporters/sarif.js';
import type { Finding } from '../../../src/domain/types.js';
import type { RunReport } from '../../../src/ports/reporter.js';
import { finding } from '../../support/findings.js';

const report = (findings: readonly Finding[]): RunReport => ({
  runId: 'run',
  baseSha: 'b'.repeat(40),
  headSha: 'c'.repeat(40),
  findings,
  filesChanged: 1,
  filesChecked: 1,
  skipped: [],
  durationMs: 1,
  modelUsed: false,
  policySource: 'defaults' as RunReport['policySource'],
  notes: [],
  degraded: [],
});

const at = (path: string) => ({ ...finding({}).location, path });
const parse = (text: string) => JSON.parse(text).runs[0];
const hex = (n: number) => n.toString(16).padStart(64, '0');

describe('SARIF reporter', () => {
  it('maps severity to level and carries the fingerprint', () => {
    const severities = ['critical', 'high', 'medium', 'low', 'info'] as const;
    const run = parse(
      formatSarif(report(severities.map((severity, i) => finding({ severity, fingerprint: hex(i) }))), '0.1.0'),
    );
    const levels = Object.fromEntries(
      run.results.map((r: { partialFingerprints: Record<string, string>; level: string }) => [
        r.partialFingerprints['guardrailFingerprint/v1'],
        r.level,
      ]),
    );
    expect(severities.map((_, i) => levels[hex(i)])).toEqual(['error', 'error', 'warning', 'note', 'note']);
  });

  it('does not depend on the order of the findings', () => {
    const items = [finding({ fingerprint: hex(2), location: at('b.ts') }), finding({ fingerprint: hex(1) })];
    expect(formatSarif(report(items), '0.1.0')).toBe(formatSarif(report([...items].reverse()), '0.1.0'));
  });

  it('encodes spaces and Unicode, and never shows an absolute path', () => {
    const text = formatSarif(
      report([
        finding({ location: at('src/my files/é.ts') }),
        finding({
          fingerprint: hex(1),
          location: at('C:\\Users\\someone\\secret.ts'),
          message: 'failed to read /home/someone/project/file.ts here',
        }),
      ]),
      '0.1.0',
    );
    expect(text).toContain('src/my%20files/%C3%A9.ts');
    expect(text).not.toContain('someone');
  });

  it('records a suppression', () => {
    const suppression = { reason: 'accepted_risk', actor: 'reviewer', expires_at_ms: 1 } as const;
    const run = parse(formatSarif(report([finding({ suppression, disposition: 'suppressed' })]), '0.1.0'));
    expect(run.results[0].suppressions).toEqual([{ kind: 'external', justification: 'accepted_risk' }]);
  });

  it('keeps the most severe results within the limits and says what was left out', () => {
    const items = [
      finding({ severity: 'low', fingerprint: hex(1) }),
      finding({ severity: 'critical', fingerprint: hex(2) }),
    ];
    const run = parse(formatSarif(report(items), '0.1.0', { maxResults: 1 }));
    expect(run.results).toHaveLength(1);
    expect(run.results[0].level).toBe('error');
    expect(run.invocations[0].toolExecutionNotifications[0].message.text).toContain('truncated');
    const small = formatSarif(report(items), '0.1.0', { maxBytes: 2000 });
    expect(Buffer.byteLength(small)).toBeLessThanOrEqual(2000);
  });
});
