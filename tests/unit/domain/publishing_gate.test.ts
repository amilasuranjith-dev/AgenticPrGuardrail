import { describe, expect, it } from 'vitest';
import { applyPublishingGate, type GateOptions } from '../../../src/domain/publishing_gate.js';
import type { Finding } from '../../../src/domain/types.js';
import { finding } from '../../support/findings.js';

const enforce: GateOptions = { modeOf: () => 'enforce' };
const dispositionOf = (value: Finding, options: GateOptions = enforce) =>
  applyPublishingGate([value], options).findings[0]?.disposition;

describe('publishing gate', () => {
  it('lets a confirmed serious finding of an enforced rule block', () => {
    expect(dispositionOf(finding())).toBe('blocking');
  });

  it.each([
    { origin: 'llm_only' },
    { verdict: 'refuted' },
    { verdict: 'uncertain' },
    { verdict: 'not_verified' },
  ] as const)('never lets %o block, also in strict mode', (changes) => {
    const worst = finding({ ...changes, severity: 'critical', confidence: 0.999 });
    expect(dispositionOf(worst, { ...enforce, strict: true })).not.toBe('blocking');
  });

  it('needs the blocking confidence and an enforced rule', () => {
    expect(dispositionOf(finding({ confidence: 0.79 }))).toBe('advisory');
    expect(dispositionOf(finding(), { modeOf: () => 'advisory' })).toBe('advisory');
  });

  it('lets a medium finding block only in strict mode', () => {
    const medium = finding({ severity: 'medium' });
    expect(dispositionOf(medium)).toBe('advisory');
    expect(dispositionOf(medium, { ...enforce, strict: true })).toBe('blocking');
  });

  it('never makes a finding block', () => {
    expect(dispositionOf(finding({ disposition: 'advisory' }))).toBe('advisory');
  });

  it('limits inline comments to 10 in total and 3 in one file', () => {
    const many = Array.from({ length: 25 }, (_, index) =>
      finding({
        fingerprint: index.toString(16).padStart(64, '0'),
        location: { ...finding().location, path: `src/file${index % 12}.ts`, start_line: index + 1, end_line: index + 1 },
      }),
    );
    const { inline, summary, findings, overflow } = applyPublishingGate(many, enforce);

    expect(inline).toHaveLength(10);
    expect(summary).toHaveLength(15);
    expect(overflow).toBe(15);
    expect(findings.every((each) => each.disposition === 'blocking')).toBe(true);
    const oneFile = many.map((each) => ({ ...each, location: { ...each.location, path: 'src/a.ts' } }));
    expect(applyPublishingGate(oneFile, enforce).inline).toHaveLength(3);
  });

  it('sorts by confidence into inline, summary, and JSON only', () => {
    const [high, middle, low] = [0.6, 0.5, 0.39].map((confidence) =>
      finding({ confidence, disposition: 'advisory' }),
    ) as [Finding, Finding, Finding];
    const result = applyPublishingGate([low, middle, high], enforce);
    expect([result.inline, result.summary, result.jsonOnly]).toEqual([[high], [middle], [low]]);
  });
});
