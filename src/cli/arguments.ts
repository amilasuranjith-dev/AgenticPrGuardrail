import { err, ok, type Result } from '../domain/result.js';
import type { ChangeRequest } from '../ports/git_source.js';

export interface Arguments {
  readonly request: ChangeRequest;
  readonly format: 'terminal' | 'json';
}

export const USAGE =
  'usage: guardrail scan [source=staged|range] [base_ref=<ref>] [head_ref=<ref>] [format=terminal|json]';

const COMMANDS = ['scan'];
const OPTIONS = ['source', 'base_ref', 'head_ref', 'format'];
const SOURCES = ['staged', 'range'];
const FORMATS = ['terminal', 'json'];

function distance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const change = a[i - 1] === b[j - 1] ? 0 : 1;
      current.push(
        Math.min(
          (previous[j] as number) + 1,
          (current[j - 1] as number) + 1,
          (previous[j - 1] as number) + change,
        ),
      );
    }
    previous = current;
  }
  return previous[b.length] as number;
}

function unknown(what: string, value: string, valid: readonly string[]): Result<never, string> {
  const short = value.slice(0, 40);
  const closest = [...valid].sort((a, b) => distance(short, a) - distance(short, b))[0] as string;
  return err(`unknown ${what} "${short}". Did you mean "${closest}"?`);
}

export function parseArguments(argv: readonly string[]): Result<Arguments, string> {
  const [command, ...rest] = argv;
  if (command === undefined) return err(USAGE);
  if (!COMMANDS.includes(command)) return unknown('command', command, COMMANDS);

  const values = new Map<string, string>();
  for (const item of rest) {
    const equals = item.indexOf('=');
    const key = equals === -1 ? item : item.slice(0, equals);
    if (!OPTIONS.includes(key)) return unknown('option', key, OPTIONS);
    const value = equals === -1 ? '' : item.slice(equals + 1);
    if (value === '') return err(`option "${key}" needs a value, as in ${key}=<value>`);
    if (values.has(key)) return err(`option "${key}" is given twice`);
    values.set(key, value);
  }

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
  return ok({ request, format: format as Arguments['format'] });
}
