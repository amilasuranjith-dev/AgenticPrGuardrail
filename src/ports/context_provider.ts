import type { Candidate } from '../domain/types.js';

export interface ContextItem {
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly commitSha: string;
  readonly reason: string;
  /** A lower number is more important and is removed last. */
  readonly priority: number;
  readonly text: string;
}

export interface ContextPack {
  readonly items: readonly ContextItem[];
  /** What was removed to stay inside the budget. */
  readonly omitted: readonly string[];
}

export interface ContextRequest {
  readonly candidates: readonly Candidate[];
  readonly tokenBudget: number;
}

export interface ContextProvider {
  collect(request: ContextRequest, signal: AbortSignal): Promise<ContextPack>;
}
