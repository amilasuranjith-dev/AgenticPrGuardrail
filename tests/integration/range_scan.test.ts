import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { GitCliSource } from '../../src/adapters/git/git_source.js';
import { createScan } from '../../src/composition/create_scan.js';
import type { ChangeRequest } from '../../src/ports/git_source.js';
import type { RunReport } from '../../src/ports/reporter.js';
import { awsKey } from '../support/fake_secrets.js';
import { GitRepo } from '../support/git_repo.js';

const repos: GitRepo[] = [];

function createRepo(): GitRepo {
  const repo = GitRepo.create();
  repos.push(repo);
  return repo;
}

afterEach(() => {
  for (const repo of repos.splice(0)) repo.remove();
});

async function scan(repo: GitRepo, request: ChangeRequest): Promise<RunReport> {
  const result = await createScan({ cwd: repo.dir, format: 'json', write: () => {} }).run(request);
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

const leak = `export const key = '${awsKey}';\n`;
const where = (report: RunReport): string[] =>
  report.findings.map((finding) => `${finding.location.path}:${finding.location.start_line}`);

describe('staged scan', () => {
  it('reports only staged content, also before the first commit', async () => {
    const repo = createRepo();
    repo.write('staged.ts', `\n${leak}`);
    repo.git('add', 'staged.ts');
    repo.write('unstaged.ts', leak);
    expect(where(await scan(repo, { source: 'staged' }))).toEqual(['staged.ts:2']);
  });

  it('scans lockfiles, vendored files and files that attributes mark as binary', async () => {
    const repo = createRepo();
    repo.write('.gitattributes', '*.ts -diff\n');
    repo.write('package-lock.json', leak);
    repo.write('vendor/a.js', leak);
    repo.write('hidden.ts', leak);
    repo.write('image.bin', new Uint8Array([0, 1, 2, 10]));
    repo.git('add', '-A');
    const report = await scan(repo, { source: 'staged' });
    expect(where(report).sort()).toEqual(['hidden.ts:1', 'package-lock.json:1', 'vendor/a.js:1']);
    expect(report.skipped).toEqual([{ path: 'image.bin', reason: 'binary' }]);
  });

  it('is safe with a file name that looks like an option', async () => {
    const repo = createRepo();
    repo.write('--output=x.ts', leak);
    repo.git('add', '-A');
    expect(where(await scan(repo, { source: 'staged' }))).toEqual(['--output=x.ts:1']);
  });
});

describe('range scan', () => {
  it('starts at the merge base, so newer commits on the base give nothing', async () => {
    const repo = createRepo();
    repo.commit('a.ts', 'export {};\n');
    repo.git('checkout', '--quiet', '-b', 'feature');
    repo.commit('feature.ts', leak);
    repo.git('checkout', '--quiet', 'main');
    for (let i = 1; i <= 5; i += 1) repo.commit(`base${i}.ts`, leak);
    repo.git('checkout', '--quiet', 'feature');

    const report = await scan(repo, { source: 'range', baseRef: 'main' });
    expect(where(report)).toEqual(['feature.ts:1']);
    expect(report.baseSha).toBe(repo.git('merge-base', 'main', 'feature').trim());
    expect(report.headSha).toBe(repo.git('rev-parse', 'HEAD').trim());
  });

  it('reads blob content at the exact commit', async () => {
    const repo = createRepo();
    repo.commit('a.txt', 'first\n');
    const first = repo.git('rev-parse', 'HEAD').trim();
    repo.commit('a.txt', 'second\n');
    const content = await new GitCliSource(repo.dir).readFile(first, 'a.txt');
    expect(content.ok && new TextDecoder().decode(content.value)).toBe('first\n');
  });

  it('rejects an unknown ref and an option used as a ref', async () => {
    const repo = createRepo();
    repo.commit('a.ts', 'export {};\n');
    for (const baseRef of ['nope', '--output=x']) {
      const result = await new GitCliSource(repo.dir).readChange({ source: 'range', baseRef });
      expect(result).toMatchObject({ ok: false, error: { kind: 'unknown_ref' } });
    }
  });
});

describe('shallow clone', () => {
  function shallowClone(origin: GitRepo): GitRepo {
    const parent = createRepo();
    parent.git('clone', '--quiet', '--depth=1', '--no-single-branch', pathToFileURL(origin.dir).href, 'copy');
    return new GitRepo(join(parent.dir, 'copy'));
  }

  it('fetches more history to find the merge base', async () => {
    const origin = createRepo();
    origin.commit('a.ts', 'export {};\n');
    origin.git('checkout', '--quiet', '-b', 'feature');
    origin.commit('feature.ts', leak);
    origin.commit('other.ts', 'export {};\n');
    origin.git('checkout', '--quiet', 'main');
    origin.commit('b.ts', 'export {};\n');
    origin.commit('c.ts', 'export {};\n');

    const clone = shallowClone(origin);
    const report = await scan(clone, { source: 'range', baseRef: 'origin/main', headRef: 'origin/feature' });
    expect(where(report)).toEqual(['feature.ts:1']);
  });

  it('gives a clear error after three fetches', async () => {
    const origin = createRepo();
    origin.commit('a.ts', 'export {};\n');
    origin.commit('b.ts', 'export {};\n');
    origin.git('checkout', '--quiet', '--orphan', 'unrelated');
    origin.commit('c.ts', 'export {};\n');
    origin.git('checkout', '--quiet', 'main');

    const clone = shallowClone(origin);
    const result = await new GitCliSource(clone.dir).readChange({
      source: 'range',
      baseRef: 'origin/unrelated',
    });
    expect(result).toMatchObject({ ok: false, error: { kind: 'no_merge_base' } });
    expect(!result.ok && result.error.message).toContain('50, 200, 1000');
  });
});
