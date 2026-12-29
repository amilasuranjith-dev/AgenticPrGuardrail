import { closest } from '../domain/closest.js';
import { err, ok, type Result } from '../domain/result.js';
import type { ChangeRequest } from '../ports/git_source.js';

export type Arguments =
  | {
      readonly command: 'scan';
      readonly request: ChangeRequest;
      readonly format: 'terminal' | 'json';
    }
  | { readonly command: 'init' }
  | { readonly command: 'config_check' }
  | { readonly command: 'explain'; readonly ruleId: string };

export const USAGE = [
  'usage: guardrail scan [source=staged|range] [base_ref=<ref>] [head_ref=<ref>] [format=terminal|json]',
  '       guardrail init',
  '       guardrail config check',
  '       guardrail explain rule_id=<rule>',
].join('\n');

const COMMANDS = ['scan', 'init', 'config', 'explain'];
const SCAN_OPTIONS = ['source', 'base_ref', 'head_ref', 'format'];
const SOURCES = ['staged', 'range'];
const FORMATS = ['terminal', 'json'];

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
    case 'explain': {
      const options = parseOptions(rest, ['rule_id']);
      if (!options.ok) return options;
      const ruleId = options.value.get('rule_id');
      return ruleId === undefined
        ? err('use: guardrail explain rule_id=<rule>')
        : ok({ command: 'explain', ruleId });
    }
    case 'scan':
      return parseScan(rest);
    default:
      return unknown('command', command, COMMANDS);
  }
}

function parseScan(rest: readonly string[]): Result<Arguments, string> {
  const options = parseOptions(rest, SCAN_OPTIONS);
  if (!options.ok) return options;
  const values = options.value;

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
  return ok({ command: 'scan', request, format: format as 'terminal' | 'json' });
}
