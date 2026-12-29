import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteStore } from '../../src/adapters/storage/sqlite_store.js';
import { createCache } from '../../src/composition/create_cache.js';
import { createReview } from '../../src/composition/create_review.js';
import { verdictCacheKey, type VerdictKeyParts } from '../../src/core/review/verdict_cache.js';
import type { CacheEntry } from '../../src/ports/cache_store.js';
import { reply, startModelServer, type Reply } from '../helpers/fake_model_server.js';
import { GitRepo } from '../support/git_repo.js';

let dir: string;
const stores: SqliteStore[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'guardrail-cache-'));
});

afterEach(async () => {
  await Promise.all(stores.splice(0).map((store) => store.close()));
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

function open(now?: () => number): SqliteStore {
  const store = new SqliteStore(join(dir, 'guardrail.db'), now === undefined ? {} : { now });
  stores.push(store);
  return store;
}

const at = { repoId: 'repo', cacheKey: 'key' };
const entry: CacheEntry = { ...at, kind: 'llm_verdict', payload: new Uint8Array([1, 2, 3]), expiresAtMs: 2_000 };

describe('SqliteStore', () => {
  it('keeps an entry until it expires', async () => {
    let now = 1_000;
    const store = open(() => now);
    await store.put(entry);

    expect(await store.get(at)).toEqual(entry);
    now = 2_000;
    expect(await store.get(at)).toBeNull();
  });

  it('moves a damaged file aside and starts again', async () => {
    writeFileSync(join(dir, 'guardrail.db'), 'this is not a database'.repeat(100));
    const store = open(() => 1_000);
    await store.put(entry);

    expect(await store.get(at)).toEqual(entry);
    expect(readdirSync(dir).some((name) => name.startsWith('guardrail.db.corrupt-'))).toBe(true);
  });

  it('treats a database that cannot be opened as a miss', async () => {
    const store = new SqliteStore(dir);
    await expect(store.put(entry)).resolves.toBeUndefined();
    await expect(store.get(at)).resolves.toBeNull();
  });

  it('refuses to store a blocking finding that only a model found', async () => {
    const store = open();
    await store.put(entry);
    await store.close();
    const db = new DatabaseSync(join(dir, 'guardrail.db'));
    const insert = db.prepare(
      `INSERT INTO findings (finding_id, run_id, repo_id, fingerprint, rule_id, origin, verdict, disposition)
       VALUES ('f', 'r', 'repo', 'p', 'rule', ?, ?, 'blocking')`,
    );
    try {
      expect(() => insert.run('llm_only', 'confirmed')).toThrow(/CHECK/);
      expect(() => insert.run('hybrid', 'uncertain')).toThrow(/CHECK/);
    } finally {
      db.close();
    }
  });

  it('keeps no cache in CI without a signing key', () => {
    const env = { CI: 'true', GUARDRAIL_CACHE_DIR: dir };
    expect(createCache({ env, cwd: dir }).cache).toBeUndefined();
  });
});

const POLICY = ['version: 1', 'llm:', '  provider: ollama', '  model: test-model', ''].join('\n');
const ROUTE = [
  "import express from 'express';",
  'const router = express.Router();',
  "router.get('/orders/:id', async (req, res) => {",
  '  res.json(await db.order.findById(req.params.id));',
  '});',
  '',
].join('\n');

/** Confirms each candidate and quotes a line that it was shown. */
const confirming: Reply = (request, response) => {
  const body = JSON.parse(request.body === '' ? '{}' : request.body) as { messages?: { content: string }[] };
  const text = (body.messages ?? []).map((message) => message.content).join('\n');
  const [, anchor_id, quote] = /([LC]\d{4}) \d+\| (.*findById.*)/.exec(text) ?? [];
  const ids = [...new Set([...text.matchAll(/Candidate (C[0-9a-f]{16})/g)].map((match) => match[1]))];
  const calls = ids.map((candidate_id) => ({
    function: {
      name: 'submit_verdict',
      arguments: {
        candidate_id,
        verdict: 'confirmed',
        reason: 'The record is read by an id from the request.',
        evidence: [{ anchor_id, quote: quote?.trim(), role: 'sink' }],
        checked_locations: ['src/routes/orders.ts'],
        remediation_summary: 'Check that the caller owns the record.',
      },
    },
  }));
  reply(200, {
    message: { role: 'assistant', content: '', tool_calls: calls },
    prompt_eval_count: 100,
    eval_count: 50,
  })(request, response);
};

describe('verdict cache', () => {
  it('asks the model nothing for a second identical review', async () => {
    const repo = GitRepo.create();
    const server = await startModelServer(confirming);
    try {
      repo.commit('.guardrail.yml', POLICY);
      repo.commit('src/routes/orders.ts', ROUTE);
      const review = async () => {
        const result = await createReview({
          cwd: repo.dir,
          format: 'json',
          write: () => {},
          env: { GUARDRAIL_CACHE_DIR: dir },
          baseUrls: { ollama: server.url },
        }).run({ change: { source: 'range', baseRef: 'HEAD~1', headRef: 'HEAD' }, previewEgress: false });
        if (!result.ok) throw new Error(result.error.message);
        return result.value;
      };

      const first = await review();
      const calls = server.received.length;
      const second = await review();

      expect(first.report.modelUsed).toBe(true);
      expect(server.received).toHaveLength(calls);
      expect(second.report.modelUsed).toBe(false);
      expect(second.costMicroUsd).toBe(0);
      const verdicts = (run: typeof first) => run.report.findings.map((each) => [each.verdict, each.confidence]);
      expect(verdicts(second)).toEqual(verdicts(first));
      expect(verdicts(second)).toContainEqual(['confirmed', expect.any(Number)]);
    } finally {
      await server.close();
      repo.remove();
    }
  });

  it.each([
    { modelId: 'other' },
    { promptVersion: 'other' },
    { ruleVersion: 'other' },
    { analyzerVersion: 'other' },
    { policyHash: 'other' },
    { provider: 'other' },
  ])('misses after a change of %o', (changes) => {
    const parts: VerdictKeyParts = {
      candidate: {
        candidate_id: 'C0000000000000001',
        rule_id: 'GR_TEST_RULE',
        category: 'idor',
        location: { path: 'a.ts', start_line: 1, end_line: 1, side: 'RIGHT', symbol: null, in_diff: true },
        source: null,
        sink: { path: 'a.ts', start_line: 1, end_line: 1, text: 'x' },
        hypothesis: 'h',
        prior: 0.5,
        rank_score: 1,
      },
      pack: { items: [], omitted: [] },
      provider: 'ollama',
      modelId: 'model',
      promptVersion: '1',
      ruleVersion: '1',
      analyzerVersion: '1',
      policyHash: 'hash',
    };
    expect(verdictCacheKey(parts)).toBe(verdictCacheKey({ ...parts }));
    expect(verdictCacheKey({ ...parts, ...changes })).not.toBe(verdictCacheKey(parts));
  });
});
