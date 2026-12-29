import type { FileSummary, SymbolSummary } from '../../ports/language_adapter.js';

export interface CodeRef {
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly name: string;
}

export type Summaries = ReadonlyMap<string, FileSummary>;

const MAX_RESULTS = 10;

export const lastSegment = (name: string): string => name.slice(name.lastIndexOf('.') + 1);

const sorted = (summaries: Summaries): FileSummary[] =>
  [...summaries.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

const ref = (path: string, range: { startLine: number; endLine: number }, name: string): CodeRef => ({
  path,
  startLine: range.startLine,
  endLine: range.endLine,
  name,
});

/** The smallest symbol that holds the line. */
export function enclosingSymbol(summary: FileSummary | undefined, line: number): SymbolSummary | null {
  let best: SymbolSummary | null = null;
  for (const symbol of summary?.symbols ?? []) {
    if (line < symbol.startLine || line > symbol.endLine) continue;
    if (best === null || symbol.endLine - symbol.startLine < best.endLine - best.startLine) best = symbol;
  }
  return best;
}

export function findDefinitions(summaries: Summaries, name: string): CodeRef[] {
  const wanted = lastSegment(name);
  return sorted(summaries)
    .flatMap((file) =>
      file.symbols.filter((s) => lastSegment(s.name) === wanted).map((s) => ref(file.path, s, s.name)),
    )
    .slice(0, MAX_RESULTS);
}

/** Calls of the symbol. `name` of a result is the function that makes the call. */
export function findCallers(summaries: Summaries, name: string): CodeRef[] {
  const wanted = lastSegment(name);
  return sorted(summaries)
    .flatMap((file) =>
      file.calls
        .filter((call) => lastSegment(call.callee) === wanted)
        .map((call) => ref(file.path, call, call.enclosingSymbol ?? '')),
    )
    .slice(0, MAX_RESULTS);
}

/** Definitions of what the symbol calls. */
export function findCallees(summaries: Summaries, name: string, path?: string): CodeRef[] {
  const wanted = lastSegment(name);
  const called = new Set(
    sorted(summaries)
      .filter((file) => path === undefined || file.path === path)
      .flatMap((file) => file.calls)
      .filter((call) => call.enclosingSymbol !== null && lastSegment(call.enclosingSymbol) === wanted)
      .map((call) => lastSegment(call.callee)),
  );
  return [...called].sort().flatMap((callee) => findDefinitions(summaries, callee)).slice(0, MAX_RESULTS);
}

/**
 * What may protect the symbol: conditions inside it, its decorators, and the definitions of the
 * configured guard functions it names, wherever they are.
 */
export function findGuards(
  summaries: Summaries,
  name: string,
  guardNames: readonly string[] = [],
  path?: string,
): CodeRef[] {
  const wanted = lastSegment(name);
  const guards = new Set(guardNames.map(lastSegment));
  const used = new Set<string>();
  const found: CodeRef[] = [];
  for (const file of sorted(summaries)) {
    if (path !== undefined && file.path !== path) continue;
    for (const guard of file.guards) {
      if (guard.enclosingSymbol !== null && lastSegment(guard.enclosingSymbol) === wanted) {
        found.push(ref(file.path, guard, wanted));
      }
    }
    for (const symbol of file.symbols) {
      if (lastSegment(symbol.name) !== wanted || symbol.decorators.length === 0) continue;
      found.push(ref(file.path, { startLine: symbol.startLine, endLine: symbol.startLine }, wanted));
      for (const decorator of symbol.decorators) {
        for (const guard of guards) if (decorator.includes(guard)) used.add(guard);
      }
    }
    for (const call of file.calls) {
      const mine = call.enclosingSymbol !== null && lastSegment(call.enclosingSymbol) === wanted;
      // A route registration names the handler and the guards as arguments of one call.
      const registers = call.argumentTexts.some((text) => lastSegment(text) === wanted);
      if (!mine && !registers) continue;
      for (const text of [call.callee, ...(registers ? call.argumentTexts : [])]) {
        const segment = lastSegment(text.replace(/\(.*$/s, ''));
        if (guards.has(segment)) used.add(segment);
      }
      if (registers) found.push(ref(file.path, call, wanted));
    }
  }
  const definitions = [...used].sort().flatMap((guard) => findDefinitions(summaries, guard));
  return [...found, ...definitions].slice(0, MAX_RESULTS);
}
