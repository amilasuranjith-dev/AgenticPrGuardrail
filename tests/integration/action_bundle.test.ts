import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../..', import.meta.url));
const first = mkdtempSync(join(tmpdir(), 'guardrail-action-a-'));
const second = mkdtempSync(join(tmpdir(), 'guardrail-action-b-'));

beforeAll(() => {
  for (const out of [first, second]) {
    execFileSync(process.execPath, [join(root, 'scripts', 'build_action.mjs'), out], { cwd: root, stdio: 'pipe' });
    // In the repository, package.json says that dist/ holds ES modules.
    writeFileSync(join(out, 'package.json'), '{"type":"module"}\n');
  }
}, 60_000);

afterAll(() => {
  for (const out of [first, second]) rmSync(out, { recursive: true, force: true });
});

describe('action bundle', () => {
  it('is the same bytes when built twice', () => {
    for (const file of ['action.js', 'parse_worker.js']) {
      expect(readFileSync(join(first, file)).equals(readFileSync(join(second, file)))).toBe(true);
    }
    expect(readdirSync(join(first, 'grammars'))).toContain('tree-sitter-typescript.wasm');
  });

  it('runs with no install step and refuses pull_request_target', () => {
    const run = spawnSync(process.execPath, [join(first, 'action.js')], {
      cwd: first,
      encoding: 'utf8',
      env: { PATH: process.env['PATH'], SystemRoot: process.env['SystemRoot'], GITHUB_EVENT_NAME: 'pull_request_target' },
    });
    expect(run.status).toBe(2);
    expect(run.stderr).toContain('pull_request_target');
  });

  it('is what action.yml runs, on node24', () => {
    const action = readFileSync(join(root, 'action.yml'), 'utf8');
    expect(action).toContain('using: node24');
    expect(action).toContain('main: dist/action.js');
  });
});
