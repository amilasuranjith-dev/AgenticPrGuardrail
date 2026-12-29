import { err, ok, type Result } from '../../domain/result.js';
import { isRecord, type GitHubClient, type GitHubError } from './client.js';

/** False when a newer commit was pushed, so results for `headSha` are out of date. */
export async function isNewestHead(
  client: GitHubClient,
  pullNumber: number,
  headSha: string,
): Promise<Result<boolean, GitHubError>> {
  const answer = await client.send('GET /repos/{owner}/{repo}/pulls/{pull_number}', { pull_number: pullNumber });
  if (!answer.ok) return answer;
  const head = isRecord(answer.value) ? answer.value['head'] : undefined;
  if (!isRecord(head) || typeof head['sha'] !== 'string') {
    return err({ status: null, message: 'GitHub sent no head commit for the pull request' });
  }
  return ok(head['sha'] === headSha);
}
