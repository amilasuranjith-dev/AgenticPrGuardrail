import { runGoldenReplay } from '../../composition/create_bench.js';
import { EXIT_BLOCKING, EXIT_CLEAN, EXIT_ERROR } from '../exit_codes.js';
import type { CommandContext } from './context.js';

export async function runBenchCommand(
  context: CommandContext,
  options: { readonly output?: string },
): Promise<number> {
  try {
    const result = await runGoldenReplay({
      cwd: context.cwd,
      warn: (message) => context.writeError(`guardrail: ${message}`),
      ...(options.output === undefined ? {} : { output: options.output }),
    });
    const lines = [`golden suite, replay mode, ${result.caseCount} cases`];
    for (const gate of result.gates) {
      lines.push(`  ${gate.passed ? 'pass' : 'FAIL'}  ${gate.name}: ${gate.actual} (required ${gate.required})`);
    }
    if (result.holdout !== null) {
      lines.push(`holdout, ${result.holdout.cases} cases`);
      for (const gate of result.holdout.gates) {
        lines.push(`  ${gate.passed ? 'pass' : 'FAIL'}  ${gate.name}: ${gate.actual} (required ${gate.required})`);
      }
    }
    lines.push(result.passed ? 'all release gates pass' : 'a release gate failed');
    context.write(`${lines.join('\n')}\n`);
    return result.passed ? EXIT_CLEAN : EXIT_BLOCKING;
  } catch (error) {
    context.writeError(`guardrail: ${error instanceof Error ? error.message : 'the benchmark failed'}`);
    return EXIT_ERROR;
  }
}
