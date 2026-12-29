import { describe, expect, it } from 'vitest';
import { createActionGitHub, publishResults, type Outcome } from '../../src/composition/create_action.js';
import type { Finding } from '../../src/domain/types.js';
import type { RunReport } from '../../src/ports/reporter.js';
import { API_URL, FakeGitHub, REPOSITORY } from '../support/fake_github.js';
import { finding } from '../support/findings.js';

const FIRST = '1'.repeat(40);
const PUSHED = '3'.repeat(40);

function setup() {
  const fake = new FakeGitHub();
  const github = createActionGitHub({ token: 't', apiUrl: API_URL, repository: REPOSITORY, http: fake.http });
  const run = (findings: readonly Finding[], headSha = FIRST, changes: Partial<RunReport> = {}) => {
    fake.headSha = headSha;
    const outcome: Outcome = {
      report: {
        runId: 'run',
        baseSha: '0'.repeat(40),
        headSha,
        findings,
        filesChanged: 1,
        filesChecked: 1,
        skipped: [],
        durationMs: 1,
        modelUsed: false,
        policySource: 'defaults',
        notes: [],
        degraded: [],
        ...changes,
      },
      policy: {} as Outcome['policy'],
      exitCode: 0,
    };
    return publishResults(github, { pullNumber: 7, headSha }, outcome);
  };
  return { fake, run };
}

describe('inline comments', () => {
  it('stays one comment over five runs and a force push', async () => {
    const { fake, run } = setup();
    for (let i = 0; i < 5; i++) await run([finding({})]);
    await run([finding({})], PUSHED);

    expect(fake.comments).toHaveLength(1);
    expect(fake.reviews).toHaveLength(1);
    expect(fake.reviews[0]?.['event']).toBe('COMMENT');
  });

  it('stays one comment after a rename', async () => {
    const { fake, run } = setup();
    await run([finding({})]);
    const moved = finding({
      fingerprint: 'b'.repeat(64),
      location: { path: 'src/b.ts', start_line: 1, end_line: 1, side: 'RIGHT', symbol: null, in_diff: true },
    });
    await run([moved], PUSHED, { previousFingerprints: { ['b'.repeat(64)]: 'a'.repeat(64) } });

    expect(fake.comments).toHaveLength(1);
    expect(fake.comments[0]?.body).toContain('b'.repeat(64));
  });

  it('closes a fixed finding by naming the commit', async () => {
    const { fake, run } = setup();
    await run([finding({})]);
    await run([], PUSHED);
    expect(fake.comments[0]?.body).toContain(`Fixed in ${PUSHED.slice(0, 12)}`);
  });

  it('leaves a comment alone when not every check ran', async () => {
    const { fake, run } = setup();
    await run([finding({})]);
    const before = fake.comments[0]?.body;
    await run([], PUSHED, { degraded: ['A check did not run.'] });
    expect(fake.comments[0]?.body).toBe(before);
  });

  it('does not believe a marker that a user copied', async () => {
    const { fake, run } = setup();
    const copied = `<!-- guardrail:v1 fingerprint=${'a'.repeat(64)} state=open version=0.0.0 -->`;
    fake.comments.push({ id: 900, body: copied, path: 'src/a.ts', line: 1, user: { login: 'someone', type: 'User' } });
    await run([finding({})]);

    expect(fake.comments).toHaveLength(2);
    expect(fake.comments[0]?.body).toBe(copied);
  });

  it('comments only on lines of the diff', async () => {
    const { fake, run } = setup();
    await run([
      finding({ location: { path: 'src/a.ts', start_line: 9, end_line: 9, side: 'RIGHT', symbol: null, in_diff: false } }),
    ]);
    expect(fake.reviews).toEqual([]);
  });
});
