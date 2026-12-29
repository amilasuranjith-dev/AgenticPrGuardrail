import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createReview, type ProviderName } from '../../src/composition/create_review.js';
import type { Finding } from '../../src/domain/types.js';
import { reply, startModelServer, type FakeModelServer, type Reply } from '../helpers/fake_model_server.js';
import { awsKey } from '../support/fake_secrets.js';
import { GitRepo } from '../support/git_repo.js';

const POLICY = ['version: 1', 'llm:', '  provider: ollama', '  model: test-model', ''].join('\n');

const ROUTE = [
  "import express from 'express';",
  'const router = express.Router();',
  "router.get('/orders/:id', async (req, res) => {",
  '  res.json(await db.order.findById(req.params.id));',
  '});',
  '',
].join('\n');

/** Answers each candidate it was asked about with `uncertain`. */
const honest: Reply = (request, response) => {
  const ids = [...new Set([...request.body.matchAll(/Candidate (C[0-9a-f]{16})/g)].map((match) => match[1]))];
  const calls = ids.map((candidate_id) => ({
    function: {
      name: 'submit_verdict',
      arguments: {
        candidate_id,
        verdict: 'uncertain',
        reason: 'The shown lines do not settle this question.',
        evidence: [],
        checked_locations: [],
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

/** Answers the health check, then fails every model call. */
const failing: Reply = (request, response) => {
  reply(request.method === 'GET' ? 200 : 500, {})(request, response);
};

let repo: GitRepo;
const servers: FakeModelServer[] = [];

beforeAll(() => {
  repo = GitRepo.create();
  repo.commit('.guardrail.yml', POLICY);
  repo.write('src/routes/orders.ts', ROUTE);
  repo.commit('src/config.ts', `export const key = '${awsKey}';\n`);
});

afterAll(async () => {
  await Promise.all(servers.map((server) => server.close()));
  repo.remove();
});

async function review(handle: Reply, options: { provider?: ProviderName; preview?: boolean } = {}) {
  const server = await startModelServer(handle);
  servers.push(server);
  const result = await createReview({
    cwd: repo.dir,
    format: 'json',
    write: () => {},
    env: {},
    baseUrls: { ollama: server.url },
    ...(options.provider === undefined ? {} : { provider: options.provider }),
  }).run({
    change: { source: 'range', baseRef: 'HEAD~1', headRef: 'HEAD' },
    previewEgress: options.preview === true,
  });
  if (!result.ok) throw new Error(result.error.message);
  return { ...result.value, received: server.received };
}

const decisions = (findings: readonly Finding[]) =>
  findings.map(({ fingerprint, rule_id, disposition, severity }) => ({ fingerprint, rule_id, disposition, severity }));

describe('guardrail review', () => {
  it('asks the model about open questions and sends no secret', async () => {
    const { report, received } = await review(honest);

    expect(report.modelUsed).toBe(true);
    expect(report.degraded).toEqual([]);
    expect(report.findings.some((finding) => finding.origin === 'hybrid')).toBe(true);
    const sent = received.filter((request) => request.method === 'POST');
    expect(sent.length).toBeGreaterThan(0);
    for (const request of sent) expect(request.body).not.toContain(awsKey);
  });

  it('keeps the deterministic findings when the model fails', async () => {
    const without = await review(honest, { provider: 'none' });
    const degraded = await review(failing);

    expect(without.received).toHaveLength(0);
    expect(degraded.report.degraded.length).toBeGreaterThan(0);
    expect(decisions(degraded.report.findings)).toEqual(decisions(without.report.findings));
    expect(degraded.report.findings).toContainEqual(
      expect.objectContaining({ rule_id: 'GR_SECRET_AWS_ACCESS_KEY', disposition: 'blocking' }),
    );
  });

  it('shows the redacted requests and sends nothing in a preview', async () => {
    const { report, previews, costMicroUsd, received } = await review(honest, { preview: true });

    expect(received).toHaveLength(0);
    expect(costMicroUsd).toBe(0);
    expect(report.modelUsed).toBe(false);
    expect(previews.length).toBeGreaterThan(0);
    for (const preview of previews) expect(preview.payload).not.toContain(awsKey);
  });
});
