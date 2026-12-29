import { computeFingerprint } from '../../domain/fingerprint.js';
import type { Candidate, Policy, Severity } from '../../domain/types.js';
import type { AnalyzerInput } from '../../ports/analyzer.js';
import type { FileSummary, LineRange } from '../../ports/language_adapter.js';
import type { CandidateRule } from '../rules/sink_rules.js';

export interface Place extends LineRange {
  readonly text: string;
}

export interface CandidateDraft {
  readonly ruleId: string;
  readonly rule: CandidateRule;
  readonly path: string;
  readonly symbol: string | null;
  readonly sink: Place;
  readonly source: Place | null;
  readonly prior: number;
  readonly inDiff: boolean;
  /** `LEFT` when the lines only exist before the change. */
  readonly side?: 'LEFT' | 'RIGHT';
}

const WEIGHT: Readonly<Record<Severity, number>> = { critical: 4, high: 3, medium: 2, low: 1, info: 0.5 };

export function isOff(policy: Policy, ruleId: string): boolean {
  return policy.rules?.[ruleId]?.mode === 'off';
}

export function touches(lines: readonly number[], range: LineRange): boolean {
  return lines.some((line) => line >= range.startLine && line <= range.endLine);
}

/** Whether the change added or removed a line in the named function. */
export function symbolChanged(
  input: AnalyzerInput,
  file: FileSummary,
  symbol: string | null,
): boolean {
  if (symbol === null) return false;
  const changed = input.changedLines.get(file.path);
  if (changed === undefined) return false;
  const after = file.symbols.find((item) => item.name === symbol);
  const before = input.previousFiles
    ?.find((item) => item.path === file.path)
    ?.symbols.find((item) => item.name === symbol);
  // Removed line numbers belong to the old file.
  const old = before ?? after;
  return (
    (after !== undefined && touches(changed.added, after)) || (old !== undefined && touches(changed.removed, old))
  );
}

/** Gathers candidates and numbers equal ones, so each gets its own stable ID. */
export class CandidateList {
  private readonly seen = new Map<string, number>();
  private readonly items: Candidate[] = [];

  add(policy: Policy, draft: CandidateDraft): void {
    if (isOff(policy, draft.ruleId)) return;
    const normalizedSink = draft.sink.text;
    const key = JSON.stringify([draft.ruleId, draft.path, draft.symbol, normalizedSink]);
    const occurrence = (this.seen.get(key) ?? 0) + 1;
    this.seen.set(key, occurrence);

    const fingerprint = computeFingerprint({
      ruleId: draft.ruleId,
      path: draft.path,
      symbol: draft.symbol,
      normalizedSink,
      occurrence,
    });
    const severity = policy.rules?.[draft.ruleId]?.severity ?? draft.rule.severity;
    const prior = Math.min(0.9, Math.round(draft.prior * 100) / 100);
    const place = (item: Place): NonNullable<Candidate['source']> => ({
      path: draft.path,
      start_line: item.startLine,
      end_line: item.endLine,
      text: item.text.slice(0, 600),
    });

    this.items.push({
      candidate_id: `C${fingerprint.slice(0, 16)}`,
      rule_id: draft.ruleId,
      category: draft.rule.category,
      location: {
        path: draft.path,
        start_line: draft.sink.startLine,
        end_line: draft.sink.endLine,
        side: draft.side ?? 'RIGHT',
        symbol: draft.symbol?.slice(0, 300) ?? null,
        in_diff: draft.inDiff,
      },
      source: draft.source === null ? null : place(draft.source),
      sink: place(draft.sink),
      hypothesis: draft.rule.hypothesis
        .replace('{sink}', () => draft.sink.text.slice(0, 80))
        .replace('{source}', () => (draft.source?.text ?? 'value').slice(0, 80))
        .slice(0, 300),
      prior,
      rank_score: Math.round(prior * WEIGHT[severity] * 1000) / 1000,
    });
  }

  /** Highest rank first. */
  ranked(): Candidate[] {
    return [...this.items].sort((a, b) => b.rank_score - a.rank_score);
  }
}
