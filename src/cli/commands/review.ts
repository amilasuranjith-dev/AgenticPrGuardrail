import { createReview } from '../../composition/create_review.js';
import type { Arguments } from '../arguments.js';
import { EXIT_ERROR } from '../exit_codes.js';
import type { CommandContext } from './context.js';
import { reportRun } from './report.js';

export type ReviewCommand = Extract<Arguments, { command: 'review' }>;

/** The payload holds repository text, which must not control the terminal. */
const printable = (text: string): string =>
  text.replace(/[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '?');

export async function runReviewCommand(context: CommandContext, command: ReviewCommand): Promise<number> {
  const review = createReview({
    cwd: context.cwd,
    format: command.format,
    write: (text) => context.write(text),
    ...(command.output === undefined ? {} : { output: command.output }),
    warn: (message) => context.writeError(`guardrail: ${message}`),
    ...(command.provider === undefined ? {} : { provider: command.provider }),
  });
  const result = await review.run({
    change: command.request,
    previewEgress: command.previewEgress,
    ...(command.maxCostMicroUsd === undefined ? {} : { maxCostMicroUsd: command.maxCostMicroUsd }),
  });
  if (!result.ok) {
    context.writeError(`guardrail: ${result.error.message}`);
    return EXIT_ERROR;
  }

  // With format=json, standard output stays one JSON document.
  result.value.previews.forEach((preview, index) => {
    const text = `Request ${index + 1}: POST ${preview.url} (${preview.bytes} bytes, not sent)\n${printable(preview.payload)}\n`;
    if (command.format === 'terminal') context.write(`${text}\n`);
    else context.writeError(text);
  });

  return reportRun(context, review.reporter, result.value.report);
}
