// The CI gate: replays the golden suite, checks the release gates and compares with the baseline.
// Exit code 0 passes, 1 is a failed gate or a regression, 2 means the benchmark could not run.
//   --require-holdout   fail when GUARDRAIL_HOLDOUT_DIR gives no case
import { readFile } from 'node:fs/promises';
import { BASELINE_FILE, loadHarness, printResult, root } from './bench_bundle.mjs';

try {
  const harness = await loadHarness();
  const baseline = JSON.parse(await readFile(BASELINE_FILE, 'utf8'));
  if (baseline.version !== 1) throw new Error('the baseline file has an unknown format');

  const result = await harness.runSuite({
    root,
    requireHoldout: process.argv.includes('--require-holdout'),
    warn: (message) => console.warn(message),
  });
  printResult(result);

  const regressions = harness.compareToBaseline(result.metrics, baseline.metrics);
  const lost = harness.lostCases(baseline.cases, result.cases);
  for (const message of regressions) console.error(`regression: ${message}`);
  if (lost.length > 0) console.error(`cases that now find less: ${lost.join(', ')}`);

  if (!result.passed || regressions.length > 0) {
    console.error('benchmark gate failed');
    process.exitCode = 1;
  } else {
    console.log('benchmark gate passed');
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
}
