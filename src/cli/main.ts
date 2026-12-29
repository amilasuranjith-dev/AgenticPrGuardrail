#!/usr/bin/env node
import { createScan } from '../composition/create_scan.js';
import { parseArguments } from './arguments.js';
import { runBenchCommand } from './commands/bench.js';
import { runCacheClear } from './commands/cache_clear.js';
import type { CommandContext } from './commands/context.js';
import { runConfigCheck } from './commands/config_check.js';
import { runDoctor } from './commands/doctor.js';
import { runExplain } from './commands/explain.js';
import { runInit } from './commands/init.js';
import { reportRun } from './commands/report.js';
import { runReviewCommand } from './commands/review.js';
import { EXIT_ERROR } from './exit_codes.js';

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
  if (command.command === 'cache_clear') return runCacheClear(context);
  if (command.command === 'config_check') return runConfigCheck(context);
  if (command.command === 'explain') return runExplain(context, command.ruleId);
  if (command.command === 'doctor') return runDoctor(context);
  if (command.command === 'review') return runReviewCommand(context, command);
  if (command.command === 'bench') return runBenchCommand(context, command);

  const scan = createScan({
    cwd: context.cwd,
    format: command.format,
    write: (text) => process.stdout.write(text),
    ...(command.output === undefined ? {} : { output: command.output }),
  });
  const result = await scan.run(command.request);
  if (!result.ok) return fail(result.error.message);
  return reportRun(context, scan.reporter, result.value);
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  const name = error instanceof Error ? error.name : 'unknown';
  process.stderr.write(`guardrail: internal error (${name})\n`);
  process.exitCode = EXIT_ERROR;
}
