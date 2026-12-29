import { err, ok, type Result } from '../../domain/result.js';
import type { GitError } from '../../ports/git_source.js';
import type { RunGit } from './run_git.js';

export const DEEPEN_STEPS = [50, 200, 1000] as const;

const DEFAULT_BASES = [
  'refs/remotes/origin/HEAD',
  'refs/remotes/origin/main',
  'refs/remotes/origin/master',
  'refs/heads/main',
  'refs/heads/master',
];

export async function resolveCommit(run: RunGit, ref: string): Promise<Result<string, GitError>> {
  const output = await run(['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`]);
  if (output.code === 0) return ok(output.stdout.toString('utf8').trim());
  return err({ kind: 'unknown_ref', message: `unknown git ref: ${ref}` });
}

export async function resolveDefaultBase(run: RunGit): Promise<Result<string, GitError>> {
  for (const ref of DEFAULT_BASES) {
    const found = await resolveCommit(run, ref);
    if (found.ok) return found;
  }
  return err({
    kind: 'unknown_ref',
    message: 'no default branch found. Pass base_ref=<branch>, or use source=staged.',
  });
}

/** Fetches more history only for a shallow clone that has no merge base yet. */
export async function findMergeBase(
  run: RunGit,
  baseSha: string,
  headSha: string,
): Promise<Result<string, GitError>> {
  const attempt = async (): Promise<string | null> => {
    const output = await run(['merge-base', baseSha, headSha]);
    return output.code === 0 ? output.stdout.toString('utf8').trim() : null;
  };

  let found = await attempt();
  if (found !== null) return ok(found);

  const shallow = await run(['rev-parse', '--is-shallow-repository']);
  if (shallow.stdout.toString('utf8').trim() !== 'true') {
    return err({ kind: 'no_merge_base', message: 'the two refs have no common commit' });
  }

  const tried: number[] = [];
  for (const step of DEEPEN_STEPS) {
    tried.push(step);
    await run(['fetch', '--quiet', '--no-tags', '--no-recurse-submodules', `--deepen=${step}`, 'origin']);
    found = await attempt();
    if (found !== null) return ok(found);
  }
  return err({
    kind: 'no_merge_base',
    message: `no merge base in this shallow clone after fetching ${tried.join(', ')} more commits. Fetch the full history.`,
  });
}
