import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { MemoryStore } from '../adapters/storage/memory_store.js';
import { SignedStore, type SigningKey } from '../adapters/storage/signed_store.js';
import { CI_MAX_BYTES, LOCAL_MAX_BYTES, SqliteStore } from '../adapters/storage/sqlite_store.js';
import type { CacheStore } from '../ports/cache_store.js';

type Env = Readonly<Record<string, string | undefined>>;

const LOCAL_FILE = 'guardrail.db';
const CI_FILE = 'guardrail_cache.db';

/** The user cache folder, never the repository. Null when the environment names none. */
export function cacheDirectory(env: Env, platform: NodeJS.Platform = process.platform): string | null {
  const set = (name: string): string | null => {
    const value = env[name];
    return value === undefined || value === '' ? null : value;
  };
  const chosen = set('GUARDRAIL_CACHE_DIR');
  if (chosen !== null) return resolve(chosen);
  if (platform === 'win32') {
    const local = set('LOCALAPPDATA');
    return local === null ? null : join(local, 'guardrail', 'cache');
  }
  const xdg = platform === 'darwin' ? null : set('XDG_CACHE_HOME');
  if (xdg !== null) return join(xdg, 'guardrail');
  const home = set('HOME');
  if (home === null) return null;
  return platform === 'darwin' ? join(home, 'Library', 'Caches', 'guardrail') : join(home, '.cache', 'guardrail');
}

/** The previous key only verifies, so entries stay usable while a key is rotated. */
function signingKeys(env: Env): [SigningKey, ...SigningKey[]] | null {
  const secret = env['GUARDRAIL_CACHE_SIGNING_KEY'];
  if (secret === undefined || secret === '') return null;
  const given = Number(env['GUARDRAIL_CACHE_SIGNING_KEY_VERSION'] ?? 1);
  const version = Number.isInteger(given) && given >= 1 && given < 2 ** 32 ? given : 1;
  const previous = env['GUARDRAIL_CACHE_SIGNING_KEY_PREVIOUS'];
  return previous === undefined || previous === '' || version === 1
    ? [{ version, secret }]
    : [{ version, secret }, { version: version - 1, secret: previous }];
}

export interface CacheHandle {
  readonly cache?: { readonly store: CacheStore; readonly repoId: string };
  close(): Promise<void>;
}

export function createCache(options: {
  readonly env: Env;
  readonly cwd: string;
  readonly warn?: (message: string) => void;
}): CacheHandle {
  const { env } = options;
  const inCi = env['CI'] === 'true' || env['CI'] === '1' || env['GITHUB_ACTIONS'] === 'true';
  const keys = inCi ? signingKeys(env) : null;
  // In CI an unsigned entry cannot be trusted, so without a key there is no cache.
  if (inCi && keys === null) return { close: async () => {} };

  const directory = cacheDirectory(env);
  const database =
    directory === null
      ? null
      : new SqliteStore(join(directory, inCi ? CI_FILE : LOCAL_FILE), {
          maxBytes: inCi ? CI_MAX_BYTES : LOCAL_MAX_BYTES,
          fallback: new MemoryStore(),
        });
  const plain = database ?? new MemoryStore();
  const store =
    keys === null
      ? plain
      : new SignedStore(plain, { keys, ...(options.warn === undefined ? {} : { onWarning: options.warn }) });
  const repoId = createHash('sha256')
    .update(env['GITHUB_REPOSITORY'] ?? resolve(options.cwd))
    .digest('hex');

  return {
    cache: { store, repoId },
    async close() {
      if (database?.opened !== true) return;
      await database.prune();
      await database.close();
    },
  };
}

/** Removes the cached entries of every repository. Returns null when a cache file cannot be used. */
export async function clearCache(env: Env): Promise<number | null> {
  const directory = cacheDirectory(env);
  if (directory === null) return 0;
  let removed = 0;
  for (const file of [LOCAL_FILE, CI_FILE]) {
    const path = join(directory, file);
    if (!existsSync(path)) continue;
    const store = new SqliteStore(path);
    const count = await store.clear();
    await store.close();
    if (count === null) return null;
    removed += count;
  }
  return removed;
}
