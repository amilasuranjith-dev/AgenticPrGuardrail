/** One check run for each head commit. A second run of the same commit updates it. */
import { escapeInline } from '../../domain/markdown.js';
import { err, ok, type Result } from '../../domain/result.js';
import type { Finding } from '../../domain/types.js';
import { isRecord, type GitHubClient, type GitHubError } from './client.js';

export const CHECK_NAME = 'AgenticPrGuardrail';
/** Tells our check run apart from a job that happens to have the same name. */
export const CHECK_EXTERNAL_ID = 'agentic-pr-guardrail';
const BATCH = 50;

export interface CheckRunContent {
  readonly headSha: string;
  readonly conclusion: 'success' | 'failure';
  readonly title: string;
  /** Markdown that is already escaped. */
  readonly summary: string;
  readonly findings: readonly Finding[];
}

interface Annotation {
  readonly path: string;
  readonly start_line: number;
  readonly end_line: number;
  readonly annotation_level: 'failure' | 'warning' | 'notice';
  readonly title: string;
  readonly message: string;
}

// GitHub shows annotation text as plain text, so it is not escaped, only cut to its limits.
function annotation(finding: Finding): Annotation {
  const { location } = finding;
  return {
    path: location.path,
    start_line: location.start_line,
    end_line: Math.max(location.start_line, location.end_line),
    annotation_level:
      finding.disposition === 'blocking' ? 'failure' : finding.severity === 'info' ? 'notice' : 'warning',
    title: finding.title.slice(0, 255),
    message: `${finding.message}\n\nFix: ${finding.remediation.summary}`.slice(0, 4000),
  };
}

const key = (path: unknown, line: unknown, title: unknown): string => JSON.stringify([path, line, title]);

async function findRun(client: GitHubClient, headSha: string): Promise<Result<number | null, GitHubError>> {
  const runs = await client.list(
    'GET /repos/{owner}/{repo}/commits/{ref}/check-runs',
    { ref: headSha, check_name: CHECK_NAME, filter: 'all' },
    'check_runs',
  );
  if (!runs.ok) return runs;
  const ids = runs.value.flatMap((run) =>
    isRecord(run) && run['external_id'] === CHECK_EXTERNAL_ID && typeof run['id'] === 'number' ? [run['id']] : [],
  );
  return ok(ids.length === 0 ? null : Math.min(...ids));
}

/** GitHub only ever adds annotations to a run, so the ones it already has are not sent again. */
async function missingAnnotations(
  client: GitHubClient,
  id: number,
  wanted: readonly Annotation[],
): Promise<Result<readonly Annotation[], GitHubError>> {
  if (wanted.length === 0) return ok([]);
  const present = await client.list('GET /repos/{owner}/{repo}/check-runs/{check_run_id}/annotations', {
    check_run_id: id,
  });
  if (!present.ok) return present;
  const seen = new Set(
    present.value.flatMap((item) => (isRecord(item) ? [key(item['path'], item['start_line'], item['title'])] : [])),
  );
  return ok(wanted.filter((item) => !seen.has(key(item.path, item.start_line, item.title))));
}

export async function publishCheckRun(
  client: GitHubClient,
  content: CheckRunContent,
): Promise<Result<void, GitHubError>> {
  const found = await findRun(client, content.headSha);
  if (!found.ok) return found;

  let id = found.value;
  if (id === null) {
    const created = await client.send('POST /repos/{owner}/{repo}/check-runs', {
      name: CHECK_NAME,
      head_sha: content.headSha,
      external_id: CHECK_EXTERNAL_ID,
      status: 'in_progress',
    });
    if (!created.ok) return created;
    if (!isRecord(created.value) || typeof created.value['id'] !== 'number') {
      return err({ status: null, message: 'GitHub sent no id for the new check run' });
    }
    id = created.value['id'];
  }

  // A finding on a removed line has no line in the new file. It is in the summary.
  const wanted = content.findings
    .filter((finding) => finding.disposition !== 'suppressed' && finding.location.side === 'RIGHT')
    .map(annotation);
  const missing = await missingAnnotations(client, id, wanted);
  if (!missing.ok) return missing;

  const output = { title: escapeInline(content.title), summary: content.summary };
  let sent = 0;
  do {
    const batch = missing.value.slice(sent, sent + BATCH);
    sent += batch.length;
    const last = sent >= missing.value.length;
    const updated = await client.send('PATCH /repos/{owner}/{repo}/check-runs/{check_run_id}', {
      check_run_id: id,
      output: { ...output, annotations: batch },
      // Only the last request completes the run, so a half sent run never looks finished.
      ...(last ? { status: 'completed', conclusion: content.conclusion } : {}),
    });
    if (!updated.ok) return updated;
  } while (sent < missing.value.length);
  return ok(undefined);
}
