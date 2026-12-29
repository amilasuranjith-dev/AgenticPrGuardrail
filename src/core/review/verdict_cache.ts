import { createHash } from 'node:crypto';
import type { Candidate } from '../../domain/types.js';
import type { CacheKey, CacheStore } from '../../ports/cache_store.js';
import type { ContextPack } from '../../ports/context_provider.js';
import { TOOLS, VERDICT_INPUT_SCHEMA } from '../context/tools.js';
import { SYSTEM_PROMPT } from './prompt.js';
import type { CandidateOutcome } from './session.js';

export const VERDICT_KEY_VERSION = 1;
export const VERDICT_TTL_MS = 14 * 24 * 60 * 60 * 1000;

export interface VerdictKeyParts {
  readonly candidate: Candidate;
  /** Built with its own anchor book, so other candidates do not change the numbers. */
  readonly pack: ContextPack;
  readonly provider: string;
  readonly modelId: string;
  readonly promptVersion: string;
  readonly ruleVersion: string;
  readonly analyzerVersion: string;
  readonly policyHash: string;
}

/** Everything that can change the answer. The random boundary and the commit are left out. */
export function verdictCacheKey(parts: VerdictKeyParts): string {
  const { candidate, pack } = parts;
  const fields = [
    'llm_verdict',
    VERDICT_KEY_VERSION,
    parts.provider,
    parts.modelId,
    parts.promptVersion,
    parts.ruleVersion,
    parts.analyzerVersion,
    parts.policyHash,
    SYSTEM_PROMPT,
    TOOLS,
    VERDICT_INPUT_SCHEMA,
    [candidate.candidate_id, candidate.rule_id, candidate.hypothesis, candidate.source, candidate.sink],
    pack.items.map((item) => [item.path, item.startLine, item.endLine, item.reason, item.text]),
    pack.omitted,
  ];
  return createHash('sha256').update(JSON.stringify(fields), 'utf8').digest('hex');
}

interface StoredVerdict {
  /** Set when tools read more code: the answer then holds for that commit only. */
  readonly toolHead: string | null;
  readonly outcome: CandidateOutcome;
}

const isDecided = (verdict: unknown): boolean => verdict === 'confirmed' || verdict === 'refuted';

function isStored(value: unknown, candidateId: string): value is StoredVerdict {
  const stored = value as Partial<StoredVerdict> | null;
  const outcome = stored?.outcome;
  const checked = outcome?.checked;
  return (
    (stored?.toolHead === null || typeof stored?.toolHead === 'string') &&
    outcome?.candidateId === candidateId &&
    isDecided(outcome.verdict) &&
    typeof outcome.reason === 'string' &&
    typeof checked?.remediation === 'string' &&
    (checked.exampleAfter === null || typeof checked.exampleAfter === 'string') &&
    Array.isArray(checked.evidence) &&
    checked.evidence.every(
      ({ anchor }) =>
        typeof anchor?.path === 'string' && Number.isInteger(anchor.line) && typeof anchor.text === 'string',
    )
  );
}

/** Any problem with the cache is a miss. */
export async function readVerdict(
  store: CacheStore,
  key: CacheKey,
  candidateId: string,
  headSha: string,
): Promise<CandidateOutcome | null> {
  try {
    const entry = await store.get(key);
    if (entry === null || entry.kind !== 'llm_verdict') return null;
    const value: unknown = JSON.parse(new TextDecoder().decode(entry.payload));
    if (!isStored(value, candidateId)) return null;
    if (value.toolHead !== null && value.toolHead !== headSha) return null;
    await store.touch(key);
    return value.outcome;
  } catch {
    return null;
  }
}

/** Only an answer that was checked against the code is kept. `uncertain` and failures are not. */
export async function writeVerdict(
  store: CacheStore,
  key: CacheKey,
  outcome: CandidateOutcome,
  headSha: string,
  nowMs: number,
): Promise<void> {
  if (!isDecided(outcome.verdict) || outcome.checked === null) return;
  const stored: StoredVerdict = { toolHead: outcome.usedTools === true ? headSha : null, outcome };
  try {
    await store.put({
      ...key,
      kind: 'llm_verdict',
      payload: new TextEncoder().encode(JSON.stringify(stored)),
      expiresAtMs: nowMs + VERDICT_TTL_MS,
    });
  } catch {
    // A cache problem never fails a review.
  }
}
