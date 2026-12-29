import { createHash } from 'node:crypto';
import { evaluateGates } from './gates.js';
import { loadCases, validateCases } from './loader.js';
import { computeMetrics } from './metrics.js';
import type { BenchmarkCase, CaseResult, HoldoutSummary } from './types.js';

export const HOLDOUT_VARIABLE = 'GUARDRAIL_HOLDOUT_DIR';

export interface HoldoutOptions {
  readonly directory: string | undefined;
  /** A missing holdout is then an error, not a warning. */
  readonly required: boolean;
  readonly warn: (message: string) => void;
}

/**
 * Messages from here are totals only. They never carry a case id, a path or a finding,
 * and they never pass on the text of an inner error.
 */
export async function loadHoldout(options: HoldoutOptions): Promise<readonly BenchmarkCase[]> {
  const missing = (reason: string): readonly BenchmarkCase[] => {
    if (options.required) throw new Error(`the holdout is required, but ${reason}`);
    options.warn(`holdout skipped: ${reason}`);
    return [];
  };
  if (options.directory === undefined || options.directory === '') return missing(`${HOLDOUT_VARIABLE} is not set`);

  let cases: BenchmarkCase[];
  try {
    cases = await loadCases(options.directory);
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return missing('its folder does not exist');
    throw new Error('the holdout cases cannot be read');
  }
  if (cases.length === 0) return missing('its folder holds no case');
  const problems = validateCases(cases);
  if (problems.length > 0) throw new Error(`the holdout has ${problems.length} invalid entries`);
  return cases;
}

const contentKey = (input: BenchmarkCase): string =>
  createHash('sha256')
    .update(JSON.stringify(Object.entries(input.headFiles).sort(([a], [b]) => (a < b ? -1 : 1))))
    .digest('hex');

/** The number of holdout cases that repeat a tuning case, by id or by content. */
export function countOverlap(tuning: readonly BenchmarkCase[], holdout: readonly BenchmarkCase[]): number {
  const ids = new Set(tuning.map((each) => each.id));
  const contents = new Set(tuning.map(contentKey));
  return holdout.filter((each) => ids.has(each.id) || contents.has(contentKey(each))).length;
}

export function summarizeHoldout(results: readonly CaseResult[]): HoldoutSummary {
  const metrics = computeMetrics(results);
  return { cases: results.length, metrics, gates: evaluateGates(metrics) };
}
