/** One run of the action. It returns the exit code: 0 clean, 1 blocking findings, 2 error. */
import { randomUUID } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import {
  createActionGitHub,
  GITHUB_API_URL,
  loadBaseTrust,
  publishFailure,
  publishResults,
  renderSummary,
  type GitHubClient,
  type HttpFunction,
} from '../composition/create_action.js';
import { createReporter } from '../composition/create_reporter.js';
import { createReview, type ReviewOptions } from '../composition/create_review.js';
import { guardEvent } from './event_guard.js';
import { readInputs } from './inputs.js';
import { classifyTrust, FORK_NOTE } from './trust_level.js';

export interface ActionContext {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly write: (text: string) => void;
  readonly writeError: (message: string) => void;
  /** For tests with a fake GitHub. It is still limited to the host of the API address. */
  readonly http?: HttpFunction;
  /** For tests with a fake model server. */
  readonly baseUrls?: ReviewOptions['baseUrls'];
}

const OK = 0;
const BLOCKING = 1;
const ERROR = 2;

export async function runAction(context: ActionContext): Promise<number> {
  const { env } = context;
  // Text from the repository must not be read by the runner as a workflow command.
  const say = (message: string): void =>
    context.writeError(`guardrail: ${message.replace(/^(\s*)::/gm, '$1: :')}`);
  const stop = (message: string): number => {
    say(message);
    return ERROR;
  };

  // Nothing else is read before this.
  const guarded = guardEvent(
    { eventName: env['GITHUB_EVENT_NAME'], eventPath: env['GITHUB_EVENT_PATH'] },
    (path) => readFileSync(path, 'utf8'),
  );
  if (!guarded.ok) return stop(guarded.error.message);
  const event = guarded.value;

  const inputs = readInputs(env);
  if (!inputs.ok) return stop(inputs.error.message);
  const { format, sarifOutput, maxCostMicroUsd, provider, model, strict, token } = inputs.value;

  const repository = env['GITHUB_REPOSITORY'];
  if (repository === undefined || repository.split('/').length !== 2) return stop('GITHUB_REPOSITORY is not set.');
  const trusted = classifyTrust(event, repository) === 'trusted';

  let github: GitHubClient;
  try {
    github = createActionGitHub({
      token,
      apiUrl: env['GITHUB_API_URL'] || GITHUB_API_URL,
      repository,
      ...(context.http === undefined ? {} : { http: context.http }),
    });
  } catch {
    return stop('GITHUB_API_URL is not a valid https address.');
  }
  const target = { pullNumber: event.number, headSha: event.headSha };

  /** Ends a run that has no results, and says so on the pull request when that is allowed. */
  const giveUp = async (message: string): Promise<number> => {
    say(message);
    if (trusted) {
      const published = await publishFailure(github, target);
      if (!published.ok) say(`cannot publish to GitHub: ${published.error.message}`);
    }
    return ERROR;
  };

  const base = await loadBaseTrust(github, event.baseSha, strict);
  if (!base.ok) return giveUp(base.error.message);

  const cwd = env['GITHUB_WORKSPACE'] || process.cwd();
  const review = createReview({
    cwd,
    format,
    write: context.write,
    trusted: base.value,
    allowModel: trusted,
    env,
    warn: say,
    ...(provider === undefined ? {} : { provider }),
    ...(model === undefined ? {} : { model }),
    ...(context.baseUrls === undefined ? {} : { baseUrls: context.baseUrls }),
  });
  const result = await review.run({
    change: { source: 'range', baseRef: event.baseSha, headRef: event.headSha },
    ...(maxCostMicroUsd === undefined ? {} : { maxCostMicroUsd }),
  });
  if (!result.ok) {
    return giveUp(`${result.error.message}\nCheck that actions/checkout runs with "fetch-depth: 0".`);
  }
  const report = trusted
    ? result.value.report
    : { ...result.value.report, notes: [...result.value.report.notes, FORK_NOTE] };

  const blocking = report.findings.some((finding) => finding.disposition === 'blocking');
  let exitCode: 0 | 1 | 2 = blocking ? BLOCKING : report.failed === true ? ERROR : OK;

  const pause = format === 'terminal' ? randomUUID() : null;
  if (pause !== null) context.write(`::stop-commands::${pause}\n`);
  const written = await review.reporter.report(report);
  if (pause !== null) context.write(`::${pause}::\n`);

  const sarif =
    sarifOutput === undefined
      ? written
      : await createReporter({ cwd, format: 'sarif', write: context.write, output: sarifOutput }).report(report);
  for (const outcome of [written, sarif]) {
    if (outcome.ok) continue;
    say(outcome.error.message);
    exitCode = blocking ? BLOCKING : ERROR;
  }

  const jobSummary = env['GITHUB_STEP_SUMMARY'];
  if (jobSummary !== undefined && jobSummary !== '') {
    try {
      appendFileSync(jobSummary, `${renderSummary(report)}\n`);
    } catch {
      say('cannot write the job summary.');
    }
  }

  // A fork gets the log, the job summary, and the exit code, and nothing is written to GitHub.
  if (!trusted) return exitCode;

  const published = await publishResults(github, target, { report, policy: base.value.policy.policy, exitCode });
  if (!published.ok) {
    say(`cannot publish to GitHub: ${published.error.message}`);
    return blocking ? BLOCKING : ERROR;
  }
  if (published.value === 'superseded') say('superseded: a newer commit was pushed, so nothing more was published.');
  return exitCode;
}
