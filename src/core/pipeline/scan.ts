import { renameAwareFingerprinter, type Fingerprinter } from '../../domain/fingerprint.js';
import { matchesAny } from '../../domain/glob.js';
import { err, ok, type Result } from '../../domain/result.js';
import type { Finding, Policy, Suppression } from '../../domain/types.js';
import type { Clock } from '../../ports/clock.js';
import type { ChangeRequest, GitError, GitSource } from '../../ports/git_source.js';
import type { FileSummary, SourceParser } from '../../ports/language_adapter.js';
import type { ReadPolicyDocument } from '../../ports/policy_source.js';
import type { RunReport, SkippedFile } from '../../ports/reporter.js';
import { analyzeArchitecture, type Side } from '../analyzers/architecture_analyzer.js';
import { parseTsconfigAliases } from '../analyzers/import_graph.js';
import { analyzePolicyChanges, type ChangedPath } from '../analyzers/policy_change_analyzer.js';
import { analyzeSecrets, type AddedBlock } from '../analyzers/secret_analyzer.js';
import { parseDiff, type DiffFile } from '../diff/diff_parser.js';
import { classifyFile, DEFAULT_MAX_BYTES } from '../diff/file_classifier.js';
import { POLICY_FILE } from '../policy/defaults.js';
import { formatPolicyError, resolvePolicy, type ResolvedPolicy } from '../policy/resolve_policy.js';
import {
  MAX_SUPPRESSION_BYTES,
  parseSuppressions,
  SUPPRESSION_FILE,
  suppressionNotes,
} from '../policy/suppressions.js';
import { RULES } from '../rules/registry.js';
import { finalizeFindings } from './finalize.js';

export interface ScanDependencies {
  readonly git: GitSource;
  readonly clock: Clock;
  readonly newRunId: () => string;
  readonly readPolicy: ReadPolicyDocument;
  readonly parser: SourceParser;
  /**
   * Policy and suppressions that the caller read from a trusted place, such as the base commit
   * on GitHub. When set, the change under review is never asked for either of them.
   */
  readonly trusted?: {
    readonly policy: ResolvedPolicy;
    readonly suppressions: readonly Suppression[];
  };
}

export interface ScanError {
  readonly message: string;
}

const MAX_POLICY_BYTES = 256 * 1024;

function addedBlocks(file: DiffFile): AddedBlock[] {
  const blocks: Array<{ path: string; startLine: number; lines: string[] }> = [];
  for (const hunk of file.hunks) {
    let current: (typeof blocks)[number] | null = null;
    for (const line of hunk.lines) {
      if (line.kind !== 'added') {
        // A removed line does not break a run of added lines.
        if (line.kind === 'context') current = null;
        continue;
      }
      if (current === null) {
        current = { path: file.path, startLine: line.newLine as number, lines: [] };
        blocks.push(current);
      }
      current.lines.push(line.text);
    }
  }
  return blocks;
}

function changedPath(file: DiffFile): ChangedPath {
  const lines = file.hunks.flatMap((hunk) => hunk.lines);
  const added = lines.find((line) => line.kind === 'added');
  const removed = added === undefined ? lines.find((line) => line.kind === 'removed') : undefined;
  return {
    path: file.path,
    previousPath: file.previousPath,
    status: file.status,
    line: added?.newLine ?? removed?.oldLine ?? 1,
    side: added === undefined && (removed !== undefined || file.status === 'deleted') ? 'LEFT' : 'RIGHT',
  };
}

const gitFailed = (error: GitError): Result<never, ScanError> => err({ message: error.message });

/** The policy as it is at one commit. The scan reads it at the head of the change. */
export async function loadPolicy(
  dependencies: ScanDependencies,
  headSha: string,
  tracked: ReadonlySet<string>,
): Promise<Result<ResolvedPolicy, ScanError>> {
  const { git, readPolicy } = dependencies;
  const options = { knownRuleIds: [...RULES.keys()] };
  const fail = (messages: readonly string[]): Result<never, ScanError> => err({ message: messages.join('\n') });

  if (!tracked.has(POLICY_FILE)) {
    const defaults = resolvePolicy(null, options);
    return defaults.ok ? ok(defaults.value) : fail(defaults.error.map(formatPolicyError));
  }
  const size = await git.fileSize(headSha, POLICY_FILE);
  if (!size.ok) return gitFailed(size.error);
  if (size.value > MAX_POLICY_BYTES) return fail([`${POLICY_FILE}: the file is larger than 256 KB`]);
  const content = await git.readFile(headSha, POLICY_FILE);
  if (!content.ok) return gitFailed(content.error);

  const document = readPolicy(new TextDecoder().decode(content.value));
  if (!document.ok) {
    const where = document.error.line === null ? POLICY_FILE : `${POLICY_FILE}:${document.error.line}`;
    return fail([`${where}: ${document.error.message}`]);
  }
  const resolved = resolvePolicy(document.value, options);
  return resolved.ok ? ok(resolved.value) : fail(resolved.error.map(formatPolicyError));
}

/**
 * Suppressions always come from the base of the change, so a change cannot hide its own findings.
 */
export async function loadSuppressions(
  dependencies: ScanDependencies,
  baseSha: string,
): Promise<Result<readonly Suppression[], ScanError>> {
  if (dependencies.trusted !== undefined) return ok(dependencies.trusted.suppressions);
  const { git } = dependencies;
  const listed = await git.listFiles(baseSha);
  if (!listed.ok) return gitFailed(listed.error);
  if (!listed.value.includes(SUPPRESSION_FILE)) return ok([]);
  const size = await git.fileSize(baseSha, SUPPRESSION_FILE);
  if (!size.ok) return gitFailed(size.error);
  if (size.value > MAX_SUPPRESSION_BYTES) {
    return err({ message: `${SUPPRESSION_FILE}: the file is larger than 512 KB` });
  }
  const content = await git.readFile(baseSha, SUPPRESSION_FILE);
  if (!content.ok) return gitFailed(content.error);
  return parseSuppressions(new TextDecoder().decode(content.value));
}

interface ArchitectureCheck {
  readonly files: readonly DiffFile[];
  readonly baseSha: string;
  readonly headSha: string;
  readonly tracked: ReadonlySet<string>;
  readonly policy: Policy;
  readonly run: Finding['run'];
  readonly prefetchedHead: ReadonlyMap<string, Uint8Array>;
  readonly fingerprint: Fingerprinter;
}

interface CheckResult {
  readonly findings: readonly Finding[];
  readonly notes: readonly string[];
}

async function checkArchitecture(
  dependencies: ScanDependencies,
  check: ArchitectureCheck,
  degraded: Set<string>,
): Promise<Result<CheckResult, ScanError>> {
  const { git, parser, clock } = dependencies;
  const { baseSha, headSha, policy } = check;
  const cache = new Map<string, FileSummary | null>();

  const readText = async (sha: string, path: string): Promise<string | null> => {
    if (sha === headSha) {
      const cachedBytes = check.prefetchedHead.get(path);
      if (cachedBytes !== undefined) return new TextDecoder().decode(cachedBytes);
    }
    const size = await git.fileSize(sha, path);
    if (!size.ok) return null;
    if (size.value > DEFAULT_MAX_BYTES) {
      degraded.add(`${path} is too large to analyze.`);
      return null;
    }
    const content = await git.readFile(sha, path);
    return content.ok ? new TextDecoder().decode(content.value) : null;
  };

  const summarize = async (path: string, side: Side): Promise<FileSummary | null> => {
    if (!parser.supports(path)) return null;
    const sha = side === 'head' ? headSha : baseSha;
    const key = `${sha}:${path}`;
    const cached = cache.get(key);
    if (cached !== undefined) return cached;
    const text = await readText(sha, path);
    let summary: FileSummary | null = null;
    if (text !== null) {
      const parsed = await parser.summarize({ path, text });
      if (parsed.ok) summary = parsed.value;
      else degraded.add(`${path} was not analyzed: ${parsed.error.message}.`);
    }
    cache.set(key, summary);
    return summary;
  };

  // Paths that left the repository still have to resolve for the files as they were before.
  const known = new Set(check.tracked);
  const candidates: DiffFile[] = [];
  for (const file of check.files) {
    if (file.previousPath !== null) known.add(file.previousPath);
    if (file.status === 'deleted') known.add(file.path);
    if (file.submodule || file.status === 'deleted' || file.status === 'mode_changed') continue;
    if (matchesAny(policy.review?.ignore_paths, file.path)) continue;
    candidates.push(file);
  }

  const files: FileSummary[] = [];
  const previousFiles = new Map<string, FileSummary>();
  const CONCURRENCY = 8;
  for (let i = 0; i < candidates.length; i += CONCURRENCY) {
    const batch = candidates.slice(i, i + CONCURRENCY);
    const settled = await Promise.all(
      batch.map(async (file) => {
        const after = await summarize(file.path, 'head');
        if (after === null) return null;
        const before =
          file.status === 'added' ? null : await summarize(file.previousPath ?? file.path, 'base');
        return { file, after, before };
      }),
    );
    for (const item of settled) {
      if (item === null) continue;
      if (item.after.syntaxErrors.length > 0) {
        degraded.add(`${item.file.path} has syntax errors, so some of its imports may be missed.`);
      }
      files.push(item.after);
      if (item.before !== null) previousFiles.set(item.file.path, item.before);
    }
  }

  const tsconfig = check.tracked.has('tsconfig.json') ? await readText(headSha, 'tsconfig.json') : null;
  const analyzed = await analyzeArchitecture({
    files,
    previousFiles,
    repository: { tracked: known, aliases: tsconfig === null ? [] : parseTsconfigAliases(tsconfig) },
    load: summarize,
    policy,
    run: check.run,
    nowMs: clock.nowMs(),
    fingerprint: check.fingerprint,
  });
  if (!analyzed.ok) return err({ message: analyzed.error.message });

  const { findings, existing } = analyzed.value;
  const notes =
    existing === 0
      ? []
      : [`${existing} import(s) that break the rules were there before this change and do not block.`];
  return ok({ findings, notes });
}

export async function runScan(
  dependencies: ScanDependencies,
  request: ChangeRequest,
): Promise<Result<RunReport, ScanError>> {
  const { git, clock } = dependencies;
  const startedAt = clock.nowMs();

  const change = await git.readChange(request);
  if (!change.ok) return gitFailed(change.error);
  const { baseSha, headSha, diff } = change.value;

  const parsed = parseDiff(diff);
  if (!parsed.ok) {
    return err({ message: `cannot read the diff of ${parsed.error.path ?? 'a file'}: ${parsed.error.message}` });
  }

  const listed = await git.listFiles(headSha);
  if (!listed.ok) return gitFailed(listed.error);
  const tracked = new Set(listed.value);

  const loaded =
    dependencies.trusted === undefined
      ? await loadPolicy(dependencies, headSha, tracked)
      : ok(dependencies.trusted.policy);
  if (!loaded.ok) return loaded;
  const { policy, source, hash } = loaded.value;

  const suppressions = await loadSuppressions(dependencies, baseSha);
  if (!suppressions.ok) return suppressions;

  const previousPaths = new Map(
    parsed.value.flatMap((file) => (file.previousPath === null ? [] : [[file.path, file.previousPath] as const])),
  );
  const previous = new Map<string, string>();
  const fingerprint = renameAwareFingerprinter(previousPaths, previous);

  const blocks: AddedBlock[] = [];
  const skipped: SkippedFile[] = [];
  const prefetchedHead = new Map<string, Uint8Array>();
  let filesChecked = 0;

  const toInspect: Array<{ file: DiffFile; added: AddedBlock[] }> = [];
  for (const file of parsed.value) {
    if (file.submodule) {
      skipped.push({ path: file.path, reason: 'submodule' });
      continue;
    }
    const added = addedBlocks(file);
    if (added.length === 0) continue;
    toInspect.push({ file, added });
  }

  const READ_CONCURRENCY = 8;
  for (let i = 0; i < toInspect.length; i += READ_CONCURRENCY) {
    const batch = toInspect.slice(i, i + READ_CONCURRENCY);
    const settled = await Promise.all(
      batch.map(async ({ file, added }) => {
        const size = await git.fileSize(headSha, file.path);
        if (!size.ok) return { error: size.error } as const;
        let sample: Uint8Array;
        if (size.value <= DEFAULT_MAX_BYTES) {
          const content = await git.readFile(headSha, file.path);
          if (!content.ok) return { error: content.error } as const;
          sample = content.value;
          prefetchedHead.set(file.path, content.value);
        } else {
          sample = new TextEncoder().encode(added[0]?.lines.join('\n').slice(0, 8000) ?? '');
        }
        return { file, added, sample, size: size.value } as const;
      }),
    );
    for (const item of settled) {
      if ('error' in item && item.error !== undefined) return gitFailed(item.error);
      if (classifyFile(item.file.path, item.sample, item.size) === 'binary') {
        skipped.push({ path: item.file.path, reason: 'binary' });
        continue;
      }
      // Every text class is scanned: a secret in a lockfile or generated file is still a leak.
      filesChecked += 1;
      blocks.push(...item.added);
    }
  }

  const runId = dependencies.newRunId();
  const run: Finding['run'] = {
    run_id: runId,
    base_sha: baseSha,
    head_sha: headSha,
    policy_hash: hash,
    model_alias: null,
    prompt_version: null,
  };

  const findings: Finding[] = [
    ...analyzeSecrets({ blocks, nowMs: clock.nowMs(), run, fingerprint }),
    ...analyzePolicyChanges({
      files: parsed.value.map(changedPath),
      policy,
      run,
      nowMs: clock.nowMs(),
      fingerprint,
    }),
  ];

  const notes: string[] = suppressionNotes(suppressions.value, clock.nowMs());
  const degraded = new Set<string>();
  let crashed = false;
  const hasLayers = Object.keys(policy.layers ?? {}).length > 0;
  const hasRestrictions = Object.keys(policy.restricted_imports ?? {}).length > 0;
  if (!hasLayers) notes.push('Architecture rules are off because no layers are defined.');

  if (hasLayers || hasRestrictions) {
    try {
      const checked = await checkArchitecture(
        dependencies,
        { files: parsed.value, baseSha, headSha, tracked, policy, run, prefetchedHead, fingerprint },
        degraded,
      );
      if (!checked.ok) return checked;
      findings.push(...checked.value.findings);
      notes.push(...checked.value.notes);
    } catch (error) {
      // One broken check must not hide what the others found.
      crashed = true;
      const name = error instanceof Error ? error.name : 'unknown';
      degraded.add(`The architecture check did not finish (${name}).`);
    }
  }

  return ok({
    runId,
    baseSha,
    headSha,
    findings: finalizeFindings(findings, policy, {
      suppressions: suppressions.value,
      nowMs: clock.nowMs(),
      previousFingerprints: previous,
    }),
    ...(previous.size === 0 ? {} : { previousFingerprints: Object.fromEntries(previous) }),
    filesChanged: parsed.value.length,
    filesChecked,
    skipped,
    durationMs: clock.nowMs() - startedAt,
    modelUsed: false,
    policySource: source,
    notes,
    degraded: [...degraded],
    failed: crashed || (policy.review?.fail_on_degraded === true && degraded.size > 0),
  });
}
