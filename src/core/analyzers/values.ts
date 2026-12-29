/*
 * Answers one question about an expression in a summary: is it a constant, and if not, where does
 * it come from. It follows assignments inside one file only.
 */

import type { AssignmentSummary, FileSummary } from '../../ports/language_adapter.js';

export interface Value {
  readonly constant: boolean;
  /** The expression and every assigned expression that was followed. */
  readonly texts: readonly string[];
  /** The first assignment that made the value not constant. */
  readonly source: AssignmentSummary | null;
  /** The part that reads from the request, such as `req.params`. */
  readonly request: string | null;
}

const MAX_DEPTH = 3;

const REQUEST =
  /\b(?:req|request|ctx\.request|ctx)\.(?:body|query|params|headers|cookies|url|originalUrl|args|form|values|GET|POST|data|json|files|path_params|query_params|nextUrl)\b|\b(?:searchParams|formData|query_params)\.get\b|\bawait (?:req|request)\.(?:json|text|formData)\b/;

/** Values the operator sets, not a caller. */
const TRUSTED = /^(?:process\.env|process\.cwd|import\.meta|os\.environ|Path\.cwd|env|config|settings|CONFIG|__dirname|__filename|__file__)(?:\.|$)/;
const CONSTANT_NAME = /^[A-Z][A-Z0-9_]*$/;
const NUMERIC = ['Number', 'parseInt', 'parseFloat', 'int', 'float'];
const BUILDERS = new Set(['join', 'resolve', 'dirname', 'format', 'concat', 'str', 'String', 'Path']);
const KEYWORDS = new Set([
  'true', 'false', 'null', 'undefined', 'None', 'True', 'False', 'new', 'await', 'or', 'and', 'not', 'if', 'else', 'typeof',
]);

/** Replaces every call to one of `names`, with its arguments, by an empty string literal. */
export function stripCalls(text: string, names: readonly string[]): string {
  let out = text;
  for (const name of names) {
    const pattern = new RegExp(`(?<![\\w$.])${name.replaceAll('.', '\\.')}\\s*\\(`);
    for (let match = pattern.exec(out); match !== null; match = pattern.exec(out)) {
      let end = match.index + match[0].length;
      for (let depth = 1; end < out.length && depth > 0; end += 1) {
        if (out[end] === '(') depth += 1;
        else if (out[end] === ')') depth -= 1;
      }
      out = `${out.slice(0, match.index)}""${out.slice(end)}`;
    }
  }
  return out;
}

function identifiers(text: string): string[] {
  const code = text
    .replace(/<(?:str|sql|url|num|regex|text|error)>/g, '')
    .replace(/(?<![\w$])[rRbBfFuU]{1,2}(?=["'])/g, '')
    .replace(/["'`]|\$\{/g, ' ')
    // Object keys and keyword argument names are not values.
    .replace(/([{,]\s*)[A-Za-z_$][\w$]*\s*:/g, '$1')
    .replace(/([(,]\s*)[A-Za-z_]\w*\s*=(?!=)/g, '$1');

  const found: string[] = [];
  for (const match of code.matchAll(/[A-Za-z_$][\w$]*(?:(?:\?\.|\.)[A-Za-z_$][\w$]*)*/g)) {
    const name = match[0].replaceAll('?.', '.');
    if (KEYWORDS.has(name)) continue;
    const called = /^\s*\(/.test(code.slice(match.index + match[0].length));
    if (called && BUILDERS.has(name.slice(name.lastIndexOf('.') + 1))) continue;
    found.push(name);
  }
  return found;
}

/** Whether an assignment target gives a value to `name`, directly or by unpacking. */
function assigns(target: string, name: string): boolean {
  if (target === name) return true;
  if (!/^[{[(]|,/.test(target)) return false;
  return target.split(/[^\w$]+/).includes(name);
}

function definitions(file: FileSummary, name: string, symbol: string | null, line: number): AssignmentSummary[] {
  const before = file.assignments.filter((item) => item.startLine < line && assigns(item.target, name));
  const local = before.filter((item) => item.enclosingSymbol === symbol);
  if (local.length > 0 || symbol === null) return local;
  const shadowed = file.symbols.some((item) => item.name === symbol && item.parameters.includes(name));
  return shadowed ? [] : before.filter((item) => item.enclosingSymbol === null);
}

export function readValue(
  file: FileSummary,
  text: string,
  symbol: string | null,
  line: number,
  sanitizers: readonly string[] = [],
  depth = 0,
): Value {
  const clean = stripCalls(text, [...sanitizers, ...NUMERIC]);
  const texts = [clean];
  let request = REQUEST.exec(clean)?.[0] ?? null;
  let constant = request === null;
  let source: AssignmentSummary | null = null;

  for (const name of identifiers(clean)) {
    if (TRUSTED.test(name)) continue;
    const found = definitions(file, name, symbol, line);
    if (found.length === 0 || depth >= MAX_DEPTH) {
      if (!CONSTANT_NAME.test(name)) constant = false;
      continue;
    }
    for (const item of found) {
      const value = readValue(file, item.valueText, item.enclosingSymbol, item.startLine, sanitizers, depth + 1);
      texts.push(...value.texts);
      request ??= value.request;
      if (value.constant) continue;
      constant = false;
      source ??= item;
    }
  }
  return { constant, texts, source, request };
}
