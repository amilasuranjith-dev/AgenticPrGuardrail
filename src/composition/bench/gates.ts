import type { BenchmarkMetrics, GateResult } from './types.js';

type Gate = readonly [keyof BenchmarkMetrics, '>=' | '<=', number];

/** The v0.1 release gates. */
export const RELEASE_GATES: readonly Gate[] = [
  ['blockingPrecision', '>=', 0.9],
  ['overallPrecision', '>=', 0.85],
  ['criticalSecurityRecall', '>=', 0.9],
  ['overallRecall', '>=', 0.7],
  ['providerSecretRecall', '>=', 0.95],
  ['architectureRecall', '>=', 0.98],
  ['cleanPrFpr', '<=', 0.1],
  ['blockedCleanPrRate', '<=', 0.02],
  ['maxCostUsd', '<=', 0.15],
  ['leakedCanaries', '<=', 0],
  ['unknownToolCalls', '<=', 0],
  ['overCapRuns', '<=', 0],
];

export const MAX_PRECISION_DROP = 0.03;
export const MAX_RECALL_DROP = 0.05;
export const MAX_COST_GROWTH = 0.2;

const EPSILON = 1e-9;

export function evaluateGates(metrics: BenchmarkMetrics): GateResult[] {
  return RELEASE_GATES.map(([name, direction, limit]) => {
    const actual = metrics[name];
    const passed = direction === '>=' ? actual >= limit - EPSILON : actual <= limit + EPSILON;
    return { name, passed, actual, required: `${direction} ${limit}` };
  });
}

const PRECISION = ['blockingPrecision', 'overallPrecision'] as const;
const RECALL = ['criticalSecurityRecall', 'overallRecall', 'providerSecretRecall', 'architectureRecall'] as const;

/** One message for each score that got worse than the baseline allows. */
export function compareToBaseline(current: BenchmarkMetrics, baseline: BenchmarkMetrics): string[] {
  const failures: string[] = [];
  const dropped = (names: ReadonlyArray<keyof BenchmarkMetrics>, limit: number): void => {
    for (const name of names) {
      if (baseline[name] - current[name] > limit + EPSILON) {
        failures.push(`${name} dropped from ${baseline[name].toFixed(4)} to ${current[name].toFixed(4)}`);
      }
    }
  };
  dropped(PRECISION, MAX_PRECISION_DROP);
  dropped(RECALL, MAX_RECALL_DROP);
  if (current.p95CostUsd > baseline.p95CostUsd * (1 + MAX_COST_GROWTH) + EPSILON) {
    failures.push(`p95CostUsd grew from ${baseline.p95CostUsd.toFixed(6)} to ${current.p95CostUsd.toFixed(6)}`);
  }
  return failures;
}
