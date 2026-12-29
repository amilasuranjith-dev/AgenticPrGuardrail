// Checks the tuning corpus without running the analyzers.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadHarness, root } from './bench_bundle.mjs';

const MINIMUM = { total: 48, clean: 18, injection: 5, fake_secret: 5 };

const harness = await loadHarness();
const cases = await harness.loadCases(join(root, harness.TUNING_DIRECTORY));
const problems = harness.validateCases(cases);

if (cases.length < MINIMUM.total) problems.push(`the corpus has ${cases.length} cases, ${MINIMUM.total} are needed`);
for (const kind of ['clean', 'injection', 'fake_secret']) {
  const count = cases.filter((each) => each.kind === kind).length;
  if (count < MINIMUM[kind]) problems.push(`${count} ${kind} cases, ${MINIMUM[kind]} are needed`);
}

// The holdout is reported as totals only.
const holdout = await harness.loadHoldout({
  directory: process.env[harness.HOLDOUT_VARIABLE],
  required: process.argv.includes('--require-holdout'),
  warn: (message) => console.warn(message),
});
const overlap = harness.countOverlap(cases, holdout);
if (overlap > 0) problems.push(`${overlap} holdout cases repeat a tuning case`);

// Serializing again runs the secret check on the recordings.
try {
  const store = await harness.loadRecordings(join(root, harness.RECORDINGS_FILE));
  harness.serializeRecordings(store);
  const text = await readFile(join(root, harness.RECORDINGS_FILE), 'utf8').catch(() => '');
  if (text.includes('{{FAKE_')) problems.push('the recordings hold an unexpanded placeholder');
} catch (error) {
  problems.push(error instanceof Error ? error.message : 'the recordings cannot be read');
}

if (problems.length > 0) {
  for (const problem of problems) console.error(problem);
  process.exit(1);
}
console.log(`${cases.length} benchmark cases are valid`);
