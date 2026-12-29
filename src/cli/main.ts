#!/usr/bin/env node
import { createScan } from '../composition/create_scan.js';
import { parseArguments } from './arguments.js';
import { EXIT_BLOCKING, EXIT_CLEAN, EXIT_ERROR } from './exit_codes.js';

async function main(argv: readonly string[]): Promise<number> {
  const fail = (message: string): number => {
    process.stderr.write(`guardrail: ${message}\n`);
    return EXIT_ERROR;
  };

  const parsed = parseArguments(argv);
  if (!parsed.ok) return fail(parsed.error);

  const scan = createScan({
    cwd: process.cwd(),
    format: parsed.value.format,
    write: (text) => process.stdout.write(text),
  });
  const result = await scan.run(parsed.value.request);
  if (!result.ok) return fail(result.error.message);

  const blocking = result.value.findings.some((finding) => finding.disposition === 'blocking');
  const reported = await scan.reporter.report(result.value);
  if (!reported.ok) {
    fail(reported.error.message);
    return blocking ? EXIT_BLOCKING : EXIT_ERROR;
  }
  return blocking ? EXIT_BLOCKING : EXIT_CLEAN;
}

try {
  // Setting exitCode lets a long report finish writing to a pipe.
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  // An error message could carry file content, so only the error type is shown.
  const name = error instanceof Error ? error.name : 'unknown';
  process.stderr.write(`guardrail: internal error (${name})\n`);
  process.exitCode = EXIT_ERROR;
}
