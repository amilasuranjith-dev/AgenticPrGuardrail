import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { compareToBaseline } from '../../../src/composition/bench/gates.js';
import { confirmingOracle } from '../../../src/composition/bench/oracle.js';
import { RecordingStore, serializeRecordings } from '../../../src/composition/bench/recordings.js';
import { lostCases, runSuite, type SuiteOptions } from '../../../src/composition/bench/runner.js';
import type { BenchmarkSuiteResult } from '../../../src/composition/bench/types.js';

const root = fileURLToPath(new URL('../../..', import.meta.url));
// No holdout and an in-memory store, so the test does not depend on committed recordings.
const run = (options: Partial<SuiteOptions>): Promise<BenchmarkSuiteResult> => runSuite({ root, env: {}, ...options });

const store = new RecordingStore();
let first: BenchmarkSuiteResult;

beforeAll(async () => {
  await run({ store, record: confirmingOracle });
  first = await run({ store });
}, 180_000);

describe('golden suite in replay mode', () => {
  it('gives the same bytes on a second run', async () => {
    const second = await run({ store });
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
  }, 180_000);

  it('passes every release gate', () => {
    expect(first.gates.filter((gate) => !gate.passed)).toEqual([]);
    expect(first.passed).toBe(true);
    expect(first.caseCount).toBeGreaterThanOrEqual(48);
  });

  it('records nothing that looks like a secret', () => {
    expect(() => serializeRecordings(store)).not.toThrow();
  });

  it('fails on empty recordings', async () => {
    await expect(run({ store: new RecordingStore() })).rejects.toThrow('stale');
  }, 180_000);

  it('fails the gate and names the lost cases when a rule is switched off', async () => {
    const weaker = await run({
      store: new RecordingStore(),
      record: confirmingOracle,
      disabledRules: ['GR_SQL_INJECTION'],
    });
    expect(compareToBaseline(weaker.metrics, first.metrics).join('\n')).toContain('overallRecall dropped');

    const before = Object.fromEntries(first.cases.map((each) => [each.id, each.truePositives]));
    expect(lostCases(before, weaker.cases)).toEqual(
      expect.arrayContaining(['sql-express-concat-ts', 'sql-fstring-py']),
    );
  }, 180_000);
});
