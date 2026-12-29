import { describe, expect, it } from 'vitest';
import { calibrate, confidenceBand, type CalibrationSignals } from '../../../src/domain/calibration.js';

const base: CalibrationSignals = {
  prior: 0.7,
  verdict: 'not_verified',
  fullPath: false,
  secondAnalyzer: false,
  cutContext: false,
  openGuard: false,
};

describe('calibrate', () => {
  it('keeps the rule prior without any signal', () => {
    expect(calibrate(base)).toBe(0.7);
  });

  it('gives 0.92 for a confirmed finding with a full path', () => {
    expect(calibrate({ ...base, verdict: 'confirmed', fullPath: true })).toBeCloseTo(0.92, 2);
  });

  it('ignores a confidence that a model reports', () => {
    const signals = { ...base, verdict: 'confirmed' as const, modelConfidence: 0.01, confidence: 0.01 };
    expect(calibrate(signals)).toBe(calibrate({ ...base, verdict: 'confirmed' }));
  });

  it('raises for a second analyzer and lowers for a refutation or an open guard', () => {
    expect(calibrate({ ...base, secondAnalyzer: true })).toBeGreaterThan(0.7);
    expect(calibrate({ ...base, verdict: 'refuted' })).toBeCloseTo(0.24, 2);
    expect(calibrate({ ...base, openGuard: true })).toBeLessThan(0.7);
  });

  it('counts a cut context and an open guard once', () => {
    expect(calibrate({ ...base, cutContext: true, openGuard: true })).toBe(calibrate({ ...base, openGuard: true }));
  });

  it('keeps a verdict from a cut context out of the highest band', () => {
    const cut = calibrate({ ...base, prior: 0.95, verdict: 'confirmed', fullPath: true, cutContext: true });
    expect(confidenceBand(cut)).not.toBe('high');
  });

  it.each([0, 1, -3, 7, Number.NaN])('stays between 0 and 1 for prior %s', (prior) => {
    const confidence = calibrate({ ...base, prior, verdict: 'confirmed', fullPath: true, secondAnalyzer: true });
    expect(confidence).toBeGreaterThan(0);
    expect(confidence).toBeLessThan(1);
  });
});
