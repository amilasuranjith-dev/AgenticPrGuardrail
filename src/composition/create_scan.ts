import { randomUUID } from 'node:crypto';
import { GitCliSource } from '../adapters/git/git_source.js';
import { createParser } from '../adapters/parser/worker_pool.js';
import { readPolicyDocument } from '../adapters/policy_file/yaml_reader.js';
import { JsonReporter } from '../adapters/reporters/json.js';
import { TerminalReporter } from '../adapters/reporters/terminal.js';
import { runScan, type ScanError } from '../core/pipeline/scan.js';
import type { Result } from '../domain/result.js';
import type { ChangeRequest } from '../ports/git_source.js';
import type { Reporter, RunReport } from '../ports/reporter.js';

export interface ScanOptions {
  readonly cwd: string;
  readonly format: 'terminal' | 'json';
  readonly write: (text: string) => void;
}

export interface Scan {
  run(request: ChangeRequest): Promise<Result<RunReport, ScanError>>;
  readonly reporter: Reporter;
}

export function createScan(options: ScanOptions): Scan {
  const dependencies = {
    git: new GitCliSource(options.cwd),
    clock: { nowMs: () => Date.now() },
    newRunId: () => `run_${randomUUID()}`,
    readPolicy: readPolicyDocument,
  };
  return {
    async run(request) {
      const parser = createParser();
      try {
        return await runScan({ ...dependencies, parser }, request);
      } finally {
        await parser.close();
      }
    },
    reporter:
      options.format === 'json' ? new JsonReporter(options.write) : new TerminalReporter(options.write),
  };
}
