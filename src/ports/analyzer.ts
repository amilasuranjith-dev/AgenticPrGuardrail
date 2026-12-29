import type { Candidate, Finding, Policy } from '../domain/types.js';
import type { FileSummary } from './language_adapter.js';

export interface ChangedLines {
  readonly added: readonly number[];
  readonly removed: readonly number[];
}

export interface AnalyzerInput {
  readonly files: readonly FileSummary[];
  readonly changedLines: ReadonlyMap<string, ChangedLines>;
  readonly policy: Policy;
  /** The same files before the change. Needed to see removed guards. */
  readonly previousFiles?: readonly FileSummary[];
  /** Unchanged files that change the meaning of others, such as a root middleware. */
  readonly contextFiles?: readonly FileSummary[];
}

export interface AnalyzerOutput {
  readonly candidates: readonly Candidate[];
  /** Findings that are already proven and need no model. */
  readonly findings: readonly Finding[];
}

export interface Analyzer {
  readonly name: Finding['analyzers'][number]['name'];
  readonly version: string;
  analyze(input: AnalyzerInput, signal: AbortSignal): Promise<AnalyzerOutput>;
}
