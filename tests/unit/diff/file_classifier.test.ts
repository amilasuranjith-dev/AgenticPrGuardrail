import { describe, expect, it } from 'vitest';
import { classifyFile, matchesGlob, type FileClass } from '../../../src/core/diff/file_classifier.js';

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const CODE = bytes('const a = 1;\n');

describe('classifyFile', () => {
  it.each<[string, FileClass]>([
    ['src/app.ts', 'source'],
    ['config/settings.yaml', 'config'],
    ['.env.local', 'config'],
    ['package-lock.json', 'lockfile'],
    ['api/poetry.lock', 'lockfile'],
    ['dist/bundle.js', 'generated'],
    ['web/app.min.js', 'generated'],
    ['node_modules/x/index.js', 'vendored'],
    ['vendor/lib.go', 'vendored'],
  ])('%s is %s', (path, expected) => {
    expect(classifyFile(path, CODE, CODE.length)).toBe(expected);
  });

  it('finds binary content, generated markers, long lines and large files', () => {
    expect(classifyFile('a.ts', new Uint8Array([1, 0, 2]), 3)).toBe('binary');
    expect(classifyFile('a.ts', bytes('// @generated\n'), 14)).toBe('generated');
    expect(classifyFile('a.ts', bytes('x'.repeat(2000)), 2000)).toBe('generated');
    expect(classifyFile('a.ts', CODE, 2 * 1024 * 1024)).toBe('oversized');
    expect(classifyFile('a.ts', bytes('\n'.repeat(20_001)), 20_001)).toBe('oversized');
  });

  it('honors ignored paths', () => {
    expect(classifyFile('docs/a/b.md', CODE, 1, { ignorePaths: ['docs/**'] })).toBe('ignored');
  });
});

describe('matchesGlob', () => {
  it.each([
    ['**/*.ts', 'a.ts', true],
    ['**/*.ts', 'src/a/b.ts', true],
    ['src/*', 'src/a/b', false],
    ['src/**/x?.js', 'src/x1.js', true],
    ['*.md', 'a.txt', false],
  ])('%s and %s', (pattern, path, expected) => {
    expect(matchesGlob(pattern, path)).toBe(expected);
  });
});
