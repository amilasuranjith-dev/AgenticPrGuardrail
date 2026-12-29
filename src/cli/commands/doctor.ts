import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { MAX_POLICY_BYTES, readPolicyDocument } from '../../adapters/policy_file/yaml_reader.js';
import { probeLoopback } from '../../adapters/transport/loopback.js';
import { POLICY_FILE } from '../../core/policy/defaults.js';
import { formatPolicyError, resolvePolicy } from '../../core/policy/resolve_policy.js';
import { RULES } from '../../core/rules/registry.js';
import { API_KEY_VARIABLES, ollamaUrl } from '../../composition/create_review.js';
import { priceFor } from '../../domain/money.js';
import { err, ok, type Result } from '../../domain/result.js';
import type { Policy } from '../../domain/types.js';
import type { PolicyDocument } from '../../ports/policy_source.js';
import { EXIT_CLEAN, EXIT_ERROR } from '../exit_codes.js';
import type { CommandContext } from './context.js';

/** The policy in the working tree, or the defaults when there is none. */
function readLocalPolicy(cwd: string): Result<Policy, string> {
  let document: PolicyDocument | null = null;
  try {
    const path = join(cwd, POLICY_FILE);
    if (statSync(path).size > MAX_POLICY_BYTES) return err(`${POLICY_FILE} is larger than 256 KB`);
    const read = readPolicyDocument(readFileSync(path, 'utf8'));
    if (!read.ok) return err(`${POLICY_FILE}: ${read.error.message}`);
    document = read.value;
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') return err(`cannot read ${POLICY_FILE}`);
  }
  const resolved = resolvePolicy(document, { knownRuleIds: [...RULES.keys()] });
  return resolved.ok ? ok(resolved.value.policy) : err(resolved.error.map(formatPolicyError).join('; '));
}

/** Checks the setup of `guardrail review`. Sends no code and never prints a key. */
export async function runDoctor(
  context: CommandContext,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<number> {
  let problems = 0;
  const good = (text: string): void => context.write(`ok       ${text}\n`);
  const bad = (text: string): void => {
    problems += 1;
    context.write(`problem  ${text}\n`);
  };
  const note = (text: string): void => context.write(`note     ${text}\n`);

  const loaded = readLocalPolicy(context.cwd);
  if (!loaded.ok) {
    bad(loaded.error);
    return EXIT_ERROR;
  }
  const policy = loaded.value;
  good('the policy can be used');

  for (const variable of Object.values(API_KEY_VARIABLES)) {
    note(`${variable} is ${(env[variable] ?? '') === '' ? 'not set' : 'set'}`);
  }

  const provider = policy.llm?.provider ?? 'none';
  if (provider === 'none') {
    note('no provider is set, so review runs in deterministic mode and sends nothing');
    return EXIT_CLEAN;
  }
  const local = provider === 'ollama';
  good(`provider: ${provider}`);

  const model = policy.llm?.model;
  if (model === undefined) bad('llm.model is not set');
  else {
    const price = priceFor(policy.llm?.models, model, local);
    if (price.ok) good(`model ${model} has a price`);
    else bad(price.error.message);
  }

  if (local) {
    const probed = await probeLoopback(ollamaUrl(env), new AbortController().signal);
    if (probed.ok) good('Ollama answers on this machine');
    else bad(`Ollama: ${probed.error.message}`);
  } else {
    const variable = API_KEY_VARIABLES[provider];
    if ((env[variable] ?? '') === '') bad(`${variable} is not set`);
    note(`${provider} is not local: redacted code leaves this machine`);
    if (policy.privacy?.allow_external_egress !== true) {
      bad('privacy.allow_external_egress is off, so nothing can be sent');
    }
  }
  note('review reads llm, privacy, and budget from the policy of the base commit');

  return problems === 0 ? EXIT_CLEAN : EXIT_ERROR;
}
