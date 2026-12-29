/** Reads and writes inline comments. It can only comment: it never approves or requests changes. */
import type { CommentPlan, ExistingComment } from '../../domain/comment_plan.js';
import { ok, type Result } from '../../domain/result.js';
import type { Finding } from '../../domain/types.js';
import { isRecord, type GitHubClient, type GitHubError } from './client.js';

/** The account behind the token of a workflow. Only its markers are believed. */
export const BOT_LOGIN = 'github-actions[bot]';

export async function listReviewComments(
  client: GitHubClient,
  pullNumber: number,
): Promise<Result<readonly ExistingComment[], GitHubError>> {
  const listed = await client.list('GET /repos/{owner}/{repo}/pulls/{pull_number}/comments', {
    pull_number: pullNumber,
  });
  if (!listed.ok) return listed;
  return ok(
    listed.value.flatMap((item) => {
      if (!isRecord(item) || typeof item['id'] !== 'number') return [];
      const user = isRecord(item['user']) ? item['user'] : {};
      return [
        {
          id: item['id'],
          body: typeof item['body'] === 'string' ? item['body'] : '',
          path: typeof item['path'] === 'string' ? item['path'] : '',
          authorLogin: typeof user['login'] === 'string' ? user['login'] : '',
          authorType: typeof user['type'] === 'string' ? user['type'] : '',
        },
      ];
    }),
  );
}

export interface CommentRenderer {
  inline(finding: Finding): string;
  fixed(fingerprint: string): string;
}

export async function publishComments(
  client: GitHubClient,
  target: { readonly pullNumber: number; readonly headSha: string },
  plan: CommentPlan,
  render: CommentRenderer,
): Promise<Result<void, GitHubError>> {
  const edits = [
    ...plan.update.map(({ id, finding }) => ({ id, body: render.inline(finding) })),
    ...plan.close.map(({ id, fingerprint }) => ({ id, body: render.fixed(fingerprint) })),
  ];
  for (const { id, body } of edits) {
    const edited = await client.send('PATCH /repos/{owner}/{repo}/pulls/comments/{comment_id}', {
      comment_id: id,
      body,
    });
    if (!edited.ok) return edited;
  }

  if (plan.create.length === 0) return ok(undefined);
  // All new comments go in one request, so they appear together or not at all.
  const created = await client.send('POST /repos/{owner}/{repo}/pulls/{pull_number}/reviews', {
    pull_number: target.pullNumber,
    commit_id: target.headSha,
    event: 'COMMENT',
    body: `AgenticPrGuardrail added ${plan.create.length} comment(s).`,
    comments: plan.create.map((finding) => ({
      path: finding.location.path,
      line: finding.location.start_line,
      side: finding.location.side,
      body: render.inline(finding),
    })),
  });
  return created.ok ? ok(undefined) : created;
}
