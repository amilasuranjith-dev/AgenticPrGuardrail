import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { JsonReporter } from '../adapters/reporters/json.js';
import { SarifReporter } from '../adapters/reporters/sarif.js';
import { TerminalReporter } from '../adapters/reporters/terminal.js';
import { TOOL_VERSION } from '../domain/version.js';
import type { Reporter } from '../ports/reporter.js';

export type ReportFormat = 'terminal' | 'json' | 'sarif';

export interface ReporterOptions {
  readonly cwd: string;
  readonly format: ReportFormat;
  readonly write: (text: string) => void;
  /** A file for the report, instead of `write`. */
  readonly output?: string;
}

/** The first write replaces the file, and later ones add to it. */
function fileWriter(path: string): (text: string) => void {
  let started = false;
  return (text) => {
    if (started) return appendFileSync(path, text);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    started = true;
  };
}

export function createReporter(options: ReporterOptions): Reporter {
  const write = options.output === undefined ? options.write : fileWriter(resolve(options.cwd, options.output));
  if (options.format === 'sarif') return new SarifReporter(write, TOOL_VERSION);
  return options.format === 'json' ? new JsonReporter(write) : new TerminalReporter(write);
}
