import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { createParser } from '../../src/adapters/parser/worker_pool.js';
import type { FileSummary } from '../../src/ports/language_adapter.js';
import { awsKey } from '../support/fake_secrets.js';

const parser = createParser({ timeoutMs: 10_000 });
const temporary = mkdtempSync(join(tmpdir(), 'guardrail-parser-'));

afterAll(async () => {
  await parser.close();
  rmSync(temporary, { recursive: true, force: true });
});

async function summarize(path: string, text: string): Promise<FileSummary> {
  const result = await parser.summarize({ path, text });
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

describe('parser', () => {
  it('extracts TypeScript symbols, imports, calls and guards', async () => {
    const summary = await summarize(
      'src/a.ts',
      [
        "import type { User } from './types.js';",
        "import { db } from '@/db';",
        'export async function find(id: string) {',
        "  if (!id) throw new Error('missing');",
        "  return db.query('select * from users where id = ' + id);",
        '}',
      ].join('\n'),
    );
    expect(summary.symbols.map((s) => s.name)).toEqual(['find']);
    expect(summary.imports.map((i) => [i.specifier, i.typeOnly])).toEqual([
      ['./types.js', true],
      ['@/db', false],
    ]);
    const query = summary.calls.find((c) => c.callee === 'db.query');
    expect(query?.enclosingSymbol).toBe('find');
    expect(query?.argumentTexts).toEqual(['<sql> + id']);
    expect(summary.guards.map((g) => g.text)).toEqual(['(!id)']);
  });

  it('reads TSX and JavaScript', async () => {
    const tsx = await summarize('a.tsx', 'export const V = (p: { h: string }) => <div dangerouslySetInnerHTML={{ __html: p.h }} />;');
    expect(tsx.assignments.map((a) => a.target)).toContain('dangerouslySetInnerHTML');
    const js = await summarize('a.cjs', "const x = require('node:fs');\nmodule.exports = () => x.readFileSync('a');");
    expect(js.imports.map((i) => i.specifier)).toEqual(['node:fs']);
  });

  it('extracts Python', async () => {
    const summary = await summarize(
      'app/views.py',
      [
        'from .models import User',
        'import os',
        'class View:',
        '    @login_required',
        '    def get(self, request):',
        '        os.system(f"ls {request.GET[\'d\']}")',
      ].join('\n'),
    );
    expect(summary.imports.map((i) => i.specifier)).toEqual(['.models', 'os']);
    expect(summary.symbols.map((s) => s.name)).toEqual(['View', 'View.get']);
    expect(summary.symbols[1]?.decorators).toEqual(['login_required']);
    expect(summary.calls[0]?.callee).toBe('os.system');
    expect(summary.calls[0]?.argumentTexts[0]).toContain('{request.GET[<str>]}');
  });

  it('keeps a healthy function beside a broken one', async () => {
    const summary = await summarize('b.js', 'function good() { return run(a); }\n\nfunction broken( {\n');
    expect(summary.syntaxErrors.length).toBeGreaterThan(0);
    expect(summary.symbols.map((s) => s.name)).toContain('good');
  });

  it('never keeps a literal value', async () => {
    const secret = awsKey;
    const sources: [string, string][] = [
      ['s.ts', `const key = '${secret}';\nsend(\`t ${secret} \${key}\`, 987654321, { k: "${secret}" }); // ${secret}`],
      ['s.py', `key = "${secret}"\nsend(f"{key} ${secret}", 987654321)  # ${secret}`],
    ];
    for (const [path, text] of sources) {
      const json = JSON.stringify(await summarize(path, text));
      expect(json).not.toContain(secret);
      expect(json).not.toContain('987654321');
    }
  });

  it('fails a file that passes the time limit', async () => {
    const slow = createParser({ timeoutMs: 0 });
    const result = await slow.summarize({ path: 'big.js', text: 'f(a);\n'.repeat(20_000) });
    expect(result).toMatchObject({ ok: false, error: { kind: 'timeout' } });
  });

  it('refuses a grammar with a wrong checksum', async () => {
    const tampered = createParser({
      checksums: { 'web-tree-sitter.wasm': '0'.repeat(64), 'tree-sitter-javascript.wasm': '0'.repeat(64) },
    });
    const result = await tampered.summarize({ path: 'a.js', text: 'a();' });
    expect(result).toMatchObject({ ok: false, error: { kind: 'parse_failed' } });
    expect(result.ok ? '' : result.error.message).toContain('checksum');
  });

  it('reports a worker crash and carries on', async () => {
    const script = join(temporary, 'crash.mjs');
    writeFileSync(script, "import { parentPort } from 'node:worker_threads';\nparentPort.on('message', () => process.exit(1));\n");
    const crashing = createParser({ workerUrl: pathToFileURL(script), size: 1 });
    try {
      const file = { path: 'a.js', text: 'a();' };
      for (const result of await Promise.all([crashing.summarize(file), crashing.summarize(file)])) {
        expect(result).toMatchObject({ ok: false, error: { kind: 'parse_failed' } });
      }
    } finally {
      await crashing.close();
    }
  });

  it('holds memory flat over 50 rounds', async () => {
    const text = 'export function f(a) { return g(a, "x"); }\n'.repeat(500);
    await summarize('m.js', text);
    const before = process.memoryUsage().rss;
    for (let round = 0; round < 50; round += 1) await summarize('m.js', text);
    expect(process.memoryUsage().rss - before).toBeLessThan(200 * 1024 * 1024);
  });
});
