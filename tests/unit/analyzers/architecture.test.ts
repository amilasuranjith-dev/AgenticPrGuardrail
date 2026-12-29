import { afterAll, describe, expect, it } from 'vitest';
import { createParser } from '../../../src/adapters/parser/worker_pool.js';
import { analyzeArchitecture, layerOf } from '../../../src/core/analyzers/architecture_analyzer.js';
import { analyzePolicyChanges } from '../../../src/core/analyzers/policy_change_analyzer.js';
import type { PathAlias } from '../../../src/core/languages/resolve.js';
import type { Finding, Policy } from '../../../src/domain/types.js';
import type { FileSummary } from '../../../src/ports/language_adapter.js';

const parser = createParser({ timeoutMs: 10_000, workerUrl: null });
afterAll(() => parser.close());

const policy: Policy = {
  version: 1,
  layers: {
    domain: { paths: ['src/domain/**'], allow: [] },
    adapters: { paths: ['src/adapters/**'], allow: ['domain'] },
  },
  restricted_imports: {
    process_start: {
      packages: ['node:child_process'],
      except_paths: ['src/adapters/**'],
      message: 'Only adapters may start a process.',
    },
  },
  rules: { GR_ARCH_LAYER_VIOLATION: { mode: 'enforce' } },
};

const run: Finding['run'] = {
  run_id: 'run_test',
  base_sha: 'a'.repeat(40),
  head_sha: 'b'.repeat(40),
  policy_hash: 'c'.repeat(64),
  model_alias: null,
  prompt_version: null,
};

async function summarize(path: string, text: string): Promise<FileSummary> {
  const result = await parser.summarize({ path, text });
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

interface Change {
  readonly head: Readonly<Record<string, string>>;
  readonly base?: Readonly<Record<string, string>>;
  /** Other files of the repository. */
  readonly others?: Readonly<Record<string, string>>;
  readonly aliases?: readonly PathAlias[];
}

async function analyze(change: Change) {
  const all = { ...change.others, ...change.base, ...change.head };
  const previousFiles = new Map<string, FileSummary>();
  for (const [path, text] of Object.entries(change.base ?? {})) previousFiles.set(path, await summarize(path, text));
  const files = await Promise.all(Object.entries(change.head).map(([path, text]) => summarize(path, text)));
  const result = await analyzeArchitecture({
    files,
    previousFiles,
    repository: { tracked: new Set(Object.keys(all)), aliases: change.aliases ?? [] },
    load: async (path) => {
      const text = all[path];
      return text === undefined ? null : summarize(path, text);
    },
    policy,
    run,
    nowMs: 0,
  });
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

const adapter = { 'src/adapters/db.ts': 'export const db = 1;\n' };

describe('architecture rules', () => {
  it('blocks a new forbidden import with full confidence', async () => {
    const { findings } = await analyze({
      head: { 'src/domain/a.ts': "import { db } from '../adapters/db.js';\n" },
      others: adapter,
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      rule_id: 'GR_ARCH_LAYER_VIOLATION',
      confidence: 1,
      disposition: 'blocking',
      location: { path: 'src/domain/a.ts', start_line: 1 },
    });
  });

  it('does not block an import that was already there', async () => {
    const text = "import { db } from '../adapters/db.js';\n";
    const result = await analyze({
      base: { 'src/domain/a.ts': text },
      head: { 'src/domain/a.ts': `${text}export const b = 2;\n` },
      others: adapter,
    });
    expect(result).toEqual({ findings: [], existing: 1 });
  });

  it.each([
    ['a path alias', "import { db } from '@/adapters/db';\n"],
    ['a type only import', "import type { db } from '../adapters/db.js';\n"],
    ['a dynamic import', "export const load = () => import('../adapters/db.js');\n"],
    ['a re-export', "export * from '../adapters/db.js';\n"],
  ])('sees %s', async (_name, text) => {
    const { findings } = await analyze({
      head: { 'src/domain/a.ts': text },
      others: adapter,
      aliases: [{ pattern: '@/*', targets: ['src/*'] }],
    });
    expect(findings.map((finding) => finding.rule_id)).toEqual(['GR_ARCH_LAYER_VIOLATION']);
  });

  it('follows a Python relative import', async () => {
    const { findings } = await analyze({
      head: { 'src/domain/a.py': 'from ..adapters import db\n' },
      others: { 'src/adapters/db.py': 'db = 1\n' },
    });
    expect(findings.map((finding) => finding.rule_id)).toEqual(['GR_ARCH_LAYER_VIOLATION']);
  });

  it('follows a barrel file that has no layer', async () => {
    const { findings } = await analyze({
      head: { 'src/domain/a.ts': "import { db } from '../shared/index.js';\n" },
      others: { ...adapter, 'src/shared/index.ts': "export * from '../adapters/db.js';\n" },
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]?.message).toContain('src/shared/index.ts -> src/adapters/db.ts');
  });

  it('reports a restricted package outside its allowed paths', async () => {
    const { findings } = await analyze({
      head: {
        'src/domain/a.ts': "import { spawn } from 'child_process';\n",
        'src/adapters/b.ts': "import { spawn } from 'node:child_process';\n",
      },
    });
    expect(findings.map((finding) => [finding.rule_id, finding.location.path])).toEqual([
      ['GR_ARCH_RESTRICTED_IMPORT', 'src/domain/a.ts'],
    ]);
  });

  it('allows imports inside a layer and towards an allowed layer', async () => {
    const { findings } = await analyze({
      head: { 'src/adapters/b.ts': "import './db.js';\nimport '../domain/a.js';\n" },
      others: { ...adapter, 'src/domain/a.ts': 'export {};\n' },
    });
    expect(findings).toEqual([]);
  });

  it('takes the most specific layer and refuses a tie', () => {
    const nested: Policy = {
      version: 1,
      layers: { all: { paths: ['src/**'] }, domain: { paths: ['src/domain/**'] } },
    };
    expect(layerOf('src/domain/a.ts', nested)).toEqual({ ok: true, value: 'domain' });
    const tied: Policy = { version: 1, layers: { one: { paths: ['src/**'] }, two: { paths: ['src/**'] } } };
    expect(layerOf('src/a.ts', tied).ok).toBe(false);
  });
});

describe('policy changes', () => {
  it('always reports a change to the policy or a workflow', () => {
    const findings = analyzePolicyChanges({
      files: ['.guardrail.yml', '.github/workflows/ci.yml', 'src/a.ts'].map((path) => ({
        path,
        previousPath: null,
        status: 'modified',
        line: 1,
        side: 'RIGHT',
      })),
      policy: { version: 1, rules: { GR_POLICY_CHANGE: { mode: 'off' } } },
      run,
      nowMs: 0,
    });
    expect(findings.map((finding) => [finding.location.path, finding.disposition])).toEqual([
      ['.guardrail.yml', 'advisory'],
      ['.github/workflows/ci.yml', 'advisory'],
    ]);
  });
});
