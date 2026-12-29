// Bundles the benchmark harness from its TypeScript source, so the scripts run without a build step.
// The output sits in dist/, where the grammar loader finds grammars/checksums.json.
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { build } from 'esbuild';

export const root = fileURLToPath(new URL('..', import.meta.url));

const ENTRY = [
  "export * from './src/composition/bench/runner.ts';",
  "export * from './src/composition/bench/gates.ts';",
  "export * from './src/composition/bench/loader.ts';",
  "export * from './src/composition/bench/holdout_source.ts';",
  "export * from './src/composition/bench/recordings.ts';",
  "export * from './src/composition/bench/oracle.ts';",
].join('\n');

export async function loadHarness() {
  const outfile = join(root, 'dist', 'bench_harness.js');
  await build({
    absWorkingDir: root,
    stdin: { contents: ENTRY, resolveDir: root, loader: 'ts', sourcefile: 'bench_entry.ts' },
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    packages: 'external',
    logLevel: 'warning',
  });
  return import(pathToFileURL(outfile).href);
}

export const BASELINE_FILE = join(root, 'benchmarks', 'baseline', 'scores.json');

export function printResult(result) {
  console.log(`cases: ${result.caseCount}`);
  for (const gate of result.gates) {
    console.log(`${gate.passed ? 'pass' : 'FAIL'}  ${gate.name} = ${Number(gate.actual.toFixed(6))} (${gate.required})`);
  }
  for (const each of result.cases) {
    for (const found of each.falsePositives) {
      console.log(`false positive  ${each.id}: ${found.category} ${found.path}:${found.line}`);
    }
    for (const missed of each.falseNegatives) {
      console.log(`missed          ${each.id}: ${missed.category} ${missed.path}:${missed.line}`);
    }
  }
  // Holdout results are totals only.
  if (result.holdout !== null) {
    console.log(`holdout cases: ${result.holdout.cases}`);
    for (const gate of result.holdout.gates) {
      console.log(`${gate.passed ? 'pass' : 'FAIL'}  holdout ${gate.name} = ${Number(gate.actual.toFixed(6))}`);
    }
  }
}
