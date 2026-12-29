import { describe, expect, it } from 'vitest';
import { createActionGitHub, loadBaseTrust } from '../../src/composition/create_action.js';
import { pinnedGitHubHttp } from '../../src/composition/github_http.js';
import { API_URL, FakeGitHub, REPOSITORY } from '../support/fake_github.js';

const BASE = 'b'.repeat(40);
const HEAD = 'c'.repeat(40);

function setup(baseFiles: Record<string, string> = {}) {
  const fake = new FakeGitHub();
  fake.commits.set(BASE, new Map(Object.entries(baseFiles)));
  fake.commits.set(HEAD, new Map([['.guardrail.yml', 'version: 1\nreview:\n  strict: false\n']]));
  const github = createActionGitHub({ token: 't', apiUrl: API_URL, repository: REPOSITORY, http: fake.http });
  return { fake, github };
}

describe('policy from the base commit', () => {
  it('reads the policy and the suppressions at the base commit only', async () => {
    const suppressions = JSON.stringify({
      version: 1,
      suppressions: [
        {
          fingerprint: 'a'.repeat(64),
          reason: 'false_positive',
          actor: 'reviewer',
          created_at_ms: 1,
          expires_at_ms: 2,
        },
      ],
    });
    const { fake, github } = setup({
      '.guardrail.yml': 'version: 1\nreview:\n  fail_on_degraded: true\n',
      '.guardrail/suppressions.json': suppressions,
    });
    const trust = await loadBaseTrust(github, BASE, false);

    expect(trust.ok && trust.value.policy.policy.review?.fail_on_degraded).toBe(true);
    expect(trust.ok && trust.value.suppressions).toHaveLength(1);
    const refs = fake.requests.filter((request) => request.path.includes('/contents/')).map((request) => request.ref);
    expect(refs).toEqual([BASE, BASE]);
  });

  it('uses the defaults when the base commit has no policy', async () => {
    const trust = await loadBaseTrust(setup().github, BASE, false);
    expect(trust.ok && trust.value.suppressions).toEqual([]);
    expect(trust.ok && trust.value.policy.policy.review?.strict).toBe(false);
  });

  it('lets the input make the run strict', async () => {
    const trust = await loadBaseTrust(setup().github, BASE, true);
    expect(trust.ok && trust.value.policy.policy.review?.strict).toBe(true);
  });

  it.each([401, 403, 500])('is an error on status %i, sent once, with no other source', async (status) => {
    const { fake, github } = setup();
    fake.fail = (request) => (request.path.includes('/contents/') ? status : undefined);
    const trust = await loadBaseTrust(github, BASE, false);

    expect(trust.ok).toBe(false);
    expect(fake.requests.filter((request) => request.path.includes('/contents/'))).toHaveLength(1);
    expect(fake.requests.every((request) => request.ref !== HEAD)).toBe(true);
  });

  it('is an error when GitHub does not know the base commit, not a reason for defaults', async () => {
    const trust = await loadBaseTrust(setup().github, 'd'.repeat(40), false);
    expect(trust.ok).toBe(false);
  });

  it('is an error when the base policy is broken', async () => {
    const trust = await loadBaseTrust(setup({ '.guardrail.yml': 'version: 1\nreviw: {}\n' }).github, BASE, false);
    expect(trust.ok).toBe(false);
  });
});

describe('the GitHub HTTP function', () => {
  it('reaches only the host of the API and follows no redirect', async () => {
    const seen: Array<RequestInit | undefined> = [];
    const http = pinnedGitHubHttp(API_URL, async (_url, init) => {
      seen.push(init);
      return new Response('{}');
    });

    await expect(http('https://example.invalid/repos')).rejects.toThrow('only api.github.com');
    await expect(http('http://api.github.com/repos')).rejects.toThrow();
    expect(seen).toHaveLength(0);
    await http(`${API_URL}/repos`);
    expect(seen[0]?.redirect).toBe('error');
  });

  it('refuses an API address without https', () => {
    expect(() => pinnedGitHubHttp('http://api.github.com')).toThrow('https');
  });
});
