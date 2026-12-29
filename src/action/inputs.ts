/** The inputs of `action.yml`, which GitHub passes as `INPUT_*` variables. */
import { PROVIDER_NAMES, type ProviderName } from '../composition/create_review.js';
import type { ReportFormat } from '../composition/create_reporter.js';
import { usdToMicro } from '../domain/money.js';
import { err, ok, type Result } from '../domain/result.js';
import type { MicroUsd } from '../domain/types.js';

export interface ActionInputs {
  readonly provider?: ProviderName;
  readonly model?: string;
  readonly strict: boolean;
  /** Left out means the budget of the policy, which is 0.15 by default. */
  readonly maxCostMicroUsd?: MicroUsd;
  readonly format: ReportFormat;
  readonly sarifOutput?: string;
  readonly token: string;
}

const FORMATS: readonly ReportFormat[] = ['terminal', 'json', 'sarif'];
const MAX_COST_USD = 5;

export function readInputs(
  env: Readonly<Record<string, string | undefined>>,
): Result<ActionInputs, { readonly message: string }> {
  const read = (name: string): string | undefined => {
    const value = env[`INPUT_${name}`]?.trim();
    return value === undefined || value === '' ? undefined : value;
  };
  const fail = (message: string) => err({ message });

  const provider = read('PROVIDER');
  if (provider !== undefined && !(PROVIDER_NAMES as readonly string[]).includes(provider)) {
    return fail(`the input "provider" must be one of: ${PROVIDER_NAMES.join(', ')}`);
  }
  const strict = read('STRICT') ?? 'false';
  if (strict !== 'true' && strict !== 'false') return fail('the input "strict" must be true or false');

  const cost = read('MAX_COST_USD');
  let maxCostMicroUsd: MicroUsd | undefined;
  if (cost !== undefined) {
    const amount = /^\d+(\.\d+)?$/.test(cost) ? Number(cost) : NaN;
    const micro = amount <= MAX_COST_USD ? usdToMicro(amount) : null;
    if (micro?.ok !== true) return fail(`the input "max_cost_usd" must be an amount from 0 to ${MAX_COST_USD}.00`);
    maxCostMicroUsd = micro.value;
  }

  const format = read('FORMAT') ?? 'terminal';
  if (!(FORMATS as readonly string[]).includes(format)) {
    return fail(`the input "format" must be one of: ${FORMATS.join(', ')}`);
  }
  const token = read('GITHUB_TOKEN');
  if (token === undefined) return fail('the input "github_token" is empty');

  const model = read('MODEL');
  const sarifOutput = read('SARIF_OUTPUT');
  return ok({
    ...(provider === undefined ? {} : { provider: provider as ProviderName }),
    ...(model === undefined ? {} : { model }),
    strict: strict === 'true',
    ...(maxCostMicroUsd === undefined ? {} : { maxCostMicroUsd }),
    format: format as ReportFormat,
    ...(sarifOutput === undefined ? {} : { sarifOutput }),
    token,
  });
}
