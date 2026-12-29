import { describe, expect, it } from 'vitest';
import type { RepoView } from '../../../src/core/context/tools.js';
import { EgressGate } from '../../../src/core/egress/gate.js';
import { ReceiptAuthority } from '../../../src/core/egress/receipt.js';
import { BudgetController } from '../../../src/core/review/budget_controller.js';
import { runReview } from '../../../src/core/review/scheduler.js';
import type { SessionDependencies } from '../../../src/core/review/session.js';
import { SecretRedactor } from '../../../src/core/secrets/redactor.js';
import type { Candidate } from '../../../src/domain/types.js';
import { FakeProvider, toolCall } from '../../helpers/fake_provider.js';

const FILE = 'export function load(id) {\n  db.query("select " + id);\n}';

const candidate = (n: number): Candidate => ({
  candidate_id: `C${n}`,
  rule_id: 'GR_SQL_INJECTION',
  category: 'sql_injection',
  location: { path: `src/f${n}.ts`, start_line: 2, end_line: 2, side: 'RIGHT', symbol: 'load', in_diff: true },
  source: null,
  sink: { path: `src/f${n}.ts`, start_line: 2, end_line: 2, text: 'db.query("select " + id);' },
  hypothesis: 'input reaches a query',
  prior: 0.7,
  rank_score: 1,
});

function review(provider: FakeProvider, candidates: Candidate[]) {
  const redactor = new SecretRedactor();
  const view: RepoView = {
    commitSha: 'a'.repeat(40),
    paths: new Set(candidates.map((c) => c.sink.path)),
    symlinks: new Set(),
    neverSend: [],
    summaries: new Map(),
    guardNames: [],
    read: async () => FILE,
  };
  const dependencies: SessionDependencies = {
    provider,
    gate: new EgressGate({
      authority: new ReceiptAuthority({ nowMs: () => 0 }),
      redactor,
      provider: 'fake',
      runId: 'run_1',
    }),
    budget: new BudgetController(
      { maxCostMicroUsd: 150_000, maxInputTokens: 1_000_000, maxOutputTokens: 100_000 },
      { inputMicroUsdPerMillion: 0, outputMicroUsdPerMillion: 0 },
    ),
    view,
    redactor,
    modelId: 'fake-model',
    sleep: async () => undefined,
  };
  const material = {
    commitSha: view.commitSha,
    files: new Map(candidates.map((c) => [c.sink.path, FILE])),
    summaries: new Map(),
  };
  return runReview(dependencies, { candidates, material, changed: new Map() }, new AbortController().signal);
}

const verdict = (quote: string) => ({
  candidate_id: 'C1',
  verdict: 'confirmed',
  reason: 'The id is joined into the query text.',
  evidence: [{ anchor_id: 'C0001', role: 'sink', quote }],
  checked_locations: [],
  remediation_summary: 'Use a query parameter.',
});

const answerWith = (input: unknown) => new FakeProvider(() => ({ toolCalls: [toolCall('submit_verdict', input)] }));

describe('bounded review session', () => {
  it('confirms a verdict with a true quote', async () => {
    const result = await review(answerWith(verdict('db.query("select " + id)')), [candidate(1)]);
    expect(result.outcomes.get('C1')?.verdict).toBe('confirmed');
  });

  it('never confirms a false quote', async () => {
    const result = await review(answerWith(verdict('db.query(userInput)')), [candidate(1)]);
    expect(result.outcomes.get('C1')?.verdict).toBe('uncertain');
  });

  it('ends a model that always asks for tools as uncertain', async () => {
    let n = 0;
    const provider = new FakeProvider(() => ({
      toolCalls: [0, 1, 2].map(() => toolCall('find_callers', { name: `f${++n}` }, `id${n}`)),
    }));
    const result = await review(provider, [candidate(1)]);
    expect(provider.drafts).toHaveLength(4);
    expect(provider.drafts.at(-1)?.tools.map((t) => t.name)).toEqual(['submit_verdict']);
    expect(result.toolCalls).toBe(6);
    expect(result.outcomes.get('C1')?.verdict).toBe('uncertain');
  });

  it('allows one repair of a broken answer', async () => {
    const provider = answerWith('{"broken');
    const result = await review(provider, [candidate(1)]);
    expect(provider.drafts).toHaveLength(2);
    expect(result.outcomes.get('C1')?.verdict).toBe('uncertain');
  });

  it('retries once and then reports the failure', async () => {
    const provider = new FakeProvider(() => ({ kind: 'rate_limited', message: 'slow down' }));
    const result = await review(provider, [candidate(1)]);
    expect(provider.sent).toHaveLength(2);
    expect(result.outcomes.get('C1')?.verdict).toBe('not_verified');
    expect(result.failures).toHaveLength(1);
  });

  it('starts at most 8 sessions for 60 candidates', async () => {
    const candidates = Array.from({ length: 60 }, (_, i) => candidate(i + 1));
    const result = await review(new FakeProvider(() => ({ stopReason: 'refused' })), candidates);
    expect(result.sessions).toBe(8);
    expect(result.outcomes.size).toBe(60);
    expect([...result.outcomes.values()].filter((o) => o.verdict === 'not_verified')).toHaveLength(52);
  });
});
