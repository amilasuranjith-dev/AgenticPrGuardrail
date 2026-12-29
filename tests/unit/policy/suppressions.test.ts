import { describe, expect, it } from 'vitest';
import { finalizeFindings } from '../../../src/core/pipeline/finalize.js';
import {
  applySuppressions,
  parseSuppressions,
  suppressionProblem,
} from '../../../src/core/policy/suppressions.js';
import type { Suppression } from '../../../src/domain/types.js';
import { finding } from '../../support/findings.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;

const entry = (changes: Partial<Suppression> = {}): Suppression => ({
  fingerprint: 'a'.repeat(64),
  reason: 'false_positive',
  actor: 'reviewer',
  created_at_ms: NOW - DAY,
  expires_at_ms: NOW + 30 * DAY,
  ...changes,
});

describe('suppressions', () => {
  it('hides a matching finding and records who, why, and until when', () => {
    const [result] = applySuppressions([finding({})], { suppressions: [entry()], nowMs: NOW });
    expect(result?.disposition).toBe('suppressed');
    expect(result?.status).toBe('dismissed');
    expect(result?.suppression).toEqual({ reason: 'false_positive', actor: 'reviewer', expires_at_ms: NOW + 30 * DAY });
  });

  it('brings a finding back once the entry expires', () => {
    const suppressions = [entry({ expires_at_ms: NOW })];
    const [result] = applySuppressions([finding({})], { suppressions, nowMs: NOW });
    expect(result?.disposition).not.toBe('suppressed');
    expect(result?.suppression).toBeNull();
  });

  it('refuses an entry without an expiry, without an author, or longer than 180 days', () => {
    const { expires_at_ms: _, ...forever } = entry();
    expect(suppressionProblem(forever, NOW)).toContain('expiry');
    expect(suppressionProblem(entry({ actor: '  ' }), NOW)).toContain('author');
    expect(suppressionProblem(entry({ expires_at_ms: NOW + 181 * DAY }), NOW)).toContain('180');
    const postDated = entry({ created_at_ms: NOW + 100 * DAY, expires_at_ms: NOW + 250 * DAY });
    expect(suppressionProblem(postDated, NOW)).toContain('180');
    expect(suppressionProblem(entry({ created_at_ms: NOW, expires_at_ms: NOW + 180 * DAY }), NOW)).toBeNull();
  });

  it('matches the fingerprint from before a rename', () => {
    const previousFingerprints = new Map([['b'.repeat(64), 'a'.repeat(64)]]);
    const [result] = applySuppressions([finding({ fingerprint: 'b'.repeat(64) })], {
      suppressions: [entry()],
      nowMs: NOW,
      previousFingerprints,
    });
    expect(result?.disposition).toBe('suppressed');
  });

  it('stops a suppressed finding from blocking', () => {
    const [result] = finalizeFindings([finding({})], {} as never, { suppressions: [entry()], nowMs: NOW });
    expect(result?.disposition).toBe('suppressed');
  });

  it('treats a broken file as an error, not as an empty list', () => {
    expect(parseSuppressions('{').ok).toBe(false);
    expect(parseSuppressions('{"version":2,"suppressions":[]}').ok).toBe(false);
    expect(parseSuppressions(JSON.stringify({ version: 1, suppressions: [entry()] })).ok).toBe(true);
  });
});
