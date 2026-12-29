export type CacheKind = 'ast_summary' | 'import_index' | 'file_findings' | 'llm_verdict';

export interface CacheKey {
  readonly repoId: string;
  readonly cacheKey: string;
}

export interface CacheEntry extends CacheKey {
  readonly kind: CacheKind;
  readonly payload: Uint8Array;
  readonly expiresAtMs: number;
}

/** A broken or unsigned entry is a miss, never an error. */
export interface CacheStore {
  get(key: CacheKey): Promise<CacheEntry | null>;
  put(entry: CacheEntry): Promise<void>;
  touch(key: CacheKey): Promise<void>;
  invalidate(key: CacheKey): Promise<void>;
  prune(): Promise<void>;
}
