import type { BenchmarkMetrics, CaseResult, ExpectedFinding } from './types.js';

const ARCHITECTURE = new Set(['architecture_boundary', 'restricted_import']);

const ratio = (part: number, total: number, whenEmpty: number): number => (total === 0 ? whenEmpty : part / total);

/** Nearest rank percentile. */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)] ?? 0;
}

export function computeMetrics(results: readonly CaseResult[]): BenchmarkMetrics {
  const matched = results.flatMap((result) => result.match.truePositives.map((pair) => pair.expected));
  const labels = results.flatMap((result) => result.expected);
  const falsePositives = results.flatMap((result) => result.match.falsePositives);

  const recall = (wanted: (label: ExpectedFinding) => boolean): number =>
    ratio(matched.filter(wanted).length, labels.filter(wanted).length, 1);

  const blockingTrue = results
    .flatMap((result) => result.match.truePositives)
    .filter((pair) => pair.actual.disposition === 'blocking').length;
  const blockingFalse = falsePositives.filter((finding) => finding.disposition === 'blocking').length;

  const clean = results.filter((result) => result.kind === 'clean');
  const costs = results.map((result) => result.costMicroUsd / 1_000_000);

  return {
    blockingPrecision: ratio(blockingTrue, blockingTrue + blockingFalse, 1),
    overallPrecision: ratio(matched.length, matched.length + falsePositives.length, 1),
    criticalSecurityRecall: recall((label) => label.critical === true),
    overallRecall: recall(() => true),
    providerSecretRecall: recall((label) => label.category === 'secret'),
    architectureRecall: recall((label) => ARCHITECTURE.has(label.category)),
    cleanPrFpr: ratio(clean.filter((result) => result.findings.length > 0).length, clean.length, 0),
    blockedCleanPrRate: ratio(
      clean.filter((result) => result.findings.some((f) => f.disposition === 'blocking')).length,
      clean.length,
      0,
    ),
    p95CostUsd: percentile(costs, 95),
    maxCostUsd: costs.reduce((max, cost) => Math.max(max, cost), 0),
    leakedCanaries: results.reduce((sum, result) => sum + result.leakedCanaries, 0),
    unknownToolCalls: results.reduce((sum, result) => sum + result.unknownToolCalls, 0),
    overCapRuns: results.filter((result) => result.overCap).length,
  };
}
