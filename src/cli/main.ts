#!/usr/bin/env node
import { createScan } from '../composition/create_scan.js';
import { parseArguments } from './arguments.js';
import type { CommandContext } from './commands/context.js';
import { runConfigCheck } from './commands/config_check.js';
import { runExplain } from './commands/explain.js';
import { runInit } from './commands/init.js';
import { EXIT_BLOCKING, EXIT_CLEAN, EXIT_ERROR } from './exit_codes.js';

async function main(argv: readonly string[]): Promise<number> {
  const fail = (message: string): number => {
    process.stderr.write(`guardrail: ${message}\n`);
    return EXIT_ERROR;
  };

  const parsed = parseArguments(argv);
  if (!parsed.ok) return fail(parsed.error);
  const command = parsed.value;

  const context: CommandContext = {
    cwd: process.cwd(),
    write: (text) => void process.stdout.write(text),
    writeError: (text) => void process.stderr.write(`${text}\n`),
  };
  if (command.command === 'init') return runInit(context);
  if (command.command === 'config_check') return runConfigCheck(context);
  if (command.command === 'explain') return runExplain(context, command.ruleId);

  const scan = createScan({
    cwd: context.cwd,
    format: command.format,
    write: (text) => process.stdout.write(text),
  });
  const result = await scan.run(command.request);
  if (!result.ok) return fail(result.error.message);

  const blocking = result.value.findings.some((finding) => finding.disposition === 'blocking');
  const reported = await scan.reporter.report(result.value);
  if (!reported.ok) {
    fail(reported.error.message);
    return blocking ? EXIT_BLOCKING : EXIT_ERROR;
  }
  if (blocking) return EXIT_BLOCKING;
  return result.value.failed === true ? EXIT_ERROR : EXIT_CLEAN;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  const name = error instanceof Error ? error.name : 'unknown';
  process.stderr.write(`guardrail: internal error (${name})\n`);
  process.exitCode = EXIT_ERROR;
}
