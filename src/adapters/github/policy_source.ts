/** Reads files as they are at the base commit of a pull request. It never looks at the head. */
import { err, ok, type Result } from '../../domain/result.js';
import { isRecord, type GitHubClient, type GitHubError } from './client.js';

export interface BaseFileRequest {
  readonly path: string;
  readonly maxBytes: number;
}

const SHA = /^[0-9a-f]{40,64}$/;

/**
 * The text of each file, or null for a file that is not there. GitHub also answers 404 when it
 * cannot see the commit, so the commit is checked first: only then does 404 mean "no such file".
 */
export async function readBaseFiles(
  client: GitHubClient,
  baseSha: string,
  files: readonly BaseFileRequest[],
): Promise<Result<readonly (string | null)[], GitHubError>> {
  if (!SHA.test(baseSha)) return err({ status: null, message: 'the base commit hash is not valid' });
  const commit = await client.send('GET /repos/{owner}/{repo}/git/commits/{commit_sha}', { commit_sha: baseSha });
  if (!commit.ok) return commit;

  const texts: (string | null)[] = [];
  for (const file of files) {
    const answer = await client.send('GET /repos/{owner}/{repo}/contents/{path}', {
      path: file.path,
      ref: baseSha,
    });
    if (!answer.ok) {
      if (answer.error.status !== 404) return answer;
      texts.push(null);
      continue;
    }
    const value = answer.value;
    const unusable = (why: string) => err({ status: null, message: `${file.path} at the base commit ${why}` });
    if (!isRecord(value) || value['type'] !== 'file') return unusable('is not a file');
    if (typeof value['size'] !== 'number' || value['size'] > file.maxBytes) return unusable('is too large');
    if (value['encoding'] !== 'base64' || typeof value['content'] !== 'string') return unusable('cannot be decoded');
    texts.push(Buffer.from(value['content'], 'base64').toString('utf8'));
  }
  return ok(texts);
}
