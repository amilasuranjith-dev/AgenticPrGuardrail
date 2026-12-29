import type { Candidate } from '../../domain/types.js';
import type { ContextItem, ContextPack } from '../../ports/context_provider.js';
import { enclosingSymbol, findCallers, findGuards, type CodeRef, type Summaries } from './caller_search.js';

export const PACK_TOKEN_LIMIT = 6_000;
const MAX_LINE_LENGTH = 400;

/** A safe high estimate: three bytes per token. */
export function estimateTokens(text: string): number {
  return Math.ceil(new TextEncoder().encode(text).byteLength / 3);
}

export interface Anchor {
  readonly id: string;
  readonly path: string;
  readonly line: number;
  readonly text: string;
}

export type ChangedLines = ReadonlyMap<string, ReadonlySet<number>>;

/** Every line the model sees has one ID, so a quote can be checked against it. */
export class AnchorBook {
  private readonly byPlace = new Map<string, Anchor>();
  private readonly byId = new Map<string, Anchor>();
  private changedCount = 0;
  private contextCount = 0;

  constructor(private readonly changed: ChangedLines = new Map()) {}

  add(path: string, line: number, text: string): Anchor {
    const place = `${path}:${line}`;
    const known = this.byPlace.get(place);
    if (known !== undefined) return known;
    const isChanged = this.changed.get(path)?.has(line) === true;
    const number = isChanged ? ++this.changedCount : ++this.contextCount;
    const anchor = { id: `${isChanged ? 'L' : 'C'}${String(number).padStart(4, '0')}`, path, line, text: clip(text) };
    this.byPlace.set(place, anchor);
    this.byId.set(anchor.id, anchor);
    return anchor;
  }

  get(id: string): Anchor | undefined {
    return this.byId.get(id);
  }
}

const clip = (text: string): string => text.slice(0, MAX_LINE_LENGTH);

const row = (id: string, line: number, text: string): string => `${id} ${line}| ${text}`;

export const anchoredRow = (anchor: Anchor): string => row(anchor.id, anchor.line, anchor.text);

export interface PackMaterial {
  readonly commitSha: string;
  /** Text that has already been redacted, with the same line numbers as the file. */
  readonly files: ReadonlyMap<string, string>;
  readonly summaries: Summaries;
  readonly guardNames?: readonly string[];
  /** Used when the budget is low: only the first line of everything but the sink. */
  readonly signaturesOnly?: boolean;
}

interface Wanted {
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly reason: string;
  readonly priority: number;
}

function wantedRanges(candidate: Candidate, material: PackMaterial): Wanted[] {
  const { summaries, guardNames = [] } = material;
  const { sink, source } = candidate;
  const summary = summaries.get(sink.path);
  const owner = enclosingSymbol(summary, sink.start_line);
  const wanted: Wanted[] = [
    { path: sink.path, startLine: sink.start_line, endLine: sink.end_line, reason: 'sink', priority: 0 },
  ];
  const add = (ref: Omit<CodeRef, 'name'>, reason: string, priority: number): void => {
    wanted.push({ path: ref.path, startLine: ref.startLine, endLine: ref.endLine, reason, priority });
  };
  if (owner !== null) add({ path: sink.path, ...owner }, 'enclosing function', 1);
  if (source !== null) add({ path: source.path, startLine: source.start_line, endLine: source.end_line }, 'source', 2);
  if (owner !== null) {
    const callers = findCallers(summaries, owner.name);
    for (const ref of findGuards(summaries, owner.name, guardNames)) add(ref, 'guard', 3);
    for (const caller of callers) {
      if (caller.name === '') continue;
      for (const ref of findGuards(summaries, caller.name, guardNames, caller.path)) add(ref, 'guard of a caller', 3);
    }
    for (const caller of callers) {
      const around = enclosingSymbol(summaries.get(caller.path), caller.startLine);
      add(around === null ? caller : { path: caller.path, ...around }, 'caller', 4);
    }
  }
  for (const item of summary?.imports ?? []) add({ path: sink.path, ...item }, 'import', 5);

  return wanted.sort(
    (a, b) =>
      a.priority - b.priority ||
      (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) ||
      a.startLine - b.startLine ||
      a.endLine - b.endLine,
  );
}

/** The same input gives the same bytes. The sink is always kept, even if it must be shortened. */
export function buildPack(
  candidate: Candidate,
  material: PackMaterial,
  book: AnchorBook = new AnchorBook(),
  limit: number = PACK_TOKEN_LIMIT,
): ContextPack {
  const items: ContextItem[] = [];
  const omitted: string[] = [];
  const included = new Set<string>();
  let used = 0;

  for (const range of wantedRanges(candidate, material)) {
    const label = `${range.path}:${range.startLine}-${range.endLine} (${range.reason})`;
    const lines = material.files.get(range.path)?.split('\n');
    const isSink = range.priority === 0;
    let source = lines;
    // The candidate already carries the sink text, so the sink survives a missing file.
    if (source === undefined && isSink) {
      source = [];
      candidate.sink.text.split('\n').forEach((text, i) => (source![range.startLine - 1 + i] = text));
    }
    if (source === undefined) {
      omitted.push(label);
      continue;
    }
    const last = material.signaturesOnly === true && !isSink ? range.startLine : range.endLine;
    const fresh: number[] = [];
    for (let line = range.startLine; line <= Math.min(last, source.length); line++) {
      if (!included.has(`${range.path}:${line}`) && source[line - 1] !== undefined) fresh.push(line);
    }
    if (fresh.length === 0) continue;

    const header = `--- ${range.path} (${range.reason})`;
    const cost = (line: number): number => estimateTokens(`${row('C000000', line, clip(source[line - 1] ?? ''))}\n`);
    let size = estimateTokens(`${header}\n`);
    const taken: number[] = [];
    for (const line of fresh) {
      if (used + size + cost(line) > limit && !(isSink && taken.length === 0)) break;
      size += cost(line);
      taken.push(line);
    }
    if (taken.length === 0 || (!isSink && taken.length < fresh.length)) {
      omitted.push(label);
      continue;
    }
    if (taken.length < fresh.length) omitted.push(`${label}, cut after line ${taken.at(-1)}`);

    used += size;
    const rows = taken.map((line) => {
      included.add(`${range.path}:${line}`);
      return anchoredRow(book.add(range.path, line, source[line - 1] ?? ''));
    });
    items.push({
      path: range.path,
      startLine: taken[0]!,
      endLine: taken.at(-1)!,
      commitSha: material.commitSha,
      reason: range.reason,
      priority: range.priority,
      text: `${header}\n${rows.join('\n')}`,
    });
  }
  return { items, omitted };
}

export const renderPack = (pack: ContextPack): string =>
  [
    ...pack.items.map((item) => item.text),
    ...(pack.omitted.length === 0 ? [] : [`--- not shown: ${pack.omitted.slice(0, 20).join('; ')}`]),
  ].join('\n');
