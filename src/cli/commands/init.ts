import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { POLICY_FILE, STARTER_POLICY } from '../../core/policy/defaults.js';
import { EXIT_CLEAN, EXIT_ERROR } from '../exit_codes.js';
import type { CommandContext } from './context.js';

export function runInit(context: CommandContext): number {
  try {
    // The wx flag fails when the file exists, so nothing is ever overwritten.
    writeFileSync(join(context.cwd, POLICY_FILE), STARTER_POLICY, { flag: 'wx' });
  } catch (cause) {
    const exists = (cause as NodeJS.ErrnoException).code === 'EEXIST';
    context.writeError(
      exists
        ? `guardrail: ${POLICY_FILE} already exists and was not changed`
        : `guardrail: cannot write ${POLICY_FILE}`,
    );
    return EXIT_ERROR;
  }
  context.write(`Created ${POLICY_FILE}. Check it with: guardrail config check\n`);
  return EXIT_CLEAN;
}
