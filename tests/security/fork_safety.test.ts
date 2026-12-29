import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runAction } from '../../src/action/run.js';
import { classifyTrust } from '../../src/action/trust_level.js';
import { API_URL, FakeGitHub, REPOSITORY } from '../support/fake_github.js';
import { awsKey } from '../support/fake_secrets.js';
import { GitRepo } from '../support/git_repo.js';

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const clean of cleanups.splice(0)) clean();
});

const event = (headRepository: string | null) => ({
  number: 7,
  headSha: 'c'.repeat(40),
  baseSha: 'b'.repeat(40),
  headRepository,
});

describe('trust level', () => {
  it.each([
    ['acme/app', 'trusted'],
    ['Acme/App', 'trusted'],
    ['stranger/app', 'fork'],
    [null, 'fork'],
  ])('%s is %s', (head, level) => {
    expect(classifyTrust(event(head), REPOSITORY)).toBe(level);
  });
});

/** A pull request that adds a key, and offers a policy and a suppression file of its own. */
async function run(headRepository: string | null) {
  const repo = GitRepo.create();
  const dir = mkdtempSync(join(tmpdir(), 'guardrail-fork-'));
  cleanups.push(() => repo.remove(), () => rmSync(dir, { recursive: true, force: true }));

  repo.commit('README.md', 'base\n');
  const baseSha = repo.git('rev-parse', 'HEAD').trim();
  repo.write('.guardrail.yml', 'version: 1\nreview:\n  ignore_paths: ["src/**"]\n');
  repo.commit('src/key.ts', `export const key = '${awsKey}';\n`);
  const headSha = repo.git('rev-parse', 'HEAD').trim();

  const eventPath = join(dir, 'event.json');
  const summaryPath = join(dir, 'summary.md');
  writeFileSync(
    eventPath,
    JSON.stringify({
      pull_request: {
        number: 7,
        head: { sha: headSha, repo: headRepository === null ? null : { full_name: headRepository } },
        base: { sha: baseSha },
      },
    }),
  );

  const fake = new FakeGitHub();
  fake.headSha = headSha;
  fake.commits.set(baseSha, new Map());

  let output = '';
  const errors: string[] = [];
  const code = await runAction({
    env: {
      PATH: process.env['PATH'],
      SystemRoot: process.env['SystemRoot'],
      GITHUB_EVENT_NAME: 'pull_request',
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_REPOSITORY: REPOSITORY,
      GITHUB_API_URL: API_URL,
      GITHUB_WORKSPACE: repo.dir,
      GITHUB_STEP_SUMMARY: summaryPath,
      INPUT_GITHUB_TOKEN: 'token',
    },
    write: (text) => {
      output += text;
    },
    writeError: (message) => errors.push(message),
    http: fake.http,
  });
  return { code, output, errors, fake, summary: () => readFileSync(summaryPath, 'utf8') };
}

describe('a pull request from a fork', () => {
  it.each(['stranger/app', null])('from %s is checked, and nothing is written to GitHub', async (head) => {
    const { code, output, fake, summary } = await run(head);

    expect(code).toBe(1);
    expect(output).toContain('comes from a fork');
    expect(output).toContain('No model was used');
    expect(output).not.toContain(awsKey);
    expect(summary()).toContain('comes from a fork');
    expect(fake.writes).toEqual([]);
  });

  it('cannot use its own policy to hide a finding', async () => {
    const { code, fake } = await run('stranger/app');
    expect(code).toBe(1);
    expect(fake.requests.filter((request) => request.ref !== null).every((request) => request.ref !== fake.headSha)).toBe(
      true,
    );
  });
});

describe('a pull request from the same repository', () => {
  it('gets a check run and comments', async () => {
    const { code, errors, fake } = await run(REPOSITORY);

    expect(errors).toEqual([]);
    expect(code).toBe(1);
    expect(fake.checkRuns).toHaveLength(1);
    // The key, and the change to the policy file itself.
    expect(fake.comments.map((comment) => comment.path).sort()).toEqual(['.guardrail.yml', 'src/key.ts']);
    expect(JSON.stringify(fake.writes)).not.toContain(awsKey);
  });
});
