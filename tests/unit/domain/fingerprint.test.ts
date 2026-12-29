import { createHash } from 'node:crypto';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  computeFingerprint,
  computeRenameFingerprints,
  findingId,
  normalizePath,
  type FingerprintInput,
} from '../../../src/domain/fingerprint.js';

const base: FingerprintInput = {
  ruleId: 'GR_SQL_CONCAT',
  path: 'src/db/users.ts',
  symbol: 'findUser',
  normalizedSink: 'db.query(string + name)',
  occurrence: 1,
};

// Stands in for an analyzer: finds the sink, and reports the line beside the fingerprint input.
function locate(source: string): { line: number; fingerprint: string } {
  const lines = source.split('\n');
  const index = lines.findIndex((line) => line.includes('db.query('));
  return {
    line: index + 1,
    fingerprint: computeFingerprint({ ...base, normalizedSink: (lines[index] ?? '').trim() }),
  };
}

describe('computeFingerprint', () => {
  it('is the SHA256 of the compact JSON array', () => {
    // The format is fixed: a change here breaks every stored suppression.
    const json = '[1,"GR_SQL_CONCAT","src/db/users.ts","findUser","db.query(string + name)",1]';
    expect(computeFingerprint(base)).toBe(createHash('sha256').update(json).digest('hex'));
  });

  it('does not change when 20 lines are added above the finding', () => {
    const before = locate('  db.query("select " + name);');
    const after = locate(`${'// new\n'.repeat(20)}  db.query("select " + name);`);
    expect(after.line).toBe(before.line + 20);
    expect(after.fingerprint).toBe(before.fingerprint);
  });

  it.each([
    { ruleId: 'GR_OTHER_RULE' },
    { path: 'src/db/admin.ts' },
    { symbol: null },
    { normalizedSink: 'db.query(string)' },
    { occurrence: 2 },
  ])('changes with %j', (change) => {
    expect(computeFingerprint({ ...base, ...change })).not.toBe(computeFingerprint(base));
  });

  it('treats path separators and a leading dot segment as the same path', () => {
    expect(computeFingerprint({ ...base, path: '.\\src\\db\\users.ts' })).toBe(computeFingerprint(base));
  });

  it('does not confuse values that move between fields', () => {
    expect(computeFingerprint({ ...base, ruleId: 'ab', path: 'c' })).not.toBe(
      computeFingerprint({ ...base, ruleId: 'a', path: 'bc' }),
    );
  });

  it('does not collide for different inputs in 10,000 samples', () => {
    const input = fc.record({
      ruleId: fc.string(),
      path: fc.string(),
      symbol: fc.option(fc.string(), { nil: null }),
      normalizedSink: fc.string(),
      occurrence: fc.nat(),
    });
    const key = (value: FingerprintInput): string =>
      JSON.stringify([
        value.ruleId,
        normalizePath(value.path),
        value.symbol,
        value.normalizedSink,
        value.occurrence,
      ]);
    fc.assert(
      fc.property(input, input, (left, right) => {
        expect(computeFingerprint(left) === computeFingerprint(right)).toBe(key(left) === key(right));
      }),
      { numRuns: 10_000 },
    );
  });
});

describe('findingId', () => {
  it('is F plus the first 16 characters', () => {
    const fingerprint = computeFingerprint(base);
    expect(findingId(fingerprint)).toBe(`F${fingerprint.slice(0, 16)}`);
    expect(findingId(fingerprint)).toMatch(/^F[0-9a-f]{16}$/);
  });
});

describe('computeRenameFingerprints', () => {
  it('gives the old fingerprint for the old path', () => {
    const renamed = { ...base, path: 'src/storage/users.ts' };
    const result = computeRenameFingerprints(renamed, base.path);
    expect(result.previous).toBe(computeFingerprint(base));
    expect(result.current).toBe(computeFingerprint(renamed));
    expect(result.current).not.toBe(result.previous);
  });
});
