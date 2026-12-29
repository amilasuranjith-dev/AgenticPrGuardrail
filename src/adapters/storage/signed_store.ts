import { createHmac, timingSafeEqual } from 'node:crypto';
import type { CacheEntry, CacheKey, CacheStore } from '../../ports/cache_store.js';

export interface SigningKey {
  readonly version: number;
  readonly secret: string;
}

export interface SignedStoreOptions {
  /** The first key signs. All keys can verify, so a key can be rotated. */
  readonly keys: readonly [SigningKey, ...SigningKey[]];
  /** Called once, on the first entry that fails the check. */
  readonly onWarning?: (message: string) => void;
}

const MAGIC = Buffer.from('GRS1', 'ascii');
const ENCODING = 'json';
const TAG_BYTES = 32;

/** Each field is preceded by its length, so bytes cannot move from one field to the next. */
function tagOf(
  secret: string,
  entry: CacheKey & Pick<CacheEntry, 'kind' | 'expiresAtMs'>,
  keyVersion: number,
  encoding: string,
  payload: Uint8Array,
): Buffer {
  const hmac = createHmac('sha256', secret);
  const fields = [
    'guardrail-cache-v1',
    entry.repoId,
    entry.cacheKey,
    entry.kind,
    String(keyVersion),
    encoding,
    String(entry.expiresAtMs),
    payload,
  ];
  for (const field of fields) {
    const bytes = typeof field === 'string' ? Buffer.from(field, 'utf8') : field;
    const length = Buffer.alloc(4);
    length.writeUInt32BE(bytes.byteLength);
    hmac.update(length).update(bytes);
  }
  return hmac.digest();
}

/**
 * Signs every entry, for a cache that other jobs can write to.
 * Stored as: magic, key version (4 bytes), encoding length (1 byte), encoding, tag, payload.
 */
export class SignedStore implements CacheStore {
  private warned = false;

  constructor(
    private readonly inner: CacheStore,
    private readonly options: SignedStoreOptions,
  ) {}

  private open(key: CacheKey, stored: CacheEntry): Uint8Array | null {
    const bytes = Buffer.from(stored.payload);
    if (bytes.length < 9 || !bytes.subarray(0, 4).equals(MAGIC)) return null;
    const version = bytes.readUInt32BE(4);
    const tagStart = 9 + bytes.readUInt8(8);
    if (bytes.length < tagStart + TAG_BYTES) return null;
    const encoding = bytes.toString('utf8', 9, tagStart);
    const payload = bytes.subarray(tagStart + TAG_BYTES);
    const signing = this.options.keys.find((each) => each.version === version);
    if (signing === undefined) return null;
    // The names asked for are signed, not the ones stored, so a copied entry fails.
    const expected = tagOf(
      signing.secret,
      { ...key, kind: stored.kind, expiresAtMs: stored.expiresAtMs },
      version,
      encoding,
      payload,
    );
    const genuine = timingSafeEqual(expected, bytes.subarray(tagStart, tagStart + TAG_BYTES));
    return genuine && encoding === ENCODING ? new Uint8Array(payload) : null;
  }

  async get(key: CacheKey): Promise<CacheEntry | null> {
    const stored = await this.inner.get(key);
    if (stored === null) return null;
    const payload = this.open(key, stored);
    if (payload !== null) {
      return { ...key, kind: stored.kind, expiresAtMs: stored.expiresAtMs, payload };
    }
    if (!this.warned) {
      this.warned = true;
      this.options.onWarning?.('A cache entry failed its signature check and was ignored.');
    }
    await this.inner.invalidate(key);
    return null;
  }

  async put(entry: CacheEntry): Promise<void> {
    const [signing] = this.options.keys;
    const version = Buffer.alloc(4);
    version.writeUInt32BE(signing.version);
    const encoding = Buffer.from(ENCODING, 'utf8');
    const payload = Buffer.concat([
      MAGIC,
      version,
      Buffer.from([encoding.length]),
      encoding,
      tagOf(signing.secret, entry, signing.version, ENCODING, entry.payload),
      entry.payload,
    ]);
    await this.inner.put({ ...entry, payload });
  }

  touch(key: CacheKey): Promise<void> {
    return this.inner.touch(key);
  }

  invalidate(key: CacheKey): Promise<void> {
    return this.inner.invalidate(key);
  }

  prune(): Promise<void> {
    return this.inner.prune();
  }
}
