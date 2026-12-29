import type { Result } from '../domain/result.js';

export type ChangeRequest =
  | { readonly source: 'staged' }
  | { readonly source: 'range'; readonly baseRef?: string; readonly headRef?: string };

export interface ChangedFile {
  readonly path: string;
  readonly previousPath: string | null;
  readonly status: 'added' | 'modified' | 'deleted' | 'renamed';
  /** Unified diff of this file. */
  readonly patch: string;
}

export interface ChangeSet {
  readonly baseSha: string;
  /** Null for staged changes, which have no commit yet. */
  readonly headSha: string | null;
  readonly files: readonly ChangedFile[];
}

export interface GitError {
  readonly kind: 'not_a_repository' | 'unknown_ref' | 'command_failed';
  readonly message: string;
}

export interface GitSource {
  readChange(request: ChangeRequest): Promise<Result<ChangeSet, GitError>>;
  /** Reads a tracked file. A null commit means the index. A missing file gives null. */
  readFile(commitSha: string | null, path: string): Promise<Result<string | null, GitError>>;
}
