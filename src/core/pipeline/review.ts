import { calibrate, confidenceBand } from '../../domain/calibration.js';
import { computeFingerprint, findingId, renameAwareFingerprinter, type Fingerprinter } from '../../domain/fingerprint.js';
import { matchesAny } from '../../domain/glob.js';
import { usdToMicro, type ModelPrice } from '../../domain/money.js';
import { err, ok, type Result } from '../../domain/result.js';
import type { Candidate, Finding, MicroUsd, Policy, Suppression } from '../../domain/types.js';
import type { ChangedLines as AnalyzerLines } from '../../ports/analyzer.js';
import type { CacheStore } from '../../ports/cache_store.js';
import type { ChangeRequest, GitSource } from '../../ports/git_source.js';
import type { FileSummary } from '../../ports/language_adapter.js';
import type { LLMProvider } from '../../ports/llm_provider.js';
import type { Redactor } from '../../ports/redactor.js';
import type { RunReport } from '../../ports/reporter.js';
import { missingControlAnalyzer } from '../analyzers/missing_control_analyzer.js';
import { SINK_ANALYZER_VERSION, sinkAnalyzer } from '../analyzers/sink_analyzer.js';
import { AnchorBook, buildPack, type PackMaterial } from '../context/pack_builder.js';
import { readRedacted, type RepoView } from '../context/tools.js';
import { parseDiff, type DiffFile } from '../diff/diff_parser.js';
import { DEFAULT_MAX_BYTES } from '../diff/file_classifier.js';
import type { EgressApprover } from '../egress/gate.js';
import { BudgetController } from '../review/budget_controller.js';
import { buildUserMessage, newBoundary, PROMPT_VERSION } from '../review/prompt.js';
import { groupCandidates, MAX_CANDIDATES_PER_SESSION, MAX_SESSIONS, runReview } from '../review/scheduler.js';
import { buildDraft, notVerified, type CandidateOutcome } from '../review/session.js';
import { readVerdict, verdictCacheKey, writeVerdict } from '../review/verdict_cache.js';
import { RULES } from '../rules/registry.js';
import { finalizeFindings } from './finalize.js';
import { loadPolicy, loadSuppressions, runScan,type ScanDependencies, type ScanError } from './scan.js';

const MAX_CONTEXT_FILES = 300;
const MAX_CHANGED_FILES = 200;

export interface ReviewModel {
  readonly provider: LLMProvider;
  readonly gate: EgressApprover;
  /** An error stops every model call, but a preview still works. */
  readonly price: Result<ModelPrice, { readonly message: string }>;
  readonly modelId: string;
  readonly modelAlias: string;
}

/** Returns null when no provider is set. */
export type ConnectModel = (
  policy: Policy,
  runId: string,
) => Result<ReviewModel | null, { readonly message: string }>;

export interface ReviewDependencies extends ScanDependencies {
  readonly redactor: Redactor;
  readonly connectModel: ConnectModel;
  /** Left out when caching is off. */
  readonly cache?: { readonly store: CacheStore; readonly repoId: string };
}

export interface ReviewRequest {
  readonly change: ChangeRequest;
  readonly maxCostMicroUsd?: MicroUsd;
  /** Build and show the requests, and send nothing. */
  readonly previewEgress?: boolean;
}

export interface EgressPreview {
  readonly url: string;
  readonly bytes: number;
  /** The exact redacted request body. */
  readonly payload: string;
}

export interface ReviewResult {
  readonly report: RunReport;
  readonly previews: readonly EgressPreview[];
  readonly costMicroUsd: MicroUsd;
}

interface Material {
  readonly view: RepoView;
  readonly pack: PackMaterial;
  readonly changed: ReadonlyMap<string, ReadonlySet<number>>;
  readonly candidates: readonly Candidate[];
  /** Candidates that more than one analyzer found. */
  readonly corroborated: ReadonlySet<string>;
}

interface Stage {
  readonly outcomes: ReadonlyMap<string, CandidateOutcome>;
  readonly previews: readonly EgressPreview[];
  readonly notes: readonly string[];
  readonly degraded: readonly string[];
  readonly costMicroUsd: MicroUsd;
  readonly modelUsed: boolean;
  readonly modelAlias: string | null;
}

const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

async function readAt(git: GitSource, sha: string, path: string): Promise<string | null> {
  const size = await git.fileSize(sha, path);
  if (!size.ok || size.value > DEFAULT_MAX_BYTES) return null;
  const content = await git.readFile(sha, path);
  return content.ok ? decode(content.value) : null;
}

function analyzerLines(file: DiffFile): AnalyzerLines {
  const added: number[] = [];
  const removed: number[] = [];
  for (const line of file.hunks.flatMap((hunk) => hunk.lines)) {
    if (line.kind === 'added' && line.newLine !== null) added.push(line.newLine);
    if (line.kind === 'removed' && line.oldLine !== null) removed.push(line.oldLine);
  }
  return { added, removed };
}

/**
 * Parses redacted text only, so no candidate, pack, or tool result can carry a secret.
 * Files in `never_send_paths` are never read here.
 */
async function collectMaterial(
  dependencies: ReviewDependencies,
  files: readonly DiffFile[],
  shas: { readonly baseSha: string; readonly headSha: string },
  policy: Policy,
  neverSend: readonly string[],
): Promise<Result<Material, ScanError>> {
  const { git, parser, redactor } = dependencies;
  const { baseSha, headSha } = shas;

  const listed = await git.listFiles(headSha);
  if (!listed.ok) return err({ message: listed.error.message });
  const linked = await git.listSymlinks(headSha);
  if (!linked.ok) return err({ message: linked.error.message });

  const summaries = new Map<string, FileSummary>();
  const texts = new Map<string, string>();
  const guardNames = [...(policy.guards?.authentication ?? []), ...(policy.guards?.authorization ?? [])];
  const cache = new Map<string, Promise<string | null>>();
  const view: RepoView = {
    commitSha: headSha,
    paths: new Set(listed.value),
    symlinks: new Set(linked.value),
    neverSend,
    summaries,
    guardNames,
    read(path) {
      let pending = cache.get(path);
      if (pending === undefined) {
        pending = readAt(git, headSha, path);
        cache.set(path, pending);
      }
      return pending;
    },
  };

  const summarize = async (path: string, text: string): Promise<FileSummary | null> => {
    const parsed = await parser.summarize({ path, text });
    return parsed.ok ? parsed.value : null;
  };
  const load = async (path: string): Promise<FileSummary | null> => {
    if (!parser.supports(path) || matchesAny(policy.review?.ignore_paths, path)) return null;
    const text = await readRedacted(view, redactor, path);
    if (!text.ok) return null;
    const summary = await summarize(path, text.value);
    if (summary !== null) {
      summaries.set(path, summary);
      texts.set(path, text.value);
    }
    return summary;
  };

  const changedLines = new Map<string, AnalyzerLines>();
  const head: FileSummary[] = [];
  const previous: FileSummary[] = [];
  const changedPaths = new Set(files.map((file) => file.path));
  for (const file of files.slice(0, MAX_CHANGED_FILES)) {
    if (file.submodule || file.status === 'deleted' || file.status === 'mode_changed') continue;
    const after = await load(file.path);
    if (after === null) continue;
    head.push(after);
    changedLines.set(file.path, analyzerLines(file));
    const oldPath = file.previousPath ?? file.path;
    if (file.status === 'added' || matchesAny(neverSend, oldPath)) continue;
    const old = await readAt(git, baseSha, oldPath);
    const redacted = old === null ? null : redactor.redact({ text: old.replaceAll('\r\n', '\n'), origin: oldPath });
    if (redacted?.ok !== true) continue;
    const before = await summarize(file.path, redacted.value.text);
    if (before !== null) previous.push(before);
  }

  // Unchanged files give callers, guards, and root middleware.
  const context: FileSummary[] = [];
  if (head.length > 0) {
    const others = listed.value.filter((path) => !changedPaths.has(path) && parser.supports(path)).sort();
    for (const path of others.slice(0, MAX_CONTEXT_FILES)) {
      const summary = await load(path);
      if (summary !== null) context.push(summary);
    }
  }

  const input = { files: head, changedLines, policy, previousFiles: previous, contextFiles: context };
  const signal = new AbortController().signal;
  const bySink = (await sinkAnalyzer.analyze(input, signal)).candidates;
  const byControl = (await missingControlAnalyzer.analyze(input, signal)).candidates;
  const sinkIds = new Set(bySink.map((candidate) => candidate.candidate_id));
  const corroborated = new Set(byControl.map((candidate) => candidate.candidate_id).filter((id) => sinkIds.has(id)));
  const found = [...bySink, ...byControl];
  const candidates = [...new Map(found.map((candidate) => [candidate.candidate_id, candidate])).values()].sort(
    (a, b) => b.rank_score - a.rank_score,
  );

  return ok({
    view,
    pack: { commitSha: headSha, files: texts, summaries, guardNames },
    changed: new Map([...changedLines].map(([path, lines]) => [path, new Set(lines.added)])),
    candidates,
    corroborated,
  });
}

const ownPack = (candidate: Candidate, material: Material) =>
  buildPack(candidate, material.pack, new AnchorBook(material.changed));

/** Shows the first request of each session, exactly as it would be sent. */
function preview(model: ReviewModel, material: Material, maxSessions: number): Pick<Stage, 'previews' | 'degraded'> {
  const size = model.provider.describe().supportsTools ? MAX_CANDIDATES_PER_SESSION : 1;
  const groups = groupCandidates(material.candidates, size).slice(0, Math.min(MAX_SESSIONS, maxSessions));
  const previews: EgressPreview[] = [];
  const degraded: string[] = [];
  groups.forEach((group, index) => {
    const book = new AnchorBook(material.changed);
    const items = group.map((candidate) => ({ candidate, pack: buildPack(candidate, material.pack, book) }));
    const message = { role: 'user' as const, text: buildUserMessage(items, newBoundary()) };
    const draft = buildDraft(model.provider, model.modelId, `preview-${index + 1}`, [message], false);
    const prepared = model.provider.prepare(draft);
    if (!prepared.ok) {
      degraded.push(`A request could not be built: ${prepared.error.message}`);
      return;
    }
    // A payload the gate refuses is not shown, because it may hold a secret.
    const approved = model.gate.approve(prepared.value);
    if (!approved.ok) {
      degraded.push(`egress_refused: ${approved.error.message}`);
      return;
    }
    const { url, body } = prepared.value;
    previews.push({ url, bytes: body.byteLength, payload: decode(body) });
  });
  return { previews, degraded };
}

const skipped = (candidates: readonly Candidate[], reason: string): ReadonlyMap<string, CandidateOutcome> =>
  new Map(candidates.map(({ candidate_id }) => [candidate_id, notVerified(candidate_id, reason)]));

async function askModel(
  dependencies: ReviewDependencies,
  request: ReviewRequest,
  policy: Policy,
  runId: string,
  material: Material,
  at: { readonly headSha: string; readonly policyHash: string },
): Promise<Stage> {
  const { candidates } = material;
  const idle = { previews: [], notes: [], degraded: [], costMicroUsd: 0, modelUsed: false, modelAlias: null };
  const unavailable = (reason: string): Stage => ({
    ...idle,
    outcomes: skipped(candidates, reason),
    degraded: [reason],
  });

  const connected = dependencies.connectModel(policy, runId);
  if (!connected.ok) return unavailable(connected.error.message);
  const model = connected.value;
  if (model === null) {
    return {
      ...idle,
      outcomes: skipped(candidates, 'No model is set.'),
      notes: ['Deterministic mode: no provider is set, so nothing is sent.'],
    };
  }
  if (candidates.length === 0) {
    return { ...idle, outcomes: new Map(), notes: ['There was nothing to ask a model.'] };
  }

  const maxSessions = policy.budget?.max_sessions ?? MAX_SESSIONS;
  if (request.previewEgress === true) {
    return {
      ...idle,
      ...preview(model, material, maxSessions),
      outcomes: skipped(candidates, 'This was a preview.'),
      notes: ['Preview only: 0 bytes were sent.'],
    };
  }

  const { cache } = dependencies;
  const keys = new Map<string, { readonly repoId: string; readonly cacheKey: string }>();
  const reused = new Map<string, CandidateOutcome>();
  if (cache !== undefined) {
    for (const candidate of candidates) {
      const key = {
        repoId: cache.repoId,
        cacheKey: verdictCacheKey({
          candidate,
          pack: ownPack(candidate, material),
          provider: model.provider.describe().name,
          modelId: model.modelId,
          promptVersion: PROMPT_VERSION,
          ruleVersion: RULES.get(candidate.rule_id)?.prior_version ?? '',
          analyzerVersion: SINK_ANALYZER_VERSION,
          policyHash: at.policyHash,
        }),
      };
      keys.set(candidate.candidate_id, key);
      const hit = await readVerdict(cache.store, key, candidate.candidate_id, at.headSha);
      if (hit !== null) reused.set(candidate.candidate_id, hit);
    }
  }
  const open = candidates.filter((candidate) => !reused.has(candidate.candidate_id));
  const reuseNotes = reused.size === 0 ? [] : [`${reused.size} verdict(s) came from the cache.`];
  const reusedAlias = reused.size === 0 ? null : model.modelAlias;
  if (open.length === 0) return { ...idle, outcomes: reused, notes: reuseNotes, modelAlias: reusedAlias };
  const stopped = (reason: string): Stage => ({
    ...idle,
    outcomes: new Map([...skipped(open, reason), ...reused]),
    notes: reuseNotes,
    degraded: [reason],
    modelAlias: reusedAlias,
  });

  if (!model.price.ok) return stopped(model.price.error.message);
  const usd = usdToMicro(policy.budget?.max_cost_usd ?? 0.15);
  if (!usd.ok) return stopped(usd.error.message);
  const budget = new BudgetController(
    {
      maxCostMicroUsd: request.maxCostMicroUsd ?? usd.value,
      maxInputTokens: policy.budget?.max_input_tokens ?? 100_000,
      maxOutputTokens: policy.budget?.max_output_tokens ?? 10_000,
    },
    model.price.value,
  );

  const signal = new AbortController().signal;
  const healthy = await model.provider.health(signal);
  if (!healthy.ok) return stopped(`The model is not available: ${healthy.error.message}`);

  let calls = 0;
  const { provider } = model;
  const counted: LLMProvider = {
    describe: () => provider.describe(),
    countTokens: (draft, abort) => provider.countTokens(draft, abort),
    prepare: (draft) => provider.prepare(draft),
    complete: (prepared, receipt, abort) => {
      calls += 1;
      return provider.complete(prepared, receipt, abort);
    },
    health: (abort) => provider.health(abort),
  };

  const scheduled = await runReview(
    {
      provider: counted,
      gate: model.gate,
      budget,
      view: material.view,
      redactor: dependencies.redactor,
      modelId: model.modelId,
    },
    { candidates: open, material: material.pack, changed: material.changed, maxSessions },
    signal,
  );
  // After a budget step the model saw less than the key describes, so nothing is kept.
  if (cache !== undefined && scheduled.downgrades.length === 0) {
    for (const [id, outcome] of scheduled.outcomes) {
      const key = keys.get(id);
      if (key !== undefined) await writeVerdict(cache.store, key, outcome, at.headSha, dependencies.clock.nowMs());
    }
  }
  const costMicroUsd = budget.spentMicroUsd();
  const failures = new Set(
    scheduled.failures.map(
      (failure) => `The model review did not finish (${failure.kind}): ${failure.message}`,
    ),
  );
  if (budget.stopped()) failures.add('The budget was used up before every candidate was checked.');

  return {
    outcomes: new Map([...scheduled.outcomes, ...reused]),
    previews: [],
    notes: [
      ...reuseNotes,
      `Model ${model.modelAlias}: ${scheduled.sessions} session(s), ${calls} call(s), cost $${(costMicroUsd / 1_000_000).toFixed(4)}.`,
      ...(scheduled.downgrades.length === 0 ? [] : [`Budget steps: ${scheduled.downgrades.join(', ')}.`]),
    ],
    degraded: [...failures],
    costMicroUsd,
    modelUsed: calls > 0,
    modelAlias: model.modelAlias,
  };
}

function fingerprintOf(candidate: Candidate, record: Fingerprinter): string {
  const base = {
    ruleId: candidate.rule_id,
    path: candidate.location.path,
    symbol: candidate.location.symbol,
    normalizedSink: candidate.sink.text,
  };
  for (let occurrence = 1; occurrence <= 20; occurrence++) {
    const fingerprint = computeFingerprint({ ...base, occurrence });
    if (candidate.candidate_id === `C${fingerprint.slice(0, 16)}`) return record({ ...base, occurrence });
  }
  return record({ ...base, normalizedSink: candidate.candidate_id, occurrence: 1 });
}

/** The model decides nothing about blocking: that comes from the rule mode in the policy. */
function toFinding(
  candidate: Candidate,
  outcome: CandidateOutcome,
  policy: Policy,
  run: Finding['run'],
  nowMs: number,
  material: Material,
  record: Fingerprinter,
): Finding | null {
  const rule = RULES.get(candidate.rule_id);
  if (rule === undefined) return null;
  const { verdict, checked } = outcome;
  const confidence = calibrate({
    prior: candidate.prior,
    verdict,
    fullPath: candidate.source !== null,
    secondAnalyzer: material.corroborated.has(candidate.candidate_id),
    cutContext: checked !== null && ownPack(candidate, material).omitted.length > 0,
    // Analyzers lower the prior of a rule only when they meet a guard they cannot judge.
    openGuard: candidate.prior < rule.prior - 1e-9,
  });
  const enforced = (policy.rules?.[candidate.rule_id]?.mode ?? rule.default_mode) === 'enforce';
  const fingerprint = fingerprintOf(candidate, record);
  const { sink, location } = candidate;

  const grounded = (checked?.evidence ?? []).slice(0, 8).map(({ anchor, role }) => ({
    role,
    path: anchor.path,
    start_line: anchor.line,
    end_line: anchor.line,
    commit_sha: run.head_sha,
    snippet: anchor.text.slice(0, 600),
  }));
  const remediation = checked?.remediation ?? '';

  return {
    schema_version: '1.0',
    finding_id: findingId(fingerprint),
    fingerprint,
    rule_id: candidate.rule_id,
    title: rule.title,
    category: candidate.category,
    cwe: [...rule.cwe],
    severity: policy.rules?.[candidate.rule_id]?.severity ?? rule.default_severity,
    confidence,
    confidence_band: confidenceBand(confidence),
    origin: checked === null ? 'deterministic' : 'hybrid',
    analyzers: [
      { name: 'ast_analyzer', version: SINK_ANALYZER_VERSION },
      ...(checked === null ? [] : [{ name: 'llm_verifier' as const, version: PROMPT_VERSION }]),
    ],
    verdict,
    disposition: verdict === 'refuted' ? 'suppressed' : verdict === 'confirmed' && enforced ? 'blocking' : 'advisory',
    status: 'open',
    location,
    evidence:
      grounded.length > 0
        ? grounded
        : [
            {
              role: 'sink',
              path: sink.path,
              start_line: sink.start_line,
              end_line: sink.end_line,
              commit_sha: run.head_sha,
              snippet: sink.text.slice(0, 600),
            },
          ],
    message: checked === null ? rule.message : checked.reason.slice(0, 1000).padEnd(20, '.'),
    remediation: {
      summary: remediation.length >= 10 ? remediation.slice(0, 500) : rule.remediation,
      example_before: null,
      example_after: checked?.exampleAfter ?? null,
      auto_applicable: false,
    },
    suppression: null,
    run,
    created_at_ms: nowMs,
  };
}

/** The same scan as `guardrail scan`, then a bounded model check of the open questions. */
export async function runGuardrailReview(
  dependencies: ReviewDependencies,
  request: ReviewRequest,
): Promise<Result<ReviewResult, ScanError>> {
  const { git, clock } = dependencies;
  const startedAt = clock.nowMs();

  // Both passes must see the same change, so it is read once.
  const change = await git.readChange(request.change);
  if (!change.ok) return err({ message: change.error.message });
  const frozen: GitSource = {
    readChange: async () => change,
    listFiles: (sha) => git.listFiles(sha),
    listSymlinks: (sha) => git.listSymlinks(sha),
    fileSize: (sha, path) => git.fileSize(sha, path),
    readFile: (sha, path) => git.readFile(sha, path),
  };
  const shared: ReviewDependencies = { ...dependencies, git: frozen };

  const scanned = await runScan(shared, request.change);
  if (!scanned.ok) return scanned;
  const deterministic = scanned.value;

  let failOnDegraded = false;
  let gatePolicy: Policy | null = null;
  let suppressions: readonly Suppression[] = [];
  const previous = new Map(Object.entries(deterministic.previousFingerprints ?? {}));
  const done = (stage: Stage, findings: readonly Finding[]): Result<ReviewResult, ScanError> => {
    const degraded = [...deterministic.degraded, ...stage.degraded];
    return ok({
      report: {
        ...deterministic,
        findings:
          gatePolicy === null
            ? deterministic.findings
            : finalizeFindings([...deterministic.findings, ...findings], gatePolicy, {
                suppressions,
                nowMs: clock.nowMs(),
                previousFingerprints: previous,
              }),
        ...(previous.size === 0 ? {} : { previousFingerprints: Object.fromEntries(previous) }),
        durationMs: clock.nowMs() - startedAt,
        modelUsed: stage.modelUsed,
        notes: [...deterministic.notes, ...stage.notes],
        degraded,
        failed: deterministic.failed === true || (failOnDegraded && degraded.length > 0),
      },
      previews: stage.previews,
      costMicroUsd: stage.costMicroUsd,
    });
  };
  const broken = (reason: string): Result<ReviewResult, ScanError> =>
    done(
      {
        outcomes: new Map(),
        previews: [],
        notes: [],
        degraded: [reason],
        costMicroUsd: 0,
        modelUsed: false,
        modelAlias: null,
      },
      [],
    );

  try {
    const { baseSha, headSha, diff } = change.value;
    const parsed = parseDiff(diff);
    if (!parsed.ok) return broken('The model review was skipped: the diff cannot be read.');
    const headFiles = await frozen.listFiles(headSha);
    const baseFiles = await frozen.listFiles(baseSha);
    if (!headFiles.ok || !baseFiles.ok) return broken('The model review was skipped: git cannot list the files.');
    const { trusted: given } = shared;
    const head = given === undefined ? await loadPolicy(shared, headSha, new Set(headFiles.value)) : ok(given.policy);
    if (!head.ok) return head;
    const loadedSuppressions = await loadSuppressions(shared, baseSha);
    if (!loadedSuppressions.ok) return loadedSuppressions;
    suppressions = loadedSuppressions.value;
    const policy = head.value.policy;
    gatePolicy = policy;
    failOnDegraded = policy.review?.fail_on_degraded === true;

    // Consent to send code, the provider, and the budget come from the base, so a change cannot grant them.
    const base = given === undefined ? await loadPolicy(shared, baseSha, new Set(baseFiles.value)) : ok(given.policy);
    if (!base.ok) return broken('The model review was skipped: the policy of the base commit cannot be used.');
    const trusted: Policy = {
      ...policy,
      privacy: base.value.policy.privacy,
      llm: base.value.policy.llm,
      budget: base.value.policy.budget,
    };
    const neverSend = [
      ...(base.value.policy.privacy?.never_send_paths ?? []),
      ...(policy.privacy?.never_send_paths ?? []),
    ];

    const material = await collectMaterial(shared, parsed.value, { baseSha, headSha }, policy, neverSend);
    if (!material.ok) return broken(`The model review was skipped: ${material.error.message}`);
    const stage = await askModel(shared, request, trusted, deterministic.runId, material.value, {
      headSha,
      policyHash: head.value.hash,
    });

    const run: Finding['run'] = {
      run_id: deterministic.runId,
      base_sha: baseSha,
      head_sha: headSha,
      policy_hash: head.value.hash,
      model_alias: stage.modelAlias,
      prompt_version: stage.modelAlias === null ? null : PROMPT_VERSION,
    };
    const record = renameAwareFingerprinter(
      new Map(parsed.value.flatMap((file) => (file.previousPath === null ? [] : [[file.path, file.previousPath] as const]))),
      previous,
    );
    const findings = material.value.candidates.flatMap((candidate) => {
      const outcome = stage.outcomes.get(candidate.candidate_id) ?? notVerified(candidate.candidate_id, 'Not checked.');
      return toFinding(candidate, outcome, policy, run, clock.nowMs(), material.value, record) ?? [];
    });
    return done(stage, findings);
  } catch (error) {
    // Whatever goes wrong with the model part, the deterministic findings stay.
    const name = error instanceof Error ? error.name : 'unknown';
    return broken(`The model review did not finish (${name}).`);
  }
}
