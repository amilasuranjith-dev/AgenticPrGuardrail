import type { CacheEntry, CacheKey, CacheStore } from '../../ports/cache_store.js';

const idOf = ({ repoId, cacheKey }: CacheKey): string => JSON.stringify([repoId, cacheKey]);

/** Lives for one process. Used when there is no cache folder or the database cannot be used. */
export class MemoryStore implements CacheStore {
  private readonly entries = new Map<string, CacheEntry>();

  constructor(private readonly now: () => number = Date.now) {}

  async get(key: CacheKey): Promise<CacheEntry | null> {
    const entry = this.entries.get(idOf(key));
    if (entry === undefined) return null;
    if (entry.expiresAtMs <= this.now()) {
      this.entries.delete(idOf(key));
      return null;
    }
    return { ...entry, payload: new Uint8Array(entry.payload) };
  }

  async put(entry: CacheEntry): Promise<void> {
    // `slice` on a Buffer does not copy, so a new array is made.
    this.entries.set(idOf(entry), { ...entry, payload: new Uint8Array(entry.payload) });
  }

  async touch(): Promise<void> {}

  async invalidate(key: CacheKey): Promise<void> {
    this.entries.delete(idOf(key));
  }

  async prune(): Promise<void> {
    for (const [id, entry] of this.entries) {
      if (entry.expiresAtMs <= this.now()) this.entries.delete(id);
    }
  }
}
