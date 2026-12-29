import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { MAX_POLICY_BYTES, readPolicyDocument } from '../../adapters/policy_file/yaml_reader.js';
import { POLICY_FILE } from '../../core/policy/defaults.js';
import { formatPolicyError, resolvePolicy } from '../../core/policy/resolve_policy.js';
import { RULES } from '../../core/rules/registry.js';
import type { PolicyDocument } from '../../ports/policy_source.js';
import { EXIT_CLEAN, EXIT_ERROR } from '../exit_codes.js';
import type { CommandContext } from './context.js';

/** Exit 0 for a valid or missing policy, 2 for one that cannot be used. */
export function runConfigCheck(context: CommandContext): number {
  const fail = (message: string): number => {
    context.writeError(message);
    return EXIT_ERROR;
  };

  let text: string | null;
  try {
    const path = join(context.cwd, POLICY_FILE);
    if (statSync(path).size > MAX_POLICY_BYTES) return fail(`${POLICY_FILE}: the policy file is larger than 256 KB`);
    text = readFileSync(path, 'utf8');
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') return fail(`guardrail: cannot read ${POLICY_FILE}`);
    text = null;
  }

  let document: PolicyDocument | null = null;
  if (text !== null) {
    const read = readPolicyDocument(text);
    if (!read.ok) {
      const where = read.error.line === null ? POLICY_FILE : `${POLICY_FILE}:${read.error.line}`;
      return fail(`${where}: ${read.error.message}`);
    }
    document = read.value;
  }

  const result = resolvePolicy(document, { knownRuleIds: [...RULES.keys()] });
  if (!result.ok) return fail(result.error.map(formatPolicyError).join('\n'));

  context.write(
    text === null
      ? `No ${POLICY_FILE} found. The built-in defaults apply.\n`
      : `${POLICY_FILE} is valid. Policy hash: ${result.value.hash.slice(0, 12)}\n`,
  );
  return EXIT_CLEAN;
}
