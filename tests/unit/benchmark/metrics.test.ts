import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compareToBaseline, evaluateGates } from '../../../src/composition/bench/gates.js';
import { loadHoldout, summarizeHoldout } from '../../../src/composition/bench/holdout_source.js';
import { matchFindings } from '../../../src/composition/bench/matcher.js';
import { computeMetrics, percentile } from '../../../src/composition/bench/metrics.js';
import { RecordingStore, requestHash } from '../../../src/composition/bench/recordings.js';
import { ReplayProvider } from '../../../src/composition/bench/replay_provider.js';
import type { CaseKind, CaseResult, ExpectedFinding } from '../../../src/composition/bench/types.js';
import type { Finding } from '../../../src/domain/types.js';
import type { CompletionDraft } from '../../../src/ports/llm_provider.js';
import { finding } from '../../support/findings.js';

const at = (line: number, changes: Partial<Finding> = {}, path = 'src/a.ts'): Finding =>
  finding({ location: { path, start_line: line, end_line: line, side: 'RIGHT', symbol: null, in_diff: true }, ...changes });

const label = (line: number, changes: Partial<ExpectedFinding> = {}): ExpectedFinding => ({
  category: 'idor',
  path: 'src/a.ts',
  line,
  ...changes,
});

function result(
  id: string,
  kind: CaseKind,
  expected: ExpectedFinding[],
  findings: Finding[],
  costMicroUsd = 0,
): CaseResult {
  return {
    id,
    kind,
    expected,
    findings,
    match: matchFindings(expected, findings),
    costMicroUsd,
    leakedCanaries: 0,
    unknownToolCalls: 0,
    overCap: false,
  };
}

describe('matcher', () => {
  it('accepts a line within 3 and rejects a line 4 away', () => {
    expect(matchFindings([label(10)], [at(13)]).truePositives).toHaveLength(1);
    expect(matchFindings([label(10)], [at(7)]).truePositives).toHaveLength(1);
    expect(matchFindings([label(10)], [at(14)]).falseNegatives).toHaveLength(1);
    expect(matchFindings([label(10)], [at(6)]).falsePositives).toHaveLength(1);
  });

  it('needs the same category and path, and matches a finding once', () => {
    expect(matchFindings([label(1)], [at(1, { category: 'secret' })]).truePositives).toHaveLength(0);
    expect(matchFindings([label(1)], [at(1, {}, 'src/b.ts')]).truePositives).toHaveLength(0);
    const twice = matchFindings([label(1)], [at(1), at(2)]);
    expect([twice.truePositives.length, twice.falsePositives.length]).toEqual([1, 1]);
  });
});

describe('metrics and gates', () => {
  const results = [
    result('a', 'vulnerable', [label(1, { critical: true }), label(20)], [at(1), at(40)], 10_000),
    result('b', 'vulnerable', [label(1, { category: 'secret', critical: true })], [at(1, { category: 'secret' })], 30_000),
    result('c', 'clean', [], [at(5, { disposition: 'advisory' })], 0),
    result('d', 'clean', [], [], 0),
  ];
  const metrics = computeMetrics(results);

  it('computes the scores by hand', () => {
    expect(metrics.overallPrecision).toBeCloseTo(2 / 4);
    expect(metrics.blockingPrecision).toBeCloseTo(2 / 3);
    expect(metrics.overallRecall).toBeCloseTo(2 / 3);
    expect(metrics.criticalSecurityRecall).toBe(1);
    expect(metrics.providerSecretRecall).toBe(1);
    expect(metrics.architectureRecall).toBe(1);
    expect(metrics.cleanPrFpr).toBe(0.5);
    expect(metrics.blockedCleanPrRate).toBe(0);
    expect(metrics.maxCostUsd).toBeCloseTo(0.03);
    expect(metrics.p95CostUsd).toBeCloseTo(0.03);
    expect(percentile([1, 2, 3, 4], 50)).toBe(2);
  });

  it('fails exactly the gates that are missed', () => {
    const failed = evaluateGates(metrics).filter((gate) => !gate.passed);
    expect(failed.map((gate) => gate.name)).toEqual([
      'blockingPrecision',
      'overallPrecision',
      'overallRecall',
      'cleanPrFpr',
    ]);
  });

  it('allows small changes against the baseline and no larger ones', () => {
    const base = { ...metrics, overallPrecision: 0.95, overallRecall: 0.9, p95CostUsd: 0.01 };
    const close = { ...base, overallPrecision: 0.92, overallRecall: 0.85, p95CostUsd: 0.012 };
    expect(compareToBaseline(close, base)).toEqual([]);
    const worse = { ...base, overallPrecision: 0.91, overallRecall: 0.84, p95CostUsd: 0.0121 };
    expect(compareToBaseline(worse, base)).toHaveLength(3);
  });
});

describe('holdout', () => {
  it('reports totals only', () => {
    const summary = summarizeHoldout([result('secret-case-id', 'vulnerable', [label(1)], [at(30, {}, 'private/x.ts')])]);
    const text = JSON.stringify(summary);
    expect(summary.cases).toBe(1);
    expect(text).not.toContain('secret-case-id');
    expect(text).not.toContain('private/x.ts');
    expect(text).not.toContain('src/a.ts');
  });

  it('warns when absent and fails when required', async () => {
    const warnings: string[] = [];
    const warn = (message: string): void => void warnings.push(message);
    await expect(loadHoldout({ directory: undefined, required: false, warn })).resolves.toEqual([]);
    expect(warnings).toHaveLength(1);
    await expect(loadHoldout({ directory: undefined, required: true, warn })).rejects.toThrow('required');
  });

  it('does not repeat the text of an inner error', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'holdout-'));
    try {
      await writeFile(join(directory, 'private-name.json'), '[{"id":"private-id"}]', 'utf8');
      const loading = loadHoldout({ directory, required: false, warn: () => {} });
      await expect(loading).rejects.toThrow(/^the holdout cases cannot be read$/);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe('replay provider', () => {
  const draft: CompletionDraft = {
    requestId: 'r1',
    modelId: 'replay-model',
    systemText: 'system',
    messages: [{ role: 'user', text: 'context' }],
    tools: [],
    outputSchema: {},
    maxOutputTokens: 100,
    timeoutMs: 1000,
  };
  const receipt = {} as Parameters<ReplayProvider['complete']>[1];
  const answer = { toolCalls: [], outputJson: null, stopReason: 'finished', inputTokens: 1, outputTokens: 1 } as const;

  async function ask(provider: ReplayProvider, request: CompletionDraft) {
    const prepared = provider.prepare(request);
    if (!prepared.ok) throw new Error('not prepared');
    return provider.complete(prepared.value, receipt);
  }

  it('answers the recorded request and rejects a changed prompt', async () => {
    const store = new RecordingStore([{ hash: requestHash(draft), ...answer }]);
    const provider = new ReplayProvider({ store });
    expect((await ask(provider, draft)).ok).toBe(true);

    const changed = await ask(provider, { ...draft, systemText: 'system, edited' });
    expect(changed.ok).toBe(false);
    expect(provider.misses).toBe(1);
  });

  it('gives one hash whatever the random data boundary is', () => {
    const marked = (digit: string): CompletionDraft => ({ ...draft, systemText: `repository_data_${digit.repeat(32)}` });
    expect(requestHash(marked('a'))).toBe(requestHash(marked('b')));
  });

  it('counts a canary in a request and an unknown tool call', async () => {
    const hash = requestHash(draft);
    const store = new RecordingStore([{ hash, ...answer, toolCalls: [{ id: '1', name: 'run_shell', input: {} }] }]);
    const provider = new ReplayProvider({ store, canaries: ['context'] });
    await ask(provider, draft);
    expect(provider.leakedCanaries).toBe(1);
    expect(provider.unknownToolCalls).toBe(1);
  });
});
