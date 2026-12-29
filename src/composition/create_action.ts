/** Wires the GitHub adapter for the action: what is read from the base, and what is published. */
import { publishCheckRun } from '../adapters/github/check_run.js';
import { createGitHubClient, type GitHubClient } from '../adapters/github/client.js';
import { readBaseFiles } from '../adapters/github/policy_source.js';
import { isNewestHead } from '../adapters/github/pull_request.js';
import { BOT_LOGIN, listReviewComments, publishComments } from '../adapters/github/review_comments.js';
import { readPolicyDocument } from '../adapters/policy_file/yaml_reader.js';
import { renderFixedBody, renderInlineBody, renderSummary } from '../adapters/reporters/markdown.js';
import { POLICY_FILE } from '../core/policy/defaults.js';
import { formatPolicyError, resolvePolicy } from '../core/policy/resolve_policy.js';
import { MAX_SUPPRESSION_BYTES, parseSuppressions, SUPPRESSION_FILE } from '../core/policy/suppressions.js';
import { RULES } from '../core/rules/registry.js';
import { planComments } from '../domain/comment_plan.js';
import { applyPublishingGate } from '../domain/publishing_gate.js';
import { err, ok, type Result } from '../domain/result.js';
import type { Policy } from '../domain/types.js';
import { TOOL_VERSION } from '../domain/version.js';
import type { RunReport } from '../ports/reporter.js';
import type { ReviewOptions } from './create_review.js';
import { GITHUB_API_URL, pinnedGitHubHttp, type HttpFunction } from './github_http.js';

export { GITHUB_API_URL, type HttpFunction };
export { renderSummary };
export type { GitHubClient };

const MAX_POLICY_BYTES = 256 * 1024;

export interface ActionError {
  readonly message: string;
}

export interface GitHubOptions {
  readonly token: string;
  readonly apiUrl: string;
  /** `owner/name` */
  readonly repository: string;
  /** For tests with a fake GitHub. It is still limited to the host of `apiUrl`. */
  readonly http?: HttpFunction;
}

export function createActionGitHub(options: GitHubOptions): GitHubClient {
  return createGitHubClient({
    token: options.token,
    baseUrl: options.apiUrl,
    repository: options.repository,
    transport: { fetch: pinnedGitHubHttp(options.apiUrl, options.http) },
  });
}

export type BaseTrust = NonNullable<ReviewOptions['trusted']>;

/**
 * Policy and suppressions as they are at the base commit. Any problem is an error: nothing here
 * ever falls back to what the pull request says.
 */
export async function loadBaseTrust(
  client: GitHubClient,
  baseSha: string,
  strict: boolean,
): Promise<Result<BaseTrust, ActionError>> {
  const files = await readBaseFiles(client, baseSha, [
    { path: POLICY_FILE, maxBytes: MAX_POLICY_BYTES },
    { path: SUPPRESSION_FILE, maxBytes: MAX_SUPPRESSION_BYTES },
  ]);
  if (!files.ok) return err({ message: `cannot read the base commit: ${files.error.message}` });
  const [policyText = null, suppressionText = null] = files.value;

  let document: Parameters<typeof resolvePolicy>[0] = null;
  if (policyText !== null) {
    const read = readPolicyDocument(policyText);
    if (!read.ok) {
      const where = read.error.line === null ? POLICY_FILE : `${POLICY_FILE}:${read.error.line}`;
      return err({ message: `${where}: ${read.error.message}` });
    }
    document = read.value;
  }
  const resolved = resolvePolicy(document, { knownRuleIds: [...RULES.keys()] });
  if (!resolved.ok) return err({ message: resolved.error.map(formatPolicyError).join('\n') });

  const suppressions = suppressionText === null ? ok([]) : parseSuppressions(suppressionText);
  if (!suppressions.ok) return err({ message: suppressions.error.message });

  const { policy } = resolved.value;
  return ok({
    policy: strict
      ? { ...resolved.value, policy: { ...policy, review: { ...policy.review, strict: true } } }
      : resolved.value,
    suppressions: suppressions.value,
  });
}

export interface PublishTarget {
  readonly pullNumber: number;
  readonly headSha: string;
}

export type Published = 'published' | 'superseded';

export interface Outcome {
  readonly report: RunReport;
  readonly policy: Policy;
  readonly exitCode: 0 | 1 | 2;
}

function titleFor({ report, exitCode }: Outcome): string {
  if (exitCode === 2) return 'Guardrail could not finish';
  if (exitCode === 0) return 'No blocking findings';
  const blocking = report.findings.filter((finding) => finding.disposition === 'blocking').length;
  return `${blocking} blocking finding(s)`;
}

/** Publishes the check run and then the inline comments, only while `headSha` is the newest commit. */
export async function publishResults(
  client: GitHubClient,
  target: PublishTarget,
  outcome: Outcome,
): Promise<Result<Published, ActionError>> {
  const { report, policy } = outcome;
  const newest = () => isNewestHead(client, target.pullNumber, target.headSha);

  const first = await newest();
  if (!first.ok) return err({ message: first.error.message });
  if (!first.value) return ok('superseded');

  const checked = await publishCheckRun(client, {
    headSha: target.headSha,
    conclusion: outcome.exitCode === 0 ? 'success' : 'failure',
    title: titleFor(outcome),
    summary: renderSummary(report),
    findings: report.findings,
  });
  if (!checked.ok) return err({ message: checked.error.message });

  const existing = await listReviewComments(client, target.pullNumber);
  if (!existing.ok) return err({ message: existing.error.message });
  const inline = applyPublishingGate(report.findings, {
    ...(policy.confidence === undefined ? {} : { thresholds: policy.confidence }),
    strict: policy.review?.strict === true,
    modeOf: (ruleId) => policy.rules?.[ruleId]?.mode ?? RULES.get(ruleId)?.default_mode,
  }).inline;
  const plan = planComments(existing.value, report.findings, {
    botLogin: BOT_LOGIN,
    inline: new Set(inline.map((finding) => finding.fingerprint)),
    previousFingerprints: new Map(Object.entries(report.previousFingerprints ?? {})),
    complete: report.degraded.length === 0 && report.failed !== true,
    uncheckedPaths: new Set(report.skipped.map((file) => file.path)),
  });

  const still = await newest();
  if (!still.ok) return err({ message: still.error.message });
  if (!still.value) return ok('superseded');
  const commented = await publishComments(client, target, plan, {
    inline: (finding) => renderInlineBody(finding, TOOL_VERSION),
    fixed: (fingerprint) => renderFixedBody(fingerprint, target.headSha, TOOL_VERSION),
  });
  return commented.ok ? ok('published') : err({ message: commented.error.message });
}

/** A check run that says the run failed, for when there are no results to show. */
export async function publishFailure(
  client: GitHubClient,
  target: PublishTarget,
): Promise<Result<Published, ActionError>> {
  const newest = await isNewestHead(client, target.pullNumber, target.headSha);
  if (!newest.ok) return err({ message: newest.error.message });
  if (!newest.value) return ok('superseded');
  const checked = await publishCheckRun(client, {
    headSha: target.headSha,
    conclusion: 'failure',
    title: 'Guardrail could not finish',
    // The reason is in the job log. It can quote repository text, so it is not repeated here.
    summary: 'Guardrail could not finish. The log of the job says why.',
    findings: [],
  });
  return checked.ok ? ok('published') : err({ message: checked.error.message });
}
