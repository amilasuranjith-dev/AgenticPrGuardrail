import { cpSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createScan } from '../../src/composition/create_scan.js';
import type { RunReport } from '../../src/ports/reporter.js';
import { GitRepo } from '../support/git_repo.js';

const project = fileURLToPath(new URL('../..', import.meta.url));
const repo = GitRepo.create();

beforeAll(() => {
  cpSync(join(project, 'src'), join(repo.dir, 'src'), { recursive: true });
  cpSync(join(project, '.guardrail.yml'), join(repo.dir, '.guardrail.yml'));
  repo.git('add', '-A');
});

afterAll(() => {
  repo.remove();
});

async function scan(): Promise<RunReport> {
  const result = await createScan({ cwd: repo.dir, format: 'json', write: () => {} }).run({ source: 'staged' });
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

const architecture = (report: RunReport): string[] =>
  report.findings
    .filter((finding) => finding.rule_id.startsWith('GR_ARCH_'))
    .map((finding) => `${finding.rule_id} ${finding.location.path} ${finding.disposition}`);

describe('self scan', () => {
  it('finds no architecture violation in our own source', async () => {
    const report = await scan();
    expect(report.policySource).toBe('.guardrail.yml');
    expect(report.failed).toBe(false);
    expect(architecture(report)).toEqual([]);
  });

  it('blocks a forbidden import that is added', async () => {
    repo.git('commit', '--quiet', '-m', 'base');
    repo.write('src/domain/bad.ts', "import '../adapters/git/git_source.js';\n");
    repo.git('add', '-A');
    expect(architecture(await scan())).toEqual(['GR_ARCH_LAYER_VIOLATION src/domain/bad.ts blocking']);
  });

  it('stops on a policy that cannot be used', async () => {
    repo.write('.guardrail.yml', 'version: 1\nreviw: {}\n');
    repo.git('add', '-A');
    const result = await createScan({ cwd: repo.dir, format: 'json', write: () => {} }).run({ source: 'staged' });
    expect(result).toMatchObject({ ok: false });
    expect(!result.ok && result.error.message).toContain('.guardrail.yml:2:');
  });
});
