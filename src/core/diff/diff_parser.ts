import { err, ok, type Result } from '../../domain/result.js';

export type LineKind = 'added' | 'removed' | 'context';

export interface DiffLine {
  readonly kind: LineKind;
  readonly oldLine: number | null;
  readonly newLine: number | null;
  /** Without the marker and without a trailing carriage return. */
  readonly text: string;
  readonly noNewline: boolean;
}

export interface DiffHunk {
  readonly id: number;
  readonly oldStart: number;
  readonly oldCount: number;
  readonly newStart: number;
  readonly newCount: number;
  readonly lines: readonly DiffLine[];
}

export type FileStatus = 'added' | 'modified' | 'deleted' | 'renamed' | 'copied' | 'mode_changed';

export interface DiffFile {
  /** The new path, or the old path for a deleted file. */
  readonly path: string;
  readonly previousPath: string | null;
  readonly status: FileStatus;
  readonly submodule: boolean;
  readonly hunks: readonly DiffHunk[];
}

export interface DiffError {
  readonly path: string | null;
  readonly message: string;
}

class Broken extends Error {}

const HUNK_HEADER = /^@@ -(\d{1,9})(?:,(\d{1,9}))? \+(\d{1,9})(?:,(\d{1,9}))? @@/;
const IGNORED_HEADER = /^(?:index |similarity index |dissimilarity index |Binary files |old mode |new mode )/;

const ESCAPES: Readonly<Record<string, number>> = {
  a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92,
};

/** Reads a path that git wrote in double quotes, where other bytes are octal escapes. */
function unquote(value: string): string {
  if (!value.startsWith('"')) return value;
  if (value.length < 2 || !value.endsWith('"')) throw new Broken('bad quoted path');
  const encoder = new TextEncoder();
  const bytes: number[] = [];
  const body = value.slice(1, -1);
  for (let i = 0; i < body.length; i += 1) {
    const char = String.fromCodePoint(body.codePointAt(i) as number);
    if (char !== '\\') {
      bytes.push(...encoder.encode(char));
      i += char.length - 1;
      continue;
    }
    const octal = /^[0-7]{3}/.exec(body.slice(i + 1, i + 4))?.[0];
    if (octal) {
      bytes.push(parseInt(octal, 8));
      i += 3;
      continue;
    }
    const escaped = ESCAPES[body[i + 1] ?? ''];
    if (escaped === undefined) throw new Broken('bad escape in quoted path');
    bytes.push(escaped);
    i += 1;
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

export function isSafePath(path: string): boolean {
  if (path === '' || path.includes('\0') || /^(?:[\\/]|[A-Za-z]:)/.test(path)) return false;
  return path
    .split(/[\\/]/)
    .every((part) => part !== '..' && part !== '.' && part.toLowerCase() !== '.git');
}

function stripPrefix(value: string, prefix: 'a/' | 'b/'): string {
  const path = unquote(value);
  if (!path.startsWith(prefix)) throw new Broken('path without the expected prefix');
  return path.slice(prefix.length);
}

/** Paths from the first line, needed only when there are no other path headers. */
function pathsFromGitLine(rest: string): [string, string] | null {
  if (rest.startsWith('"')) {
    const match = /^("(?:[^"\\]|\\.)*") (.+)$/.exec(rest);
    if (!match) return null;
    return [stripPrefix(match[1] as string, 'a/'), stripPrefix(match[2] as string, 'b/')];
  }
  // Without a rename both paths are equal, so the line splits in the middle.
  const half = (rest.length - 1) / 2;
  if (!Number.isInteger(half) || rest[half] !== ' ') return null;
  const left = rest.slice(0, half);
  const right = rest.slice(half + 1);
  if (!left.startsWith('a/') || !right.startsWith('b/') || left.slice(2) !== right.slice(2)) return null;
  return [left.slice(2), right.slice(2)];
}

interface Cursor {
  readonly lines: readonly string[];
  at: number;
}

function parseHunk(cursor: Cursor, id: number): DiffHunk {
  const header = HUNK_HEADER.exec(cursor.lines[cursor.at] ?? '');
  if (!header) throw new Broken('bad hunk header');
  const oldStart = Number(header[1]);
  const oldCount = Number(header[2] ?? 1);
  const newStart = Number(header[3]);
  const newCount = Number(header[4] ?? 1);
  cursor.at += 1;

  const lines: DiffLine[] = [];
  let oldLine = oldStart;
  let newLine = newStart;
  let oldLeft = oldCount;
  let newLeft = newCount;

  const markNoNewline = (): void => {
    const last = lines.pop();
    if (!last) throw new Broken('unexpected no newline marker');
    lines.push({ ...last, noNewline: true });
    cursor.at += 1;
  };

  // The counts decide where a hunk ends, so content that looks like a header stays content.
  while (oldLeft > 0 || newLeft > 0) {
    const raw = cursor.lines[cursor.at];
    if (raw === undefined) throw new Broken('hunk is cut off');
    const marker = raw[0];
    if (marker === '\\') {
      markNoNewline();
      continue;
    }
    const kind: LineKind | null =
      marker === '+' ? 'added' : marker === '-' ? 'removed' : marker === ' ' ? 'context' : null;
    if (kind === null) throw new Broken('unexpected line in hunk');
    if (kind !== 'added') oldLeft -= 1;
    if (kind !== 'removed') newLeft -= 1;
    if (oldLeft < 0 || newLeft < 0) throw new Broken('hunk has more lines than its header says');
    lines.push({
      kind,
      oldLine: kind === 'added' ? null : oldLine++,
      newLine: kind === 'removed' ? null : newLine++,
      text: raw.endsWith('\r') ? raw.slice(1, -1) : raw.slice(1),
      noNewline: false,
    });
    cursor.at += 1;
  }
  if (cursor.lines[cursor.at]?.startsWith('\\')) markNoNewline();

  return { id, oldStart, oldCount, newStart, newCount, lines };
}

function parseFile(cursor: Cursor, named: (path: string) => void): DiffFile {
  const first = cursor.lines[cursor.at] as string;
  if (!first.startsWith('diff --git ')) throw new Broken('expected a file header');
  const gitLine = first.slice('diff --git '.length);
  named(gitLine);
  cursor.at += 1;

  let oldPath: string | null = null;
  let newPath: string | null = null;
  let status: FileStatus | null = null;
  let modeChanged = false;
  let submodule = false;
  const hunks: DiffHunk[] = [];

  while (cursor.at < cursor.lines.length) {
    const line = cursor.lines[cursor.at] as string;
    if (line.startsWith('diff --git ')) break;
    if (line.startsWith('@@ ')) {
      hunks.push(parseHunk(cursor, hunks.length + 1));
      continue;
    }
    if (/^(?:index [^ ]+|(?:new file|deleted file|new|old) mode) 160000$/.test(line)) submodule = true;

    if (line.startsWith('new file mode ')) status = 'added';
    else if (line.startsWith('deleted file mode ')) status = 'deleted';
    else if (line.startsWith('rename from ')) oldPath = unquote(line.slice(12));
    else if (line.startsWith('rename to ')) [newPath, status] = [unquote(line.slice(10)), 'renamed'];
    else if (line.startsWith('copy from ')) oldPath = unquote(line.slice(10));
    else if (line.startsWith('copy to ')) [newPath, status] = [unquote(line.slice(8)), 'copied'];
    else if (line.startsWith('--- ')) {
      // Git ends a path that has spaces with a tab.
      const value = line.slice(4).replace(/\t$/, '');
      if (value !== '/dev/null') oldPath = stripPrefix(value, 'a/');
    } else if (line.startsWith('+++ ')) {
      const value = line.slice(4).replace(/\t$/, '');
      if (value !== '/dev/null') newPath = stripPrefix(value, 'b/');
    } else if (IGNORED_HEADER.test(line)) {
      if (line.startsWith('new mode ')) modeChanged = true;
    } else {
      throw new Broken('unknown header line');
    }
    cursor.at += 1;
  }

  if (oldPath === null && newPath === null) {
    const paths = pathsFromGitLine(gitLine);
    if (!paths) throw new Broken('cannot read the file name');
    [oldPath, newPath] = paths;
  }
  status ??= modeChanged && hunks.length === 0 ? 'mode_changed' : 'modified';

  const path = status === 'deleted' ? (oldPath ?? newPath) : (newPath ?? oldPath);
  const previousPath = status === 'renamed' || status === 'copied' ? oldPath : null;
  if (path === null || !isSafePath(path) || (previousPath !== null && !isSafePath(previousPath))) {
    throw new Broken('path leaves the repository');
  }
  return { path, previousPath, status, submodule, hunks };
}

export function parseDiff(bytes: Uint8Array): Result<DiffFile[], DiffError> {
  const lines = new TextDecoder().decode(bytes).split('\n');
  if (lines.at(-1) === '') lines.pop();
  const cursor: Cursor = { lines, at: 0 };
  const files: DiffFile[] = [];
  let current: string | null = null;
  try {
    while (cursor.at < lines.length) {
      files.push(
        parseFile(cursor, (name) => {
          current = name;
        }),
      );
    }
  } catch (error) {
    const message = error instanceof Broken ? error.message : 'the diff could not be read';
    return err({ path: current, message: `${message} (diff line ${cursor.at + 1})` });
  }
  return ok(files);
}
