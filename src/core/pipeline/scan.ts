import { createHash } from 'node:crypto';
import { err, ok, type Result } from '../../domain/result.js';
import type { Clock } from '../../ports/clock.js';
import type { ChangeRequest, GitError, GitSource } from '../../ports/git_source.js';
import type { RunReport, SkippedFile } from '../../ports/reporter.js';
import { analyzeSecrets, type AddedBlock } from '../analyzers/secret_analyzer.js';
import { parseDiff, type DiffFile } from '../diff/diff_parser.js';
import { classifyFile, DEFAULT_MAX_BYTES } from '../diff/file_classifier.js';

export interface ScanDependencies {
  readonly git: GitSource;
  readonly clock: Clock;
  readonly newRunId: () => string;
}

export interface ScanError {
  readonly message: string;
}

const POLICY_SOURCE = 'built-in defaults';
const POLICY_HASH = createHash('sha256').update(POLICY_SOURCE).digest('hex');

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

export async function runScan(
  dependencies: ScanDependencies,
  request: ChangeRequest,
): Promise<Result<RunReport, ScanError>> {
  const { git, clock } = dependencies;
  const startedAt = clock.nowMs();
  const gitFailed = (error: GitError): Result<never, ScanError> => err({ message: error.message });

  const change = await git.readChange(request);
  if (!change.ok) return gitFailed(change.error);
  const { baseSha, headSha, diff } = change.value;

  const parsed = parseDiff(diff);
  if (!parsed.ok) {
    return err({ message: `cannot read the diff of ${parsed.error.path ?? 'a file'}: ${parsed.error.message}` });
  }

  const blocks: AddedBlock[] = [];
  const skipped: SkippedFile[] = [];
  let filesChecked = 0;
  for (const file of parsed.value) {
    if (file.submodule) {
      skipped.push({ path: file.path, reason: 'submodule' });
      continue;
    }
    const added = addedBlocks(file);
    if (added.length === 0) continue;

    const size = await git.fileSize(headSha, file.path);
    if (!size.ok) return gitFailed(size.error);
    let sample: Uint8Array;
    if (size.value <= DEFAULT_MAX_BYTES) {
      const content = await git.readFile(headSha, file.path);
      if (!content.ok) return gitFailed(content.error);
      sample = content.value;
    } else {
      sample = new TextEncoder().encode(added[0]?.lines.join('\n').slice(0, 8000) ?? '');
    }
    if (classifyFile(file.path, sample, size.value) === 'binary') {
      skipped.push({ path: file.path, reason: 'binary' });
      continue;
    }
    // Every text class is scanned: a secret in a lockfile or generated file is still a leak.
    filesChecked += 1;
    blocks.push(...added);
  }

  const runId = dependencies.newRunId();
  const findings = analyzeSecrets({
    blocks,
    nowMs: clock.nowMs(),
    run: {
      run_id: runId,
      base_sha: baseSha,
      head_sha: headSha,
      policy_hash: POLICY_HASH,
      model_alias: null,
      prompt_version: null,
    },
  });

  return ok({
    runId,
    baseSha,
    headSha,
    findings,
    filesChanged: parsed.value.length,
    filesChecked,
    skipped,
    durationMs: clock.nowMs() - startedAt,
    modelUsed: false,
    policySource: POLICY_SOURCE,
    notes: ['Architecture rules are off because no layers are defined.'],
    degraded: [],
  });
}
