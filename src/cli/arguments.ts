import { closest } from '../domain/closest.js';
import { usdToMicro } from '../domain/money.js';
import { err, ok, type Result } from '../domain/result.js';
import type { MicroUsd, Policy } from '../domain/types.js';
import type { ChangeRequest } from '../ports/git_source.js';

export type ProviderChoice = NonNullable<NonNullable<Policy['llm']>['provider']>;

export type Format = 'terminal' | 'json' | 'sarif';

export type Arguments =
  | {
      readonly command: 'scan';
      readonly request: ChangeRequest;
      readonly format: Format;
      readonly output?: string;
    }
  | {
      readonly command: 'review';
      readonly request: ChangeRequest;
      readonly format: Format;
      readonly output?: string;
      readonly provider?: ProviderChoice;
      readonly maxCostMicroUsd?: MicroUsd;
      readonly previewEgress: boolean;
    }
  | { readonly command: 'doctor' }
  | { readonly command: 'init' }
  | { readonly command: 'config_check' }
  | { readonly command: 'cache_clear' }
  | { readonly command: 'bench'; readonly suite: 'golden'; readonly mode: 'replay'; readonly output?: string }
  | { readonly command: 'explain'; readonly ruleId: string };

export const USAGE = [
  'usage: guardrail scan [source=staged|range] [base_ref=<ref>] [head_ref=<ref>] [format=terminal|json|sarif] [output=<path>]',
  '       guardrail review [source=staged|range] [base_ref=<ref>] [head_ref=<ref>] [format=terminal|json|sarif] [output=<path>]',
  '                        [provider=none|anthropic|openai|gemini|ollama] [max_cost_usd=<amount>] [preview_egress=true|false]',
  '       guardrail doctor',
  '       guardrail init',
  '       guardrail config check',
  '       guardrail explain rule_id=<rule>',
  '       guardrail cache clear',
  '       guardrail bench suite=golden mode=replay [output=<path>]',
].join('\n');

const COMMANDS = ['scan', 'review', 'doctor', 'init', 'config', 'explain', 'cache', 'bench'];
const SCAN_OPTIONS = ['source', 'base_ref', 'head_ref', 'format', 'output'];
const REVIEW_OPTIONS = [...SCAN_OPTIONS, 'provider', 'max_cost_usd', 'preview_egress'];
const PROVIDERS: readonly ProviderChoice[] = ['none', 'anthropic', 'openai', 'gemini', 'ollama'];
const BOOLEANS = ['true', 'false'];
const SOURCES = ['staged', 'range'];
const FORMATS = ['terminal', 'json', 'sarif'];

function unknown(what: string, value: string, valid: readonly string[]): Result<never, string> {
  const short = value.slice(0, 40);
  const near = closest(short, valid);
  const hint = near === null ? `Use one of: ${valid.join(', ')}.` : `Did you mean "${near}"?`;
  return err(`unknown ${what} "${short}". ${hint}`);
}

function parseOptions(
  items: readonly string[],
  valid: readonly string[],
): Result<ReadonlyMap<string, string>, string> {
  const values = new Map<string, string>();
  for (const item of items) {
    const equals = item.indexOf('=');
    const key = equals === -1 ? item : item.slice(0, equals);
    if (!valid.includes(key)) return unknown('option', key, valid);
    const value = equals === -1 ? '' : item.slice(equals + 1);
    if (value === '') return err(`option "${key}" needs a value, as in ${key}=<value>`);
    if (values.has(key)) return err(`option "${key}" is given twice`);
    values.set(key, value);
  }
  return ok(values);
}

export function parseArguments(argv: readonly string[]): Result<Arguments, string> {
  const [command, ...rest] = argv;
  if (command === undefined) return err(USAGE);

  switch (command) {
    case 'init':
      return rest.length === 0 ? ok({ command: 'init' }) : err('init takes no options');
    case 'config': {
      const [action, ...extra] = rest;
      if (action === undefined) return err('use: guardrail config check');
      if (action !== 'check') return unknown('config action', action, ['check']);
      return extra.length === 0 ? ok({ command: 'config_check' }) : err('config check takes no options');
    }
    case 'cache': {
      const [action, ...extra] = rest;
      if (action === undefined) return err('use: guardrail cache clear');
      if (action !== 'clear') return unknown('cache action', action, ['clear']);
      return extra.length === 0 ? ok({ command: 'cache_clear' }) : err('cache clear takes no options');
    }
    case 'explain': {
      const options = parseOptions(rest, ['rule_id']);
      if (!options.ok) return options;
      const ruleId = options.value.get('rule_id');
      return ruleId === undefined
        ? err('use: guardrail explain rule_id=<rule>')
        : ok({ command: 'explain', ruleId });
    }
    case 'bench':
      return parseBench(rest);
    case 'scan':
      return parseScan(rest);
    case 'review':
      return parseReview(rest);
    case 'doctor':
      return rest.length === 0 ? ok({ command: 'doctor' }) : err('doctor takes no options');
    default:
      return unknown('command', command, COMMANDS);
  }
}

function parseBench(rest: readonly string[]): Result<Arguments, string> {
  const options = parseOptions(rest, ['suite', 'mode', 'output']);
  if (!options.ok) return options;
  const suite = options.value.get('suite');
  const mode = options.value.get('mode');
  if (suite === undefined || mode === undefined) return err('use: guardrail bench suite=golden mode=replay');
  if (suite !== 'golden') return unknown('suite', suite, ['golden']);
  if (mode !== 'replay') return unknown('mode', mode, ['replay']);
  const output = options.value.get('output');
  return ok({ command: 'bench', suite, mode, ...(output === undefined ? {} : { output }) });
}

interface Change {
  readonly request: ChangeRequest;
  readonly format: Format;
  readonly output?: string;
}

/** The options that `scan` and `review` share. */
function parseChange(values: ReadonlyMap<string, string>): Result<Change, string> {
  const source = values.get('source') ?? 'range';
  if (!SOURCES.includes(source)) return unknown('source', source, SOURCES);
  const format = values.get('format') ?? 'terminal';
  if (!FORMATS.includes(format)) return unknown('format', format, FORMATS);

  const baseRef = values.get('base_ref');
  const headRef = values.get('head_ref');
  if (source === 'staged' && (baseRef !== undefined || headRef !== undefined)) {
    return err('base_ref and head_ref work only with source=range');
  }
  const request: ChangeRequest =
    source === 'staged'
      ? { source: 'staged' }
      : {
          source: 'range',
          ...(baseRef === undefined ? {} : { baseRef }),
          ...(headRef === undefined ? {} : { headRef }),
        };
  const output = values.get('output');
  return ok({ request, format: format as Format, ...(output === undefined ? {} : { output }) });
}

function parseScan(rest: readonly string[]): Result<Arguments, string> {
  const options = parseOptions(rest, SCAN_OPTIONS);
  if (!options.ok) return options;
  const change = parseChange(options.value);
  return change.ok ? ok({ command: 'scan', ...change.value }) : change;
}

function parseReview(rest: readonly string[]): Result<Arguments, string> {
  const options = parseOptions(rest, REVIEW_OPTIONS);
  if (!options.ok) return options;
  const values = options.value;
  const change = parseChange(values);
  if (!change.ok) return change;

  const given = values.get('provider');
  const provider = PROVIDERS.find((name) => name === given);
  if (given !== undefined && provider === undefined) return unknown('provider', given, PROVIDERS);

  const preview = values.get('preview_egress') ?? 'false';
  if (!BOOLEANS.includes(preview)) return unknown('preview_egress value', preview, BOOLEANS);

  const amount = values.get('max_cost_usd');
  let maxCostMicroUsd: MicroUsd | undefined;
  if (amount !== undefined) {
    const micro = /^\d{1,6}(\.\d{1,6})?$/.test(amount) ? usdToMicro(Number(amount)) : null;
    if (micro?.ok !== true) return err('max_cost_usd needs an amount such as 0.15');
    maxCostMicroUsd = micro.value;
  }

  return ok({
    command: 'review',
    ...change.value,
    previewEgress: preview === 'true',
    ...(provider === undefined ? {} : { provider }),
    ...(maxCostMicroUsd === undefined ? {} : { maxCostMicroUsd }),
  });
}
