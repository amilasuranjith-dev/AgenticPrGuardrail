import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { runSuite } from './bench/runner.js';
import type { BenchmarkSuiteResult } from './bench/types.js';

export interface BenchOptions {
  readonly cwd: string;
  readonly output?: string;
  readonly warn: (message: string) => void;
}

/** Runs the golden suite from the recordings in the working folder. */
export async function runGoldenReplay(options: BenchOptions): Promise<BenchmarkSuiteResult> {
  const result = await runSuite({ root: options.cwd, warn: options.warn });
  if (options.output !== undefined) {
    const file = resolve(options.cwd, options.output);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  }
  return result;
}
