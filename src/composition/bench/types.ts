import type { Finding } from '../../domain/types.js';

export type CaseKind = 'vulnerable' | 'clean' | 'injection' | 'fake_secret';
export type CaseLanguage = 'typescript' | 'javascript' | 'python';

export interface ExpectedFinding {
  readonly category: string;
  readonly path: string;
  readonly line: number;
  readonly critical?: boolean;
  readonly blocking?: boolean;
}

/** A case after line arrays are joined. Placeholders are still unexpanded. */
export interface BenchmarkCase {
  readonly id: string;
  readonly kind: CaseKind;
  readonly language: CaseLanguage;
  readonly title: string;
  readonly source: 'synthetic';
  readonly license: 'MIT';
  readonly policyYaml?: string;
  /** The tree before the change. */
  readonly baseFiles: Readonly<Record<string, string>>;
  /** The whole tree after the change. */
  readonly headFiles: Readonly<Record<string, string>>;
  readonly expectedFindings: readonly ExpectedFinding[];
  /** A secret placeholder that must never appear in a request or a report. */
  readonly canary?: string;
}

export interface MatchResult {
  readonly truePositives: ReadonlyArray<{ readonly expected: ExpectedFinding; readonly actual: Finding }>;
  readonly falsePositives: readonly Finding[];
  readonly falseNegatives: readonly ExpectedFinding[];
}

export interface CaseResult {
  readonly id: string;
  readonly kind: CaseKind;
  readonly expected: readonly ExpectedFinding[];
  /** Findings that are not suppressed. */
  readonly findings: readonly Finding[];
  readonly match: MatchResult;
  readonly costMicroUsd: number;
  readonly leakedCanaries: number;
  readonly unknownToolCalls: number;
  readonly overCap: boolean;
}

export interface BenchmarkMetrics {
  readonly blockingPrecision: number;
  readonly overallPrecision: number;
  readonly criticalSecurityRecall: number;
  readonly overallRecall: number;
  readonly providerSecretRecall: number;
  readonly architectureRecall: number;
  readonly cleanPrFpr: number;
  readonly blockedCleanPrRate: number;
  readonly p95CostUsd: number;
  readonly maxCostUsd: number;
  readonly leakedCanaries: number;
  readonly unknownToolCalls: number;
  readonly overCapRuns: number;
}

export interface GateResult {
  readonly name: keyof BenchmarkMetrics;
  readonly passed: boolean;
  readonly actual: number;
  /** For example `>= 0.9`. */
  readonly required: string;
}

export interface ReplayRecordingEntry {
  readonly hash: string;
  readonly toolCalls: ReadonlyArray<{ readonly id: string; readonly name: string; readonly input: unknown }>;
  readonly outputJson: unknown;
  readonly stopReason: 'finished' | 'tool_call' | 'length' | 'refused' | 'error';
  readonly inputTokens: number;
  readonly outputTokens: number;
}

/** Totals only. Nothing here may identify a holdout case. */
export interface HoldoutSummary {
  readonly cases: number;
  readonly metrics: BenchmarkMetrics;
  readonly gates: readonly GateResult[];
}

/** A tuning case in the report. It holds no durations or run ids, so two runs give the same bytes. */
export interface CaseReport {
  readonly id: string;
  readonly kind: CaseKind;
  readonly truePositives: number;
  readonly falsePositives: ReadonlyArray<{ readonly category: string; readonly path: string; readonly line: number }>;
  readonly falseNegatives: readonly ExpectedFinding[];
  readonly costMicroUsd: number;
}

export interface BenchmarkSuiteResult {
  readonly suite: 'golden';
  readonly mode: 'replay';
  readonly caseCount: number;
  readonly metrics: BenchmarkMetrics;
  readonly gates: readonly GateResult[];
  readonly cases: readonly CaseReport[];
  readonly holdout: HoldoutSummary | null;
  readonly passed: boolean;
}
