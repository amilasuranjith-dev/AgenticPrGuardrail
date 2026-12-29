import { describe, expect, it } from 'vitest';
import { AnchorBook, buildPack, estimateTokens, renderPack, type PackMaterial } from '../../../src/core/context/pack_builder.js';
import type { Candidate } from '../../../src/domain/types.js';
import type { FileSummary } from '../../../src/ports/language_adapter.js';

const candidate: Candidate = {
  candidate_id: 'C1',
  rule_id: 'GR_SQL_INJECTION',
  category: 'sql_injection',
  location: { path: 'src/a.ts', start_line: 2, end_line: 2, side: 'RIGHT', symbol: 'load', in_diff: true },
  source: null,
  sink: { path: 'src/a.ts', start_line: 2, end_line: 2, text: 'db.query(q + id)' },
  hypothesis: 'input reaches a query',
  prior: 0.7,
  rank_score: 1,
};

const summary = (path: string, extra: Partial<FileSummary>): FileSummary => ({
  path,
  language: 'typescript',
  syntaxErrors: [],
  symbols: [],
  imports: [],
  calls: [],
  assignments: [],
  guards: [],
  ...extra,
});

const fn = (name: string, startLine: number, endLine: number) => ({
  name,
  kind: 'function' as const,
  decorators: [],
  parameters: [],
  bases: [],
  startLine,
  endLine,
});

function material(bodyLines = 3): PackMaterial {
  const body = Array.from({ length: bodyLines }, (_, i) => `  const value${i} = ${'x'.repeat(100)};`);
  return {
    commitSha: 'a'.repeat(40),
    files: new Map([
      ['src/a.ts', ['export function load(id) {', 'db.query(q + id)', ...body, '}'].join('\n')],
      ['src/routes.ts', ['function handler(req) {', '  if (!req.user) return;', '  load(req.id);', '}'].join('\n')],
    ]),
    summaries: new Map([
      ['src/a.ts', summary('src/a.ts', { symbols: [fn('load', 1, bodyLines + 3)] })],
      [
        'src/routes.ts',
        summary('src/routes.ts', {
          symbols: [fn('handler', 1, 4)],
          calls: [{ callee: 'load', enclosingSymbol: 'handler', argumentTexts: ['req.id'], startLine: 3, endLine: 3 }],
          guards: [{ text: '!req.user', enclosingSymbol: 'handler', startLine: 2, endLine: 2 }],
        }),
      ],
    ]),
  };
}

describe('context pack', () => {
  it('keeps the sink and includes a guard from another file', () => {
    const pack = buildPack(candidate, material());
    expect(pack.items[0]).toMatchObject({ reason: 'sink', startLine: 2 });
    expect(renderPack(pack)).toContain('if (!req.user) return;');
  });

  it('cuts a large pack in a fixed order and lists what was removed', () => {
    const large = material(900);
    const pack = buildPack(candidate, large);
    expect(estimateTokens(renderPack(pack))).toBeLessThanOrEqual(6_000);
    expect(pack.items[0]?.reason).toBe('sink');
    expect(pack.omitted.join()).toContain('enclosing function');
  });

  it('keeps the sink even under a tiny limit', () => {
    const pack = buildPack(candidate, material(), new AnchorBook(), 1);
    expect(pack.items.map((i) => i.reason)).toEqual(['sink']);
  });

  it('gives the same bytes for the same input', () => {
    expect(renderPack(buildPack(candidate, material()))).toBe(renderPack(buildPack(candidate, material())));
  });

  it('marks changed lines with L and others with C', () => {
    const book = new AnchorBook(new Map([['src/a.ts', new Set([2])]]));
    expect(renderPack(buildPack(candidate, material(), book))).toContain('L0001 2| db.query(q + id)');
    expect(book.get('L0001')?.text).toBe('db.query(q + id)');
  });
});
