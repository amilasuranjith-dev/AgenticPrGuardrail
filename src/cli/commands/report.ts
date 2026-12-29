import type { Reporter, RunReport } from '../../ports/reporter.js';
import { EXIT_BLOCKING, EXIT_CLEAN, EXIT_ERROR } from '../exit_codes.js';
import type { CommandContext } from './context.js';

/** Writes the report and picks the exit code. A blocking finding wins over every other problem. */
export async function reportRun(context: CommandContext, reporter: Reporter, run: RunReport): Promise<number> {
  const blocking = run.findings.some((finding) => finding.disposition === 'blocking');
  const reported = await reporter.report(run);
  if (!reported.ok) {
    context.writeError(`guardrail: ${reported.error.message}`);
    return blocking ? EXIT_BLOCKING : EXIT_ERROR;
  }
  if (blocking) return EXIT_BLOCKING;
  return run.failed === true ? EXIT_ERROR : EXIT_CLEAN;
}
