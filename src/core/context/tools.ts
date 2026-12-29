import { matchesAny } from '../../domain/glob.js';
import { err, ok, type Result } from '../../domain/result.js';
import type { ToolDefinition } from '../../ports/llm_provider.js';
import type { Redactor } from '../../ports/redactor.js';
import { findCallees, findCallers, findDefinitions, findGuards, type CodeRef, type Summaries } from './caller_search.js';
import { anchoredRow, estimateTokens, type AnchorBook } from './pack_builder.js';

const MAX_RANGE_LINES = 120;
const MAX_RESULT_TOKENS = 1_500;

/** What the tools may see: the reviewed commit and nothing else. */
export interface RepoView {
  readonly commitSha: string;
  readonly paths: ReadonlySet<string>;
  readonly symlinks: ReadonlySet<string>;
  readonly neverSend: readonly string[];
  readonly summaries: Summaries;
  readonly guardNames: readonly string[];
  read(path: string): Promise<string | null>;
}

export interface ToolRefusal {
  readonly message: string;
}

const refused = (message: string): Result<never, ToolRefusal> => err({ message });

export function checkPath(view: Omit<RepoView, 'read'>, path: string): Result<void, ToolRefusal> {
  const parts = path.split('/');
  if (
    path.length > 500 ||
    path.includes('\\') ||
    path.includes('\0') ||
    /^[A-Za-z]:/.test(path) ||
    parts.some((part) => part === '' || part === '.' || part === '..')
  ) {
    return refused('only a relative path inside the repository is allowed');
  }
  if (parts.some((part) => part.toLowerCase().startsWith('.env'))) return refused('.env files are never read');
  if (matchesAny(view.neverSend, path)) return refused('this path is in privacy.never_send_paths');
  if (parts.some((_, i) => view.symlinks.has(parts.slice(0, i + 1).join('/')))) {
    return refused('symbolic links are not followed');
  }
  if (!view.paths.has(path)) return refused('there is no such file in the reviewed commit');
  return ok(undefined);
}

/** The only way repository text reaches a prompt. */
export async function readRedacted(
  view: RepoView,
  redactor: Redactor,
  path: string,
): Promise<Result<string, ToolRefusal>> {
  const allowed = checkPath(view, path);
  if (!allowed.ok) return allowed;
  const text = await view.read(path);
  if (text === null) return refused('the file cannot be read');
  const redacted = redactor.redact({ text: text.replaceAll('\r\n', '\n'), origin: path });
  return redacted.ok ? ok(redacted.value.text) : refused('the file cannot be redacted');
}

const text = { type: 'string', maxLength: 500 } as const;
const line = { type: 'integer', minimum: 1 } as const;
const object = (properties: Record<string, unknown>, required: string[]): Record<string, unknown> => ({
  type: 'object',
  additionalProperties: false,
  required,
  properties,
});

/** The same shape as `schemas/verdict.schema.json`, which checks the answer. */
export const VERDICT_INPUT_SCHEMA: Record<string, unknown> = object(
  {
    candidate_id: { type: 'string', minLength: 1, maxLength: 40 },
    verdict: { type: 'string', enum: ['confirmed', 'refuted', 'uncertain'] },
    reason: { type: 'string', minLength: 20, maxLength: 600 },
    attack_scenario: { type: 'string', maxLength: 400 },
    evidence: {
      type: 'array',
      maxItems: 6,
      items: object(
        {
          anchor_id: { type: 'string', pattern: '^[LC]\\d{4,6}$' },
          role: { type: 'string', enum: ['source', 'propagation', 'sink', 'missing_control', 'guard', 'context'] },
          quote: { type: 'string', minLength: 3, maxLength: 300 },
        },
        ['anchor_id', 'role', 'quote'],
      ),
    },
    checked_locations: { type: 'array', maxItems: 12, items: { type: 'string', maxLength: 300 } },
    remediation_summary: { type: 'string', maxLength: 500 },
    example_after: { type: 'string', maxLength: 1200 },
  },
  ['candidate_id', 'verdict', 'reason', 'evidence', 'checked_locations', 'remediation_summary'],
);

export const SUBMIT_VERDICT: ToolDefinition = {
  name: 'submit_verdict',
  description: 'Give the verdict for one candidate. Call it once per candidate.',
  inputSchema: VERDICT_INPUT_SCHEMA,
};

export const READ_TOOLS: readonly ToolDefinition[] = [
  {
    name: 'read_symbol',
    description: 'Read a function, class, or method by name.',
    inputSchema: object({ name: text, path: text }, ['name']),
  },
  {
    name: 'read_range',
    description: `Read lines of a file, at most ${MAX_RANGE_LINES}.`,
    inputSchema: object({ path: text, start_line: line, end_line: line }, ['path', 'start_line', 'end_line']),
  },
  { name: 'find_callers', description: 'Find calls of a symbol.', inputSchema: object({ name: text }, ['name']) },
  {
    name: 'find_callees',
    description: 'Find what a symbol calls.',
    inputSchema: object({ name: text, path: text }, ['name']),
  },
  {
    name: 'find_guards',
    description: 'Find checks, decorators, and guard functions that protect a symbol.',
    inputSchema: object({ name: text, path: text }, ['name']),
  },
];

export const TOOLS: readonly ToolDefinition[] = [...READ_TOOLS, SUBMIT_VERDICT];

const stringAt = (input: Record<string, unknown>, key: string): string | undefined => {
  const value = input[key];
  return typeof value === 'string' && value.length > 0 && value.length <= 500 ? value : undefined;
};

export async function runReadTool(
  view: RepoView,
  redactor: Redactor,
  book: AnchorBook,
  name: string,
  input: unknown,
): Promise<Result<string, ToolRefusal>> {
  if (typeof input !== 'object' || input === null) return refused('the arguments are not an object');
  const args = input as Record<string, unknown>;
  const path = stringAt(args, 'path');
  const symbol = stringAt(args, 'name');
  if (path !== undefined) {
    const allowed = checkPath(view, path);
    if (!allowed.ok) return allowed;
  }

  if (name === 'read_range') {
    const start = args['start_line'];
    const end = args['end_line'];
    if (path === undefined || typeof start !== 'number' || typeof end !== 'number') {
      return refused('read_range needs path, start_line, and end_line');
    }
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) {
      return refused('the line numbers are not valid');
    }
    const capped = Math.min(end, start + MAX_RANGE_LINES - 1);
    return show(view, redactor, book, [{ path, startLine: start, endLine: capped, name: '' }]);
  }
  if (symbol === undefined) return refused(`${name} needs a name`);
  if (name === 'read_symbol') {
    const found = findDefinitions(view.summaries, symbol).filter((ref) => path === undefined || ref.path === path);
    return show(view, redactor, book, found.slice(0, 3));
  }
  if (name === 'find_callers') return show(view, redactor, book, findCallers(view.summaries, symbol));
  if (name === 'find_callees') return show(view, redactor, book, findCallees(view.summaries, symbol, path));
  if (name === 'find_guards') return show(view, redactor, book, findGuards(view.summaries, symbol, view.guardNames, path));
  return refused('unknown tool');
}

async function show(
  view: RepoView,
  redactor: Redactor,
  book: AnchorBook,
  refs: readonly CodeRef[],
): Promise<Result<string, ToolRefusal>> {
  const out: string[] = [];
  let used = 0;
  for (const ref of refs) {
    const file = await readRedacted(view, redactor, ref.path);
    if (!file.ok) {
      if (refs.length === 1) return file;
      continue;
    }
    const lines = file.value.split('\n');
    out.push(`--- ${ref.path}`);
    const last = Math.min(ref.endLine, ref.startLine + MAX_RANGE_LINES - 1, lines.length);
    for (let number = ref.startLine; number <= last; number++) {
      const shown = anchoredRow(book.add(ref.path, number, lines[number - 1] ?? ''));
      used += estimateTokens(`${shown}\n`);
      if (used > MAX_RESULT_TOKENS) return ok([...out, '--- result cut'].join('\n'));
      out.push(shown);
    }
  }
  return ok(out.length === 0 ? 'nothing found' : out.join('\n'));
}
