import { err, ok, type Result } from '../../domain/result.js';
import type { ChangeRequest, ChangeSet, GitError, GitSource } from '../../ports/git_source.js';
import { findMergeBase, resolveCommit, resolveDefaultBase } from './merge_base.js';
import { createRunGit, type GitOutput, type RunGit } from './run_git.js';

const DIFF_OPTIONS = [
  '--no-color',
  '--no-ext-diff',
  '--no-textconv',
  // Without this, a .gitattributes entry could hide a text file from the secret scan.
  '--text',
  '--no-relative',
  '--find-renames',
  '--full-index',
  '--unified=3',
  '--inter-hunk-context=0',
  '--submodule=short',
  '--src-prefix=a/',
  '--dst-prefix=b/',
];

const SHA = /^[0-9a-f]{40,64}$/;

function failed(output: GitOutput, what: string): Result<never, GitError> {
  const detail = output.code === null ? 'git could not run' : (output.stderr.trim().split('\n')[0] ?? '');
  return err({ kind: 'command_failed', message: `${what}: ${detail}` });
}

export class GitCliSource implements GitSource {
  private readonly run: RunGit;

  constructor(cwd: string) {
    this.run = createRunGit(cwd);
  }

  async readChange(request: ChangeRequest): Promise<Result<ChangeSet, GitError>> {
    const inside = await this.run(['rev-parse', '--is-inside-work-tree']);
    if (inside.code === null) return failed(inside, 'cannot start git');
    if (inside.code !== 0 || inside.stdout.toString('utf8').trim() !== 'true') {
      return err({ kind: 'not_a_repository', message: 'this folder is not a git repository' });
    }
    const shas = request.source === 'staged' ? await this.stagedShas() : await this.rangeShas(request);
    if (!shas.ok) return shas;
    const { baseSha, headSha } = shas.value;

    const diff = await this.run(['diff', ...DIFF_OPTIONS, baseSha, headSha, '--']);
    if (diff.code !== 0) return failed(diff, 'cannot read the diff');
    return ok({ baseSha, headSha, diff: diff.stdout });
  }

  async listFiles(sha: string): Promise<Result<readonly string[], GitError>> {
    if (!SHA.test(sha)) return err({ kind: 'unknown_ref', message: 'not a commit or tree hash' });
    const output = await this.run(['ls-tree', '-r', '-z', '--name-only', '--full-tree', sha]);
    if (output.code !== 0) return failed(output, 'cannot list the files');
    return ok(output.stdout.toString('utf8').split('\0').filter((path) => path !== ''));
  }

  async listSymlinks(sha: string): Promise<Result<readonly string[], GitError>> {
    if (!SHA.test(sha)) return err({ kind: 'unknown_ref', message: 'not a commit or tree hash' });
    const output = await this.run(['ls-tree', '-r', '-z', '--full-tree', sha]);
    if (output.code !== 0) return failed(output, 'cannot list the files');
    // Each entry is "<mode> <type> <hash>\t<path>". Mode 120000 is a symbolic link.
    return ok(
      output.stdout
        .toString('utf8')
        .split('\0')
        .filter((entry) => entry.startsWith('120000 '))
        .map((entry) => entry.slice(entry.indexOf('\t') + 1)),
    );
  }

  async fileSize(sha: string, path: string): Promise<Result<number, GitError>> {
    if (!SHA.test(sha)) return err({ kind: 'unknown_ref', message: 'not a commit or tree hash' });
    const output = await this.run(['cat-file', '-s', `${sha}:${path}`]);
    if (output.code !== 0) return failed(output, 'cannot read a file size');
    return ok(Number(output.stdout.toString('utf8').trim()));
  }

  async readFile(sha: string, path: string): Promise<Result<Uint8Array, GitError>> {
    if (!SHA.test(sha)) return err({ kind: 'unknown_ref', message: 'not a commit or tree hash' });
    const output = await this.run(['show', '--no-textconv', `${sha}:${path}`]);
    if (output.code !== 0) return failed(output, 'cannot read a file');
    return ok(output.stdout);
  }

  private async stagedShas(): Promise<Result<{ baseSha: string; headSha: string }, GitError>> {
    const tree = await this.run(['write-tree']);
    if (tree.code !== 0) return failed(tree, 'cannot read the index (resolve merge conflicts first)');

    const head = await resolveCommit(this.run, 'HEAD');
    let baseSha: string;
    if (head.ok) {
      baseSha = head.value;
    } else {
      // A new repository has no commit, so compare with the empty tree.
      const empty = await this.run(['hash-object', '-t', 'tree', '--stdin']);
      if (empty.code !== 0) return failed(empty, 'cannot find the empty tree');
      baseSha = empty.stdout.toString('utf8').trim();
    }
    return ok({ baseSha, headSha: tree.stdout.toString('utf8').trim() });
  }

  private async rangeShas(range: {
    readonly baseRef?: string;
    readonly headRef?: string;
  }): Promise<Result<{ baseSha: string; headSha: string }, GitError>> {
    const head = await resolveCommit(this.run, range.headRef ?? 'HEAD');
    if (!head.ok) return head;
    const base =
      range.baseRef === undefined
        ? await resolveDefaultBase(this.run)
        : await resolveCommit(this.run, range.baseRef);
    if (!base.ok) return base;
    const mergeBase = await findMergeBase(this.run, base.value, head.value);
    if (!mergeBase.ok) return mergeBase;
    return ok({ baseSha: mergeBase.value, headSha: head.value });
  }
}
