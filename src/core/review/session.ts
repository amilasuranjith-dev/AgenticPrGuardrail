import { setTimeout as delay } from 'node:timers/promises';
import type {
  Completion,
  CompletionDraft,
  LLMProvider,
  ModelMessage,
  ProviderError,
  ToolCall,
} from '../../ports/llm_provider.js';
import type { Redactor } from '../../ports/redactor.js';
import type { AnchorBook } from '../context/pack_builder.js';
import { SUBMIT_VERDICT, TOOLS, VERDICT_INPUT_SCHEMA, type RepoView } from '../context/tools.js';
import type { EgressApprover } from '../egress/gate.js';
import type { BudgetController } from './budget_controller.js';
import { buildUserMessage, newBoundary, SYSTEM_PROMPT, wrapData, type PromptCandidate } from './prompt.js';
import { ToolDispatcher, MAX_TOOL_CALLS } from './tool_dispatcher.js';
import { checkVerdict, type CheckedVerdict } from './verdict_checks.js';

export const MAX_STEPS = 4;
export const MAX_OUTPUT_TOKENS = 800;
const MAX_RETRIES = 1;
const MAX_CALLS_PER_ANSWER = 12;
const LOCAL_TIMEOUT_MS = 8_000;
const REMOTE_TIMEOUT_MS = 15_000;
const RETRYABLE: ReadonlySet<ProviderError['kind']> = new Set(['timeout', 'rate_limited', 'unavailable']);

export interface SessionDependencies {
  readonly provider: LLMProvider;
  readonly gate: EgressApprover;
  readonly budget: BudgetController;
  readonly view: RepoView;
  readonly redactor: Redactor;
  readonly modelId: string;
  readonly sleep?: (ms: number) => Promise<unknown>;
}

export interface SessionFailure {
  readonly kind: ProviderError['kind'] | 'budget' | 'egress_refused';
  readonly message: string;
}

export interface CandidateOutcome {
  readonly candidateId: string;
  readonly verdict: 'confirmed' | 'refuted' | 'uncertain' | 'not_verified';
  readonly reason: string;
  readonly checked: CheckedVerdict | null;
  /** Its session read code that was not in the first request. */
  readonly usedTools?: boolean;
}

export interface SessionResult {
  readonly outcomes: readonly CandidateOutcome[];
  readonly steps: number;
  readonly toolCalls: number;
  readonly failure: SessionFailure | null;
}

export function buildDraft(
  provider: LLMProvider,
  modelId: string,
  requestId: string,
  messages: readonly ModelMessage[],
  lastStep: boolean,
): CompletionDraft {
  const { supportsTools, local } = provider.describe();
  return {
    requestId,
    modelId,
    systemText: SYSTEM_PROMPT,
    messages,
    tools: !supportsTools ? [] : lastStep ? [SUBMIT_VERDICT] : TOOLS,
    outputSchema: VERDICT_INPUT_SCHEMA,
    maxOutputTokens: MAX_OUTPUT_TOKENS,
    timeoutMs: local ? LOCAL_TIMEOUT_MS : REMOTE_TIMEOUT_MS,
  };
}

export const notVerified = (candidateId: string, reason: string): CandidateOutcome => ({
  candidateId,
  verdict: 'not_verified',
  reason,
  checked: null,
});

/** One bounded conversation about at most four candidates. All limits are enforced here. */
export async function runSession(
  dependencies: SessionDependencies,
  items: readonly PromptCandidate[],
  book: AnchorBook,
  sessionId: string,
  signal: AbortSignal,
): Promise<SessionResult> {
  const { provider, view, redactor, modelId } = dependencies;
  const boundary = newBoundary();
  const dispatcher = new ToolDispatcher(view, redactor, book);
  const ids = new Set(items.map((item) => item.candidate.candidate_id));
  const verdicts = new Map<string, CheckedVerdict>();
  const messages: ModelMessage[] = [{ role: 'user', text: buildUserMessage(items, boundary) }];
  const maxSteps = provider.describe().supportsTools ? MAX_STEPS : 2;

  let steps = 0;
  let shapeErrors = 0;
  let retries = 0;
  let failure: SessionFailure | null = null;

  async function call(draft: CompletionDraft): Promise<Completion | SessionFailure> {
    const { gate, budget } = dependencies;
    const sleep = dependencies.sleep ?? delay;
    const counted = await provider.countTokens(draft, signal);
    if (!counted.ok) return counted.error;
    const estimate = { inputTokens: counted.value.tokens, maxOutputTokens: draft.maxOutputTokens };

    let reserved = budget.reserve(estimate);
    if (!reserved.ok) return { kind: 'budget', message: reserved.error.message };
    const prepared = provider.prepare(draft);
    if (!prepared.ok) {
      budget.release(reserved.value);
      return prepared.error;
    }
    const receipt = gate.approve(prepared.value);
    if (!receipt.ok) {
      budget.release(reserved.value);
      return { kind: 'egress_refused', message: receipt.error.message };
    }

    for (;;) {
      const completed = await provider.complete(prepared.value, receipt.value, signal);
      if (completed.ok) {
        budget.settle(reserved.value, completed.value);
        return completed.value;
      }
      // The cost of a failed call is unknown, and a retry is paid for again.
      budget.settle(reserved.value, null);
      if (retries >= MAX_RETRIES || !RETRYABLE.has(completed.error.kind)) return completed.error;
      retries += 1;
      reserved = budget.reserve(estimate);
      if (!reserved.ok) return completed.error;
      await sleep(500 + Math.floor(Math.random() * 500));
    }
  }

  /** Returns what is wrong with the answer, or null when it was accepted. */
  function submit(raw: unknown): string | null {
    const checked = checkVerdict(raw, ids, book);
    if (!checked.ok) return checked.error.message;
    if (!verdicts.has(checked.value.candidateId)) verdicts.set(checked.value.candidateId, checked.value);
    return null;
  }

  while (steps < maxSteps && verdicts.size < ids.size && shapeErrors < 2) {
    steps += 1;
    const lastStep = steps === maxSteps || dispatcher.used >= MAX_TOOL_CALLS;
    const answer = await call(buildDraft(provider, modelId, `${sessionId}-${steps}`, [...messages], lastStep));
    if ('kind' in answer) {
      failure = answer;
      break;
    }
    if (answer.stopReason === 'refused' || answer.stopReason === 'length' || answer.stopReason === 'error') break;

    const calls: readonly ToolCall[] = answer.toolCalls.slice(0, MAX_CALLS_PER_ANSWER);
    if (calls.length === 0) {
      const problem = submit(answer.outputJson);
      if (problem === null) continue;
      shapeErrors += 1;
      messages.push({ role: 'user', text: `That answer was not accepted: ${problem}. Send one valid verdict.` });
      continue;
    }

    messages.push({ role: 'assistant', text: '', toolCalls: calls });
    let badShape = false;
    for (const each of calls) {
      let text: string;
      if (each.name === SUBMIT_VERDICT.name) {
        const problem = submit(each.input);
        badShape ||= problem !== null;
        text = problem === null ? 'accepted' : `not accepted: ${problem}`;
      } else {
        text = wrapData(boundary, await dispatcher.dispatch(each, lastStep));
      }
      messages.push({ role: 'tool', toolCallId: each.id, text });
    }
    if (badShape) shapeErrors += 1;
  }

  const outcomes = items.map(({ candidate }): CandidateOutcome => {
    const id = candidate.candidate_id;
    const checked = verdicts.get(id);
    if (checked !== undefined) return { candidateId: id, verdict: checked.verdict, reason: checked.reason, checked };
    if (failure !== null) return notVerified(id, failure.message);
    return { candidateId: id, verdict: 'uncertain', reason: 'The model gave no usable verdict.', checked: null };
  });
  return { outcomes, steps, toolCalls: dispatcher.used, failure };
}
