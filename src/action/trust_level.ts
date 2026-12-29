/** A pull request from a fork is code from a stranger. */
import type { PullRequestEvent } from './event_guard.js';

export type TrustLevel = 'trusted' | 'fork';

export const FORK_NOTE =
  'This pull request comes from a fork, so only the checks that need no model ran. Nothing was sent to a model, ' +
  'no comment or check run was written, and nothing was cached.';

/** Anything that is not clearly this repository counts as a fork, such as a deleted one. */
export function classifyTrust(event: PullRequestEvent, repository: string): TrustLevel {
  const head = event.headRepository;
  return head !== null && head.toLowerCase() === repository.toLowerCase() ? 'trusted' : 'fork';
}
