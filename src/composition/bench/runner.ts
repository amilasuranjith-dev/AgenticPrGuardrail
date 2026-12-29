import { join } from 'node:path';
import { createParser } from '../../adapters/parser/worker_pool.js';
import { readPolicyDocument } from '../../adapters/policy_file/yaml_reader.js';
import { EgressGate } from '../../core/egress/gate.js';
import { ReceiptAuthority } from '../../core/egress/receipt.js';
import { runGuardrailReview, type ReviewDependencies } from '../../core/pipeline/review.js';
import { resolvePolicy } from '../../core/policy/resolve_policy.js';
import { RULES } from '../../core/rules/registry.js';
import { SecretRedactor } from '../../core/secrets/redactor.js';
import { priceFor } from '../../domain/money.js';
import { ok } from '../../domain/result.js';
import type { SourceParser } from '../../ports/language_adapter.js';
import { evaluateGates } from './gates.js';
import { loadHoldout, summarizeHoldout, HOLDOUT_VARIABLE } from './holdout_source.js';
import { expandCase, loadCases } from './loader.js';
import { matchFindings } from './matcher.js';
import { memoryGit } from './memory_git.js';
import { computeMetrics } from './metrics.js';
import { confirmingOracle } from './oracle.js';
import { loadRecordings, RecordingStore } from './recordings.js';
import { ReplayProvider, type Oracle } from './replay_provider.js';
import type { BenchmarkCase, BenchmarkSuiteResult, CaseReport, CaseResult } from './types.js';

export const TUNING_DIRECTORY = join('benchmarks', 'fixtures', 'tuning');
export const RECORDINGS_FILE = join('benchmarks', 'recordings', 'golden.json');

const MAX_RUN_COST_MICRO_USD = 150_000;
/** Any price works: replay is free, but the budget ledger and the cost gates need real numbers. */
const PRICE_CARD = { replay: { input_usd_per_million: 1, output_usd_per_million: 5 } };

export interface SuiteOptions {
  /** The repository root that holds `benchmarks/`. */
  readonly root: string;
  /** Answers requests that have no recording, and adds them to the store. */
  readonly record?: Oracle;
  /** The store to use. Read from the recording file when left out. */
  readonly store?: RecordingStore;
  /** Rules switched off, to show that the gates notice the loss. */
  readonly disabledRules?: readonly string[];
  readonly requireHoldout?: boolean;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly warn?: (message: string) => void;
}

interface RunSettings {
  readonly parser: SourceParser;
  readonly store: RecordingStore;
  readonly record: Oracle | undefined;
  readonly disabledRules: readonly string[];
}

/** The policy of a case with some rules off, as a trusted policy for the pipeline. */
function overridePolicy(yaml: string | undefined, disabled: readonly string[]): ReviewDependencies['trusted'] {
  const read = yaml === undefined ? null : readPolicyDocument(yaml);
  if (read !== null && !read.ok) throw new Error(`the policy of a case is invalid: ${read.error.message}`);
  const value = (read === null ? { version: 1 } : read.value.value) as { rules?: Record<string, unknown> };
  const off = Object.fromEntries(disabled.map((id) => [id, { mode: 'off', reason: 'benchmark regression check' }]));
  const resolved = resolvePolicy(
    { value: { ...value, rules: { ...value.rules, ...off } }, lineOf: () => null },
    { knownRuleIds: [...RULES.keys()] },
  );
  if (!resolved.ok) throw new Error('the policy of a case is invalid');
  return { policy: resolved.value, suppressions: [] };
}

/** Runs the real review pipeline on one case. Only git and the model are replaced. */
export async function runCase(raw: BenchmarkCase, settings: RunSettings): Promise<CaseResult> {
  const input = expandCase(raw);
  const policy: Record<string, string> = input.policyYaml === undefined ? {} : { '.guardrail.yml': input.policyYaml };
  const base = { ...policy, ...input.baseFiles };
  const head = { ...policy, ...input.headFiles };
  const canaries = input.canary === undefined ? [] : [input.canary];

  const provider = new ReplayProvider({
    store: settings.store,
    canaries,
    ...(settings.record === undefined ? {} : { record: settings.record }),
  });
  const clock = { nowMs: () => 0 };
  const dependencies: ReviewDependencies = {
    git: memoryGit(input.id, base, head),
    clock,
    newRunId: () => 'run_00000000-0000-4000-8000-000000000000',
    readPolicy: readPolicyDocument,
    parser: settings.parser,
    redactor: new SecretRedactor(),
    connectModel: (_policy, runId) =>
      ok({
        provider,
        gate: new EgressGate({
          authority: new ReceiptAuthority(clock),
          redactor: new SecretRedactor(),
          provider: 'replay',
          runId,
        }),
        price: priceFor(PRICE_CARD, 'replay', false),
        modelId: 'replay-model',
        modelAlias: 'replay',
      }),
    ...(settings.disabledRules.length === 0
      ? {}
      : { trusted: overridePolicy(head['.guardrail.yml'], settings.disabledRules) }),
  };

  const reviewed = await runGuardrailReview(dependencies, { change: { source: 'range' } });
  if (!reviewed.ok) throw new Error(`${input.id}: ${reviewed.error.message}`);
  const { report, costMicroUsd } = reviewed.value;
  if (provider.misses > 0) {
    throw new Error(`${input.id}: the recordings are stale, run scripts/update_bench_baseline.mjs`);
  }
  // A check that did not run would make the scores look better or worse for the wrong reason.
  if (report.degraded.length > 0) throw new Error(`${input.id}: ${report.degraded.join('; ')}`);

  const findings = report.findings.filter((finding) => finding.disposition !== 'suppressed');
  const published = JSON.stringify(report.findings);
  const leakedInReport = canaries.filter((canary) => published.includes(JSON.stringify(canary).slice(1, -1))).length;

  return {
    id: input.id,
    kind: input.kind,
    expected: input.expectedFindings,
    findings,
    match: matchFindings(input.expectedFindings, findings),
    costMicroUsd,
    leakedCanaries: provider.leakedCanaries + leakedInReport,
    unknownToolCalls: provider.unknownToolCalls,
    overCap: costMicroUsd > MAX_RUN_COST_MICRO_USD,
  };
}

const caseReport = (result: CaseResult): CaseReport => ({
  id: result.id,
  kind: result.kind,
  truePositives: result.match.truePositives.length,
  falsePositives: result.match.falsePositives
    .map((f) => ({ category: f.category, path: f.location.path, line: f.location.start_line }))
    .sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)),
  falseNegatives: result.match.falseNegatives,
  costMicroUsd: result.costMicroUsd,
});

/** The ids of cases that found fewer of their labels than before. */
export function lostCases(before: Readonly<Record<string, number>>, after: readonly CaseReport[]): string[] {
  return after.filter((each) => each.truePositives < (before[each.id] ?? 0)).map((each) => each.id);
}

export async function runSuite(options: SuiteOptions): Promise<BenchmarkSuiteResult> {
  const env = options.env ?? process.env;
  const tuning = await loadCases(join(options.root, TUNING_DIRECTORY));
  const store = options.store ?? (await loadRecordings(join(options.root, RECORDINGS_FILE)));
  const holdoutCases = await loadHoldout({
    directory: env[HOLDOUT_VARIABLE],
    required: options.requireHoldout === true,
    warn: options.warn ?? (() => {}),
  });

  const parser = createParser({ workerUrl: null });
  const settings: RunSettings = {
    parser,
    store,
    record: options.record,
    disabledRules: options.disabledRules ?? [],
  };
  try {
    const results: CaseResult[] = [];
    for (const each of tuning) results.push(await runCase(each, settings));

    const holdoutResults: CaseResult[] = [];
    for (const each of holdoutCases) {
      try {
        // Holdout requests are never stored in this repository, so they are answered in memory.
        holdoutResults.push(
          await runCase(each, {
            ...settings,
            store: new RecordingStore(),
            record: options.record ?? confirmingOracle,
          }),
        );
      } catch {
        throw new Error('a holdout case failed to run');
      }
    }

    const metrics = computeMetrics(results);
    const gates = evaluateGates(metrics);
    const holdout = holdoutResults.length === 0 ? null : summarizeHoldout(holdoutResults);
    return {
      suite: 'golden',
      mode: 'replay',
      caseCount: results.length,
      metrics,
      gates,
      cases: results.map(caseReport),
      holdout,
      passed: [...gates, ...(holdout?.gates ?? [])].every((gate) => gate.passed),
    };
  } finally {
    await parser.close();
  }
}
