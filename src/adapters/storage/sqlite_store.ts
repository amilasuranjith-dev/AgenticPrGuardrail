import { createHash } from 'node:crypto';
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { CacheEntry, CacheKey, CacheKind, CacheStore } from '../../ports/cache_store.js';

const MAX_ENTRY_BYTES = 2 * 1024 * 1024;
const MAX_INDEX_BYTES = 10 * 1024 * 1024;
export const LOCAL_MAX_BYTES = 200 * 1024 * 1024;
export const CI_MAX_BYTES = 50 * 1024 * 1024;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS cache_entries (
  repo_id TEXT NOT NULL,
  cache_key TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('ast_summary', 'import_index', 'file_findings', 'llm_verdict')),
  payload BLOB NOT NULL CHECK (length(payload) <= ${MAX_INDEX_BYTES}),
  checksum TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  last_used_at_ms INTEGER NOT NULL,
  expires_at_ms INTEGER NOT NULL,
  PRIMARY KEY (repo_id, cache_key)
) STRICT;
CREATE INDEX IF NOT EXISTS cache_expiry ON cache_entries (expires_at_ms);
CREATE INDEX IF NOT EXISTS cache_use ON cache_entries (last_used_at_ms);
CREATE TABLE IF NOT EXISTS findings (
  finding_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  repo_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  rule_id TEXT NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('deterministic', 'hybrid', 'llm_only')),
  verdict TEXT NOT NULL CHECK (verdict IN ('confirmed', 'refuted', 'uncertain', 'not_verified', 'not_required')),
  disposition TEXT NOT NULL CHECK (disposition IN ('blocking', 'advisory', 'suppressed')),
  PRIMARY KEY (run_id, finding_id),
  CHECK (disposition <> 'blocking' OR (origin <> 'llm_only' AND verdict IN ('confirmed', 'not_required')))
) STRICT;
`;

class Damaged extends Error {}

/** SQLITE_ERROR (a wrong schema), SQLITE_CORRUPT, and SQLITE_NOTADB. A busy database is not damaged. */
function isDamaged(error: unknown): boolean {
  if (error instanceof Damaged) return true;
  const code = (error as { errcode?: unknown } | null)?.errcode;
  return typeof code === 'number' && [1, 11, 26].includes(code & 0xff);
}

const checksumOf = (kind: string, expiresAtMs: number, payload: Uint8Array): string =>
  createHash('sha256').update(`${kind}\n${expiresAtMs}\n`).update(payload).digest('hex');

function setUp(db: DatabaseSync): DatabaseSync {
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    // These two only take effect while the file is empty.
    db.exec('PRAGMA page_size = 4096; PRAGMA auto_vacuum = INCREMENTAL');
    db.exec(
      'PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;' +
        'PRAGMA cache_size = 4096; PRAGMA trusted_schema = OFF',
    );
    const check = db.prepare('PRAGMA quick_check').get() as { quick_check?: unknown } | undefined;
    if (check?.quick_check !== 'ok') throw new Damaged('the integrity check failed');
    db.exec(SCHEMA);
    db.prepare(
      'SELECT repo_id, cache_key, kind, payload, checksum, last_used_at_ms, expires_at_ms FROM cache_entries LIMIT 0',
    );
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

async function openDatabase(path: string): Promise<DatabaseSync | null> {
  try {
    // Loaded on first use, so commands without a cache never load SQLite.
    const { DatabaseSync } = await import('node:sqlite');
    const connect = (): DatabaseSync => {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      closeSync(openSync(path, 'a', 0o600));
      // SQLite gives its WAL files the mode of the database file.
      if (process.platform !== 'win32') chmodSync(path, 0o600);
      return setUp(new DatabaseSync(path));
    };
    try {
      return connect();
    } catch (error) {
      if (!isDamaged(error)) return null;
      const aside = `${path}.corrupt-${Date.now()}`;
      for (const suffix of ['', '-wal', '-shm']) {
        if (existsSync(path + suffix)) renameSync(path + suffix, aside + suffix);
      }
      return connect();
    }
  } catch {
    return null;
  }
}

export interface SqliteStoreOptions {
  readonly now?: () => number;
  readonly maxBytes?: number;
  /** Used when the database cannot be opened. */
  readonly fallback?: CacheStore;
}

/** A cache problem is a miss, never an error. */
export class SqliteStore implements CacheStore {
  private database: Promise<DatabaseSync | null> | null = null;
  private readonly now: () => number;

  constructor(
    private readonly path: string,
    private readonly options: SqliteStoreOptions = {},
  ) {
    this.now = options.now ?? Date.now;
  }

  /** False while nothing has used the file. */
  get opened(): boolean {
    return this.database !== null;
  }

  private connect(): Promise<DatabaseSync | null> {
    this.database ??= openDatabase(this.path);
    return this.database;
  }

  private async attempt<T>(work: (db: DatabaseSync) => T, without: () => Promise<T>, failed: T): Promise<T> {
    const db = await this.connect();
    if (db === null) return without();
    try {
      return work(db);
    } catch (error) {
      // The next use opens the file again, which moves a damaged one aside.
      if (isDamaged(error)) await this.close();
      return failed;
    }
  }

  async get(key: CacheKey): Promise<CacheEntry | null> {
    return this.attempt<CacheEntry | null>(
      (db) => {
        const row = db
          .prepare('SELECT kind, payload, checksum, expires_at_ms FROM cache_entries WHERE repo_id = ? AND cache_key = ?')
          .get(key.repoId, key.cacheKey) as
          | { kind: CacheKind; payload: Uint8Array; checksum: string; expires_at_ms: number }
          | undefined;
        if (row === undefined) return null;
        const payload = new Uint8Array(row.payload);
        if (row.expires_at_ms <= this.now() || row.checksum !== checksumOf(row.kind, row.expires_at_ms, payload)) {
          this.remove(db, key);
          return null;
        }
        return { ...key, kind: row.kind, payload, expiresAtMs: row.expires_at_ms };
      },
      async () => (await this.options.fallback?.get(key)) ?? null,
      null,
    );
  }

  async put(entry: CacheEntry): Promise<void> {
    const limit = entry.kind === 'import_index' ? MAX_INDEX_BYTES : MAX_ENTRY_BYTES;
    if (entry.payload.byteLength > limit) return;
    await this.attempt<void>(
      (db) => {
        const now = this.now();
        db.prepare(
          `INSERT OR REPLACE INTO cache_entries
             (repo_id, cache_key, kind, payload, checksum, created_at_ms, last_used_at_ms, expires_at_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          entry.repoId,
          entry.cacheKey,
          entry.kind,
          entry.payload,
          checksumOf(entry.kind, entry.expiresAtMs, entry.payload),
          now,
          now,
          entry.expiresAtMs,
        );
      },
      async () => this.options.fallback?.put(entry),
      undefined,
    );
  }

  async touch(key: CacheKey): Promise<void> {
    await this.attempt<void>(
      (db) => {
        db.prepare('UPDATE cache_entries SET last_used_at_ms = ? WHERE repo_id = ? AND cache_key = ?').run(
          this.now(),
          key.repoId,
          key.cacheKey,
        );
      },
      async () => this.options.fallback?.touch(key),
      undefined,
    );
  }

  private remove(db: DatabaseSync, key: CacheKey): void {
    db.prepare('DELETE FROM cache_entries WHERE repo_id = ? AND cache_key = ?').run(key.repoId, key.cacheKey);
  }

  async invalidate(key: CacheKey): Promise<void> {
    await this.attempt<void>(
      (db) => this.remove(db, key),
      async () => this.options.fallback?.invalidate(key),
      undefined,
    );
  }

  /** Expired entries go first, then the least recently used ones down to 80 percent of the limit. */
  async prune(): Promise<void> {
    await this.attempt<void>(
      (db) => {
        db.prepare('DELETE FROM cache_entries WHERE expires_at_ms <= ?').run(this.now());
        const limit = this.options.maxBytes ?? LOCAL_MAX_BYTES;
        const sum = db.prepare('SELECT COALESCE(SUM(length(payload)), 0) AS bytes FROM cache_entries').get();
        let bytes = Number((sum as { bytes: number }).bytes);
        if (bytes <= limit) return;
        const rows = db
          .prepare('SELECT repo_id, cache_key, length(payload) AS bytes FROM cache_entries ORDER BY last_used_at_ms')
          .all() as unknown as Array<{ repo_id: string; cache_key: string; bytes: number }>;
        for (const row of rows) {
          if (bytes <= limit * 0.8) break;
          this.remove(db, { repoId: row.repo_id, cacheKey: row.cache_key });
          bytes -= row.bytes;
        }
        db.exec('PRAGMA incremental_vacuum');
      },
      async () => this.options.fallback?.prune(),
      undefined,
    );
  }

  /** Returns how many entries were removed, or null when the database cannot be used. */
  async clear(): Promise<number | null> {
    return this.attempt<number | null>(
      (db) => {
        const { changes } = db.prepare('DELETE FROM cache_entries').run();
        db.exec('PRAGMA incremental_vacuum');
        return Number(changes);
      },
      async () => null,
      null,
    );
  }

  async close(): Promise<void> {
    const opening = this.database;
    this.database = null;
    try {
      (await opening)?.close();
    } catch {
      // Closing a damaged database may fail. There is nothing to save.
    }
  }
}
