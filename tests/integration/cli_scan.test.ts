import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { awsKey } from '../support/fake_secrets.js';
import { GitRepo } from '../support/git_repo.js';

const out = mkdtempSync(join(tmpdir(), 'guardrail-cli-'));
const cli = join(out, 'cli.mjs');
const repos: GitRepo[] = [];

beforeAll(async () => {
  await build({
    entryPoints: [fileURLToPath(new URL('../../src/cli/main.ts', import.meta.url))],
    outfile: cli,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    // The same banner as scripts/build.mjs.
    banner: {
      js: "import { createRequire as __createRequire } from 'node:module';\nconst require = __createRequire(import.meta.url);",
    },
  });
});

afterEach(() => {
  for (const repo of repos.splice(0)) repo.remove();
});

afterAll(() => {
  rmSync(out, { recursive: true, force: true });
});

function createRepo(): GitRepo {
  const repo = GitRepo.create();
  repos.push(repo);
  return repo;
}

function guardrail(cwd: string, ...args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_CEILING_DIRECTORIES: tmpdir() },
  });
}

describe('guardrail scan', () => {
  it('exits 0 when nothing is staged', () => {
    const run = guardrail(createRepo().dir, 'scan', 'source=staged');
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('Nothing to check');
    expect(run.stderr).toBe('');
  });

  it('exits 0 for a clean change and says which rules are off', () => {
    const repo = createRepo();
    repo.write('a.ts', 'export const a = 1;\n');
    repo.git('add', '-A');
    const run = guardrail(repo.dir, 'scan', 'source=staged');
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('No findings in the checked categories. 1 file checked');
    expect(run.stdout).toContain('Architecture rules are off');
  });

  it('exits 1 for a staged AWS key and masks it', () => {
    const repo = createRepo();
    repo.write('src/config/aws.ts', `export const key = '${awsKey}';\n`);
    repo.git('add', '-A');
    const run = guardrail(repo.dir, 'scan', 'source=staged');
    expect(run.status).toBe(1);
    expect(run.stdout).toContain('src/config/aws.ts:1  CRITICAL  Provider secret (AWS access key)');
    expect(run.stdout).toContain(`${awsKey.slice(0, 4)}****`);
    expect(run.stdout + run.stderr).not.toContain(awsKey.slice(0, 8));
  });

  it('writes JSON that parses without cleaning', () => {
    const repo = createRepo();
    repo.write('a.ts', `export const key = '${awsKey}';\n`);
    repo.git('add', '-A');
    const run = guardrail(repo.dir, 'scan', 'source=staged', 'format=json');
    const report = JSON.parse(run.stdout) as { findings: Array<{ rule_id: string }> };
    expect(run.status).toBe(1);
    expect(report.findings.map((finding) => finding.rule_id)).toEqual(['GR_SECRET_AWS_ACCESS_KEY']);
    expect(run.stdout).not.toContain(awsKey);
  });

  it('exits 2 outside a git repository', () => {
    const run = guardrail(out, 'scan', 'source=staged');
    expect(run.status).toBe(2);
    expect(run.stdout).toBe('');
    expect(run.stderr).toContain('not a git repository');
  });

  it.each([
    [['scan', 'sorce=staged'], 'Did you mean "source"?'],
    [['scan', 'source=stage'], 'Did you mean "staged"?'],
    [['scna'], 'Did you mean "scan"?'],
    [['scan', 'format'], 'needs a value'],
  ])('exits 2 for %j', (args, message) => {
    const run = guardrail(out, ...args);
    expect(run.status).toBe(2);
    expect(run.stdout).toBe('');
    expect(run.stderr).toContain(message);
  });
});
