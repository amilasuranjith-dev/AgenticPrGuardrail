import { describe, expect, it } from 'vitest';
import { createActionGitHub, publishFailure, publishResults, type Outcome } from '../../src/composition/create_action.js';
import type { Finding } from '../../src/domain/types.js';
import type { RunReport } from '../../src/ports/reporter.js';
import { API_URL, FakeGitHub, REPOSITORY } from '../support/fake_github.js';
import { finding } from '../support/findings.js';

const HEAD = '1'.repeat(40);
const TARGET = { pullNumber: 7, headSha: HEAD };

function setup() {
  const fake = new FakeGitHub();
  fake.headSha = HEAD;
  const github = createActionGitHub({ token: 't', apiUrl: API_URL, repository: REPOSITORY, http: fake.http });
  return { fake, github };
}

const many = (count: number): Finding[] =>
  Array.from({ length: count }, (_, index) =>
    finding({
      fingerprint: index.toString(16).padStart(64, '0'),
      location: {
        path: 'src/a.ts',
        start_line: index + 1,
        end_line: index + 1,
        side: 'RIGHT',
        symbol: null,
        in_diff: true,
      },
    }),
  );

const outcome = (findings: readonly Finding[], changes: Partial<RunReport> = {}): Outcome => ({
  report: {
    runId: 'run',
    baseSha: '0'.repeat(40),
    headSha: HEAD,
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
  exitCode: findings.length > 0 ? 1 : 0,
});

describe('check run', () => {
  it('is one run per head commit with annotations in groups of 50', async () => {
    const { fake, github } = setup();
    const result = await publishResults(github, TARGET, outcome(many(120)));

    expect(result).toEqual({ ok: true, value: 'published' });
    expect(fake.checkRuns).toHaveLength(1);
    const [run] = fake.checkRuns;
    expect([run?.name, run?.status, run?.conclusion]).toEqual(['AgenticPrGuardrail', 'completed', 'failure']);
    expect(run?.annotations).toHaveLength(120);
    const sizes = fake.writes
      .filter((request) => request.method === 'PATCH' && request.path.includes('/check-runs/'))
      .map((request) => request.body?.['output'].annotations.length);
    expect(sizes).toEqual([50, 50, 20]);
  });

  it('updates the same run the second time and repeats no annotation', async () => {
    const { fake, github } = setup();
    await publishResults(github, TARGET, outcome(many(3)));
    await publishResults(github, TARGET, outcome(many(3)));

    expect(fake.checkRuns).toHaveLength(1);
    expect(fake.checkRuns[0]?.annotations).toHaveLength(3);
  });

  it('succeeds when nothing blocks', async () => {
    const { fake, github } = setup();
    await publishResults(github, TARGET, outcome([]));
    expect(fake.checkRuns[0]?.conclusion).toBe('success');
  });

  it('publishes nothing when a newer commit was pushed', async () => {
    const { fake, github } = setup();
    fake.headSha = '9'.repeat(40);
    const result = await publishResults(github, TARGET, outcome(many(1)));

    expect(result).toEqual({ ok: true, value: 'superseded' });
    expect(fake.writes).toEqual([]);
  });

  it('says that Guardrail could not finish', async () => {
    const { fake, github } = setup();
    await publishFailure(github, TARGET);
    expect(fake.checkRuns[0]?.conclusion).toBe('failure');
    expect(fake.checkRuns[0]?.output?.title).toBe('Guardrail could not finish');
  });

  it('escapes repository text in the summary', async () => {
    const { fake, github } = setup();
    const hostile = finding({ title: '<img src=x> @everyone' });
    await publishResults(github, TARGET, outcome([hostile]));
    expect(fake.checkRuns[0]?.output?.summary).not.toContain('<img');
  });

  // Every write fails once, one after the other, and the next run repairs it.
  it.each([1, 2, 3, 4])('leaves one of everything after a failure at write %i', async (step) => {
    const { fake, github } = setup();
    let writes = 0;
    fake.fail = (request) => (request.method !== 'GET' && ++writes === step ? 500 : undefined);
    const first = await publishResults(github, TARGET, outcome(many(60)));
    expect(first.ok).toBe(false);

    fake.fail = () => undefined;
    const second = await publishResults(github, TARGET, outcome(many(60)));
    expect(second.ok).toBe(true);
    expect(fake.checkRuns).toHaveLength(1);
    expect(fake.checkRuns[0]?.annotations).toHaveLength(60);
    expect(fake.reviews).toHaveLength(1);
  });
});
