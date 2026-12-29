import { describe, expect, it } from 'vitest';
import { AnchorBook } from '../../src/core/context/pack_builder.js';
import { runReadTool, type RepoView } from '../../src/core/context/tools.js';
import { SecretRedactor } from '../../src/core/secrets/redactor.js';
import { awsKey } from '../support/fake_secrets.js';

const reads: string[] = [];
const view: RepoView = {
  commitSha: 'a'.repeat(40),
  paths: new Set(['src/a.ts', '.env', 'config/.env.prod', 'private/keys.ts', 'link.ts', 'dir/inside.ts']),
  symlinks: new Set(['link.ts', 'dir']),
  neverSend: ['private/**'],
  summaries: new Map(),
  guardNames: [],
  read: async (path) => {
    reads.push(path);
    return `const key = "${awsKey}";`;
  },
};

const read = (path: string) =>
  runReadTool(view, new SecretRedactor(), new AnchorBook(), 'read_range', { path, start_line: 1, end_line: 5 });

describe('read tools stay inside the reviewed repository', () => {
  it.each([
    '../secret.txt',
    'src/../../secret.txt',
    '/etc/passwd',
    'C:/Windows/win.ini',
    'src\\a.ts',
    './src/a.ts',
    '.env',
    'config/.env.prod',
    'private/keys.ts',
    'link.ts',
    'dir/inside.ts',
    'not/tracked.ts',
  ])('refuses %s without reading', async (path) => {
    reads.length = 0;
    expect((await read(path)).ok).toBe(false);
    expect(reads).toEqual([]);
  });

  it('redacts what it reads', async () => {
    const result = await read('src/a.ts');
    expect(result.ok).toBe(true);
    expect(JSON.stringify(result)).not.toContain(awsKey);
  });

  it('refuses a tool it does not have', async () => {
    const result = await runReadTool(view, new SecretRedactor(), new AnchorBook(), 'run_shell', { name: 'x' });
    expect(result.ok).toBe(false);
  });
});
