/**
 * The first thing the action does. `pull_request_target` runs with the secrets of the base
 * repository, so it is refused before any file, policy, or key is read. No input turns this off.
 */
import { err, ok, type Result } from '../domain/result.js';

export interface EventEnvironment {
  readonly eventName: string | undefined;
  readonly eventPath: string | undefined;
}

export interface PullRequestEvent {
  readonly number: number;
  /** The tip of the pull request, not the merge commit that GitHub checks out. */
  readonly headSha: string;
  readonly baseSha: string;
  /** `owner/name`, or null when the fork was deleted. */
  readonly headRepository: string | null;
}

export interface EventError {
  readonly message: string;
}

const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

export function guardEvent(
  environment: EventEnvironment,
  readFile: (path: string) => string,
): Result<PullRequestEvent, EventError> {
  const fail = (message: string): Result<never, EventError> => err({ message });
  const { eventName, eventPath } = environment;

  if (eventName === 'pull_request_target') {
    return fail(
      'AgenticPrGuardrail does not run on "pull_request_target": it would give a pull request access to secrets. Use "on: pull_request".',
    );
  }
  if (eventName !== 'pull_request') {
    return fail(`AgenticPrGuardrail runs only on "pull_request" events, not on "${eventName ?? 'none'}".`);
  }
  if (eventPath === undefined || eventPath === '') return fail('GITHUB_EVENT_PATH is not set.');

  let payload: unknown;
  try {
    payload = JSON.parse(readFile(eventPath));
  } catch {
    return fail('The event file is missing or is not valid JSON.');
  }

  const pull = record(record(payload)['pull_request']);
  const number = pull['number'];
  const head = record(pull['head']);
  const headSha = head['sha'];
  const baseSha = record(pull['base'])['sha'];
  const fullName = record(head['repo'])['full_name'];

  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1) {
    return fail('The event has no pull request number.');
  }
  if (typeof headSha !== 'string' || !SHA.test(headSha) || typeof baseSha !== 'string' || !SHA.test(baseSha)) {
    return fail('The event has no valid head and base commit.');
  }
  if (typeof fullName === 'string' && !REPOSITORY.test(fullName)) {
    return fail('The event has a head repository name that is not valid.');
  }
  return ok({ number, headSha, baseSha, headRepository: typeof fullName === 'string' ? fullName : null });
}
