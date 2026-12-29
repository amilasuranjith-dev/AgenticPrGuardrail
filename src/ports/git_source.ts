import type { Result } from '../domain/result.js';

export type ChangeRequest =
  | { readonly source: 'staged' }
  | { readonly source: 'range'; readonly baseRef?: string; readonly headRef?: string };

export interface ChangeSet {
  /** For a range this is the merge base. */
  readonly baseSha: string;
  /** The head commit, or the tree hash of the index for staged changes. */
  readonly headSha: string;
  /** Unified diff as written by git. */
  readonly diff: Uint8Array;
}

export interface GitError {
  readonly kind: 'not_a_repository' | 'unknown_ref' | 'no_merge_base' | 'command_failed';
  readonly message: string;
}

export interface GitSource {
  readChange(request: ChangeRequest): Promise<Result<ChangeSet, GitError>>;
  /** Every file path stored at a commit or tree. */
  listFiles(sha: string): Promise<Result<readonly string[], GitError>>;
  /** The paths that are symbolic links at a commit or tree. */
  listSymlinks(sha: string): Promise<Result<readonly string[], GitError>>;
  fileSize(sha: string, path: string): Promise<Result<number, GitError>>;
  /** Reads the stored content at a commit or tree, never the working copy. */
  readFile(sha: string, path: string): Promise<Result<Uint8Array, GitError>>;
}
