import { describe, expect, it } from 'vitest';
import { deduplicate } from '../../../src/domain/deduplicate.js';
import { finding } from '../../support/findings.js';

const [first, second] = ['a'.repeat(64), 'b'.repeat(64)];

describe('deduplicate', () => {
  it('merges findings with one fingerprint and keeps the strongest proof', () => {
    const guess = finding({
      origin: 'llm_only',
      verdict: 'uncertain',
      disposition: 'advisory',
      confidence: 0.99,
      severity: 'critical',
      analyzers: [{ name: 'llm_discovery', version: '1' }],
    });
    const proven = finding();
    for (const input of [
      [guess, proven],
      [proven, guess],
    ]) {
      const [merged, ...rest] = deduplicate(input);
      expect(rest).toEqual([]);
      expect(merged).toMatchObject({ origin: 'hybrid', verdict: 'confirmed', confidence: 0.92, severity: 'critical' });
      expect(merged?.analyzers.map((analyzer) => analyzer.name).sort()).toEqual(['ast_analyzer', 'llm_discovery']);
    }
  });

  it('matches the fingerprint a finding had before a rename', () => {
    const findings = [finding({ fingerprint: first }), finding({ fingerprint: second })];
    expect(deduplicate(findings)).toHaveLength(2);
    expect(deduplicate(findings, new Map([[second, first]]))).toHaveLength(1);
  });

  it('keeps different problems apart, in their order', () => {
    const findings = [finding({ fingerprint: first }), finding({ fingerprint: second, category: 'ssrf' })];
    expect(deduplicate(findings)).toEqual(findings);
  });
});
