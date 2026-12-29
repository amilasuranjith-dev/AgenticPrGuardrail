// Records benchmarks/recordings/golden.json with the scripted oracle and writes
// benchmarks/baseline/scores.json. Run it on purpose, then review the diff of both files.
// The baseline is only written when every release gate passes.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { BASELINE_FILE, loadHarness, printResult, root } from './bench_bundle.mjs';

const harness = await loadHarness();
const store = new harness.RecordingStore();
const result = await harness.runSuite({ root, store, record: harness.confirmingOracle, env: {} });
printResult(result);

await harness.saveRecordings(join(root, harness.RECORDINGS_FILE), store);
console.log(`recorded ${store.list().length} requests`);

if (!result.passed) {
  console.error('A release gate failed, so the baseline was not written.');
  process.exit(1);
}

const baseline = {
  version: 1,
  metrics: result.metrics,
  cases: Object.fromEntries(result.cases.map((each) => [each.id, each.truePositives])),
};
await mkdir(dirname(BASELINE_FILE), { recursive: true });
await writeFile(BASELINE_FILE, `${JSON.stringify(baseline, null, 2)}\n`, 'utf8');
console.log('wrote benchmarks/baseline/scores.json');
