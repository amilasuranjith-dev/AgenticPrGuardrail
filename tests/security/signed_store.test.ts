import { describe, expect, it } from 'vitest';
import { MemoryStore } from '../../src/adapters/storage/memory_store.js';
import { SignedStore, type SigningKey } from '../../src/adapters/storage/signed_store.js';
import type { CacheEntry } from '../../src/ports/cache_store.js';

const oldKey: SigningKey = { version: 1, secret: 'a'.repeat(32) };
const newKey: SigningKey = { version: 2, secret: 'b'.repeat(32) };
const at = { repoId: 'repo', cacheKey: 'key' };
const entry: CacheEntry = {
  ...at,
  kind: 'llm_verdict',
  payload: new TextEncoder().encode('{"verdict":"refuted"}'),
  expiresAtMs: Date.now() + 60_000,
};

async function signed() {
  const inner = new MemoryStore();
  const warnings: string[] = [];
  const store = new SignedStore(inner, { keys: [oldKey], onWarning: (message) => warnings.push(message) });
  await store.put(entry);
  const raw = await inner.get(at);
  if (raw === null) throw new Error('nothing was stored');
  return { inner, store, warnings, raw };
}

const flip = (payload: Uint8Array, index: number): Uint8Array => {
  const copy = payload.slice();
  copy[(index + copy.length) % copy.length]! ^= 1;
  return copy;
};

describe('SignedStore', () => {
  it('returns what was put', async () => {
    const { store } = await signed();
    expect(await store.get(at)).toEqual(entry);
  });

  it.each<[string, (raw: CacheEntry) => CacheEntry]>([
    ['the payload', (raw) => ({ ...raw, payload: flip(raw.payload, -1) })],
    ['the key version', (raw) => ({ ...raw, payload: flip(raw.payload, 7) })],
    ['the encoding', (raw) => ({ ...raw, payload: flip(raw.payload, 9) })],
    ['the tag', (raw) => ({ ...raw, payload: flip(raw.payload, 13) })],
    ['the kind', (raw) => ({ ...raw, kind: 'file_findings' })],
    ['the expiry', (raw) => ({ ...raw, expiresAtMs: raw.expiresAtMs + 1 })],
    ['the whole format', (raw) => ({ ...raw, payload: entry.payload })],
  ])('rejects a change to %s and removes the entry', async (_, change) => {
    const { inner, store, warnings, raw } = await signed();
    await inner.put(change(raw));

    expect(await store.get(at)).toBeNull();
    expect(await inner.get(at)).toBeNull();
    expect(warnings).toHaveLength(1);
  });

  it.each([{ repoId: 'other' }, { cacheKey: 'other' }])('rejects an entry copied to %o', async (changes) => {
    const { inner, store, raw } = await signed();
    await inner.put({ ...raw, ...changes });
    expect(await store.get({ ...at, ...changes })).toBeNull();
  });

  it('reads entries of the previous key while the key is rotated', async () => {
    const { inner } = await signed();
    const rotating = new SignedStore(inner, { keys: [newKey, oldKey] });
    expect((await rotating.get(at))?.payload).toEqual(entry.payload);

    await rotating.put(entry);
    expect((await new SignedStore(inner, { keys: [newKey] }).get(at))?.payload).toEqual(entry.payload);
  });

  it('rejects entries of a key that was removed', async () => {
    const { inner } = await signed();
    expect(await new SignedStore(inner, { keys: [newKey] }).get(at)).toBeNull();
  });
});
