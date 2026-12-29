import type { Candidate } from '../../domain/types.js';
import { AnchorBook, buildPack, type ChangedLines, type PackMaterial } from '../context/pack_builder.js';
import { RULES } from '../rules/registry.js';
import type { Downgrade } from './budget_controller.js';
import { notVerified, runSession, type CandidateOutcome, type SessionDependencies, type SessionFailure } from './session.js';

export const MAX_SESSIONS = 8;
export const MAX_PARALLEL = 4;
export const MAX_CANDIDATES_PER_SESSION = 4;

export interface ScheduleInput {
  readonly candidates: readonly Candidate[];
  readonly material: PackMaterial;
  readonly changed: ChangedLines;
  readonly maxSessions?: number;
}

export interface ScheduleResult {
  readonly outcomes: ReadonlyMap<string, CandidateOutcome>;
  readonly sessions: number;
  readonly toolCalls: number;
  readonly failures: readonly SessionFailure[];
  readonly downgrades: readonly Downgrade[];
}

/** Candidates of one file share a session. The most important ones come first. */
export function groupCandidates(candidates: readonly Candidate[], size: number): Candidate[][] {
  const ranked = [...candidates].sort(
    (a, b) => b.rank_score - a.rank_score || (a.candidate_id < b.candidate_id ? -1 : 1),
  );
  const groups: Candidate[][] = [];
  const open = new Map<string, Candidate[]>();
  for (const candidate of ranked) {
    let group = open.get(candidate.sink.path);
    if (group === undefined || group.length >= size) {
      group = [];
      open.set(candidate.sink.path, group);
      groups.push(group);
    }
    group.push(candidate);
  }
  return groups;
}

const isUrgent = (candidate: Candidate): boolean => {
  const severity = RULES.get(candidate.rule_id)?.default_severity;
  return severity === 'critical' || severity === 'high';
};

export async function runReview(
  dependencies: SessionDependencies,
  input: ScheduleInput,
  signal: AbortSignal,
): Promise<ScheduleResult> {
  const { budget, provider } = dependencies;
  // Without tools one answer holds one verdict.
  const size = provider.describe().supportsTools ? MAX_CANDIDATES_PER_SESSION : 1;
  const limit = Math.max(0, Math.min(MAX_SESSIONS, input.maxSessions ?? MAX_SESSIONS));
  const groups = groupCandidates(input.candidates, size);
  const outcomes = new Map<string, CandidateOutcome>();
  const failures: SessionFailure[] = [];
  let sessions = 0;
  let toolCalls = 0;

  const skip = (candidates: readonly Candidate[], reason: string): void => {
    for (const { candidate_id } of candidates) outcomes.set(candidate_id, notVerified(candidate_id, reason));
  };
  for (const group of groups.slice(limit)) skip(group, 'The session limit was reached.');

  const queue = groups.slice(0, limit);
  async function worker(): Promise<void> {
    for (let group = queue.shift(); group !== undefined; group = queue.shift()) {
      if (budget.stopped()) {
        skip(group, 'The budget was used up.');
        continue;
      }
      const chosen = budget.reached('critical_high_only') ? group.filter(isUrgent) : group;
      skip(group.filter((c) => !chosen.includes(c)), 'The budget only allows critical and high candidates.');
      if (chosen.length === 0) continue;

      try {
        const book = new AnchorBook(input.changed);
        const material = { ...input.material, signaturesOnly: budget.reached('signatures_only') };
        const items = chosen.map((candidate) => ({ candidate, pack: buildPack(candidate, material, book) }));
        sessions += 1;
        const result = await runSession(dependencies, items, book, `s${sessions}`, signal);
        toolCalls += result.toolCalls;
        if (result.failure !== null) failures.push(result.failure);
        for (const outcome of result.outcomes) {
          outcomes.set(outcome.candidateId, result.toolCalls > 0 ? { ...outcome, usedTools: true } : outcome);
        }
      } catch {
        failures.push({ kind: 'unknown', message: 'a review session stopped with an error' });
        skip(chosen, 'The review session stopped with an error.');
      }
    }
  }
  await Promise.all(Array.from({ length: MAX_PARALLEL }, worker));

  return { outcomes, sessions, toolCalls, failures, downgrades: budget.downgrades() };
}
