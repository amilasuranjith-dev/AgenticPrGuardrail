/**
 * A thin wrapper over Octokit. The function that does the HTTP work is built in `src/composition`
 * and handed in through `transport`, so this folder cannot reach the network on its own.
 * `@octokit/core` has no retry or throttle plugin, so nothing is sent twice.
 */
import { Octokit } from '@octokit/core';
import { err, ok, type Result } from '../../domain/result.js';

export interface GitHubError {
  /** Null when no answer came back. */
  readonly status: number | null;
  readonly message: string;
}

export type GitHubParameters = Readonly<Record<string, unknown>>;

export interface GitHubClient {
  /** `{owner}` and `{repo}` in the route are filled in. */
  send(route: string, parameters?: GitHubParameters): Promise<Result<unknown, GitHubError>>;
  /** Every item of a list. A list too long to read completely is an error. */
  list(route: string, parameters?: GitHubParameters, key?: string): Promise<Result<readonly unknown[], GitHubError>>;
}

export interface GitHubClientOptions {
  readonly token: string;
  readonly baseUrl: string;
  /** `owner/name` */
  readonly repository: string;
  /** The `request` option of Octokit. */
  readonly transport: Record<string, unknown>;
}

const PAGE_SIZE = 100;
const MAX_PAGES = 30;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function createGitHubClient(options: GitHubClientOptions): GitHubClient {
  const [owner = '', repo = ''] = options.repository.split('/');
  const quiet = (): void => {};
  const octokit = new Octokit({
    auth: options.token,
    baseUrl: options.baseUrl,
    request: options.transport,
    userAgent: 'agentic-pr-guardrail',
    log: { debug: quiet, info: quiet, warn: quiet, error: quiet },
  });

  const send: GitHubClient['send'] = async (route, parameters = {}) => {
    try {
      const response = await octokit.request(route, { owner, repo, ...parameters });
      return ok(response.data as unknown);
    } catch (error) {
      const status = isRecord(error) && typeof error['status'] === 'number' ? error['status'] : null;
      // The message of the error can quote the answer of the server, so it is not passed on.
      return err({ status, message: `GitHub refused "${route}" (status ${status ?? 'unknown'})` });
    }
  };

  return {
    send,
    async list(route, parameters = {}, key) {
      const items: unknown[] = [];
      for (let page = 1; page <= MAX_PAGES; page++) {
        const answer = await send(route, { ...parameters, per_page: PAGE_SIZE, page });
        if (!answer.ok) return answer;
        const value = key === undefined ? answer.value : isRecord(answer.value) ? answer.value[key] : undefined;
        if (!Array.isArray(value)) return err({ status: null, message: `GitHub sent no list for "${route}"` });
        items.push(...(value as unknown[]));
        if (value.length < PAGE_SIZE) return ok(items);
      }
      return err({ status: null, message: `the list from "${route}" is too long` });
    },
  };
}
