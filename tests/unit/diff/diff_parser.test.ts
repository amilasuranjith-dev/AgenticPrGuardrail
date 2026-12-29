import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createAnchors } from '../../../src/core/diff/anchors.js';
import { parseDiff, type DiffFile } from '../../../src/core/diff/diff_parser.js';
import { GitRepo } from '../../support/git_repo.js';

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

function parse(text: string): DiffFile[] {
  const result = parseDiff(bytes(text));
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

const split = (content: string): string[] => content.split('\n').map((line) => line.replace(/\r$/, ''));

function expectLinesToMatch(file: DiffFile, before: string, after: string): void {
  const oldLines = split(before);
  const newLines = split(after);
  for (const line of file.hunks.flatMap((hunk) => hunk.lines)) {
    if (line.oldLine !== null) expect(oldLines[line.oldLine - 1]).toBe(line.text);
    if (line.newLine !== null) expect(newLines[line.newLine - 1]).toBe(line.text);
  }
}

// 5 operations, 2 line endings, 2 endings of the file, 2 path styles: 40 cases made by git.
const CASES = ['edit', 'two_hunks', 'rename', 'delete', 'add'].flatMap((operation) =>
  ['\n', '\r\n'].flatMap((eol) =>
    [true, false].flatMap((finalNewline) =>
      ['src/plain.txt', 'src dir/caf\u00e9 file.txt'].map((path) => ({ operation, eol, finalNewline, path })),
    ),
  ),
);

describe('parseDiff against git', () => {
  it.each(CASES)('$operation $path eol=$eol final=$finalNewline', ({ operation, eol, finalNewline, path }) => {
    const repo = GitRepo.create();
    try {
      const content = (lines: string[]): string => lines.join(eol) + (finalNewline ? eol : '');
      const lines = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`);
      const changed = [...lines];
      changed[1] = 'changed near the top';
      if (operation === 'two_hunks') changed.splice(24, 1, 'first new', 'second new');

      const before = operation === 'add' ? '' : content(lines);
      const after = operation === 'delete' ? '' : content(operation === 'add' ? lines : changed);
      const target = operation === 'rename' ? `${path}.moved` : path;

      if (operation === 'add') repo.commit('keep.txt', 'x\n');
      else repo.commit(path, before);
      if (operation === 'delete') unlinkSync(join(repo.dir, path));
      else {
        if (operation === 'rename') renameSync(join(repo.dir, path), join(repo.dir, target));
        repo.write(target, after);
      }
      repo.git('add', '-A');

      const files = parse(
        repo.git('diff', '--cached', '--find-renames', '--src-prefix=a/', '--dst-prefix=b/'),
      );
      expect(files).toHaveLength(1);
      const file = files[0] as DiffFile;
      expect(file.path).toBe(target);
      expect(file.previousPath).toBe(operation === 'rename' ? path : null);
      expect(file.hunks.length).toBe(operation === 'two_hunks' ? 2 : 1);
      expectLinesToMatch(file, before, after);
      const last = file.hunks.at(-1)?.lines.at(-1);
      if (operation === 'add' || operation === 'delete') expect(last?.noNewline).toBe(!finalNewline);
    } finally {
      repo.remove();
    }
  });

  it('matches every line for random edits', () => {
    const repo = new GitRepo();
    const line = fc.constantFrom('a', 'b', '', '--- a/x', '+++ b/x', '@@ -1 +1 @@', 'diff --git a/x b/x', '\\ end');
    const file = fc.array(line, { minLength: 1, maxLength: 30 });
    try {
      fc.assert(
        fc.property(file, file, (oldLines, newLines) => {
          const before = `${oldLines.join('\n')}\n`;
          const after = `${newLines.join('\n')}\n`;
          repo.write('old.txt', before);
          repo.write('new.txt', after);
          const diff = spawnSync(
            'git',
            ['-c', 'core.autocrlf=false', 'diff', '--no-index', '--src-prefix=a/', '--dst-prefix=b/', 'old.txt', 'new.txt'],
            { cwd: repo.dir, encoding: 'utf8' },
          ).stdout;
          for (const parsed of parse(diff)) expectLinesToMatch(parsed, before, after);
        }),
        { numRuns: 30 },
      );
    } finally {
      repo.remove();
    }
  });
});

const HEADER = 'diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n';

describe('parseDiff', () => {
  it('returns no files for an empty diff', () => {
    expect(parse('')).toEqual([]);
  });

  it('reads quoted paths with octal escapes', () => {
    const [file] = parse(
      'diff --git "a/caf\\303\\251.txt" "b/caf\\303\\251.txt"\nnew file mode 100644\nindex 0000000..e69de29\n',
    );
    expect(file).toMatchObject({ path: 'caf\u00e9.txt', status: 'added', hunks: [] });
  });

  it('keeps content that looks like a header as content', () => {
    const [file, ...others] = parse(`${HEADER}@@ -0,0 +1,3 @@\n+diff --git a/x b/x\n+--- a/x\n+@@ -1 +1 @@\n`);
    expect(others).toEqual([]);
    expect(file?.hunks[0]?.lines.map((item) => item.text)).toEqual(['diff --git a/x b/x', '--- a/x', '@@ -1 +1 @@']);
  });

  it.each([
    'not a diff\n',
    `${HEADER}@@ -1 +1 @@\n-a\n`,
    `${HEADER}@@ -1 +1 @@\n?a\n+b\n`,
    `${HEADER}@@ broken @@\n`,
    'diff --git a/x b/x\nsurprise header\n',
    'diff --git "a/x b/x\n',
  ])('returns an error for broken input %j', (input) => {
    expect(parseDiff(bytes(input)).ok).toBe(false);
  });

  it.each(['../out.txt', 'a/../../out.txt', '/etc/passwd', 'C:/x', '.git/config'])('refuses the path %s', (path) => {
    const result = parseDiff(bytes(`diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -0,0 +1 @@\n+x\n`));
    expect(result.ok).toBe(false);
  });

  it('never throws on random input', () => {
    fc.assert(
      fc.property(fc.string(), (noise) => {
        expect(() => parseDiff(bytes(`diff --git a/x b/x\n${noise}`))).not.toThrow();
      }),
    );
  });

  it('reads a real git diff of a mode change', () => {
    const repo = GitRepo.create();
    try {
      repo.commit('run.sh', 'echo\n');
      repo.git('update-index', '--chmod=+x', 'run.sh');
      const [file] = parse(execFileSync('git', ['diff', '--cached', '--src-prefix=a/', '--dst-prefix=b/'], { cwd: repo.dir, encoding: 'utf8' }));
      expect(file).toMatchObject({ path: 'run.sh', status: 'mode_changed' });
      expect(readFileSync(join(repo.dir, 'run.sh'), 'utf8')).toBe('echo\n');
    } finally {
      repo.remove();
    }
  });
});

describe('createAnchors', () => {
  it('numbers changed lines with L and context lines with C', () => {
    const [file] = parse(`${HEADER}@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three\n`);
    expect(createAnchors(file as DiffFile).map(({ id, side, line }) => ({ id, side, line }))).toEqual([
      { id: 'C0001', side: 'RIGHT', line: 1 },
      { id: 'L0001', side: 'LEFT', line: 2 },
      { id: 'L0002', side: 'RIGHT', line: 2 },
      { id: 'C0002', side: 'RIGHT', line: 3 },
    ]);
  });
});
