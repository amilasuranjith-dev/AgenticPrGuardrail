import { createHash } from 'node:crypto';
import { err, ok, type Result } from '../../domain/result.js';
import type { ChangeSet, GitError, GitSource } from '../../ports/git_source.js';

type Tree = Readonly<Record<string, string>>;

interface Op {
  readonly tag: ' ' | '-' | '+';
  readonly text: string;
}

const CONTEXT = 3;

const linesOf = (text: string): string[] => {
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
};

/** Longest common subsequence. Case files are small, so the square table is fine. */
function operations(before: readonly string[], after: readonly string[]): Op[] {
  const width = after.length + 1;
  const table = new Uint32Array((before.length + 1) * width);
  const at = (i: number, j: number): number => table[i * width + j] ?? 0;
  for (let i = before.length - 1; i >= 0; i--) {
    for (let j = after.length - 1; j >= 0; j--) {
      table[i * width + j] = before[i] === after[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < before.length || j < after.length) {
    if (i < before.length && j < after.length && before[i] === after[j]) {
      ops.push({ tag: ' ', text: before[i] ?? '' });
      i++;
      j++;
    } else if (i < before.length && (j >= after.length || at(i + 1, j) >= at(i, j + 1))) {
      ops.push({ tag: '-', text: before[i] ?? '' });
      i++;
    } else {
      ops.push({ tag: '+', text: after[j] ?? '' });
      j++;
    }
  }
  return ops;
}

function hunks(ops: readonly Op[]): string[] {
  const ranges: Array<{ start: number; end: number }> = [];
  ops.forEach((op, index) => {
    if (op.tag === ' ') return;
    const start = Math.max(0, index - CONTEXT);
    const end = Math.min(ops.length, index + CONTEXT + 1);
    const last = ranges.at(-1);
    if (last !== undefined && start <= last.end) last.end = end;
    else ranges.push({ start, end });
  });

  return ranges.flatMap(({ start, end }) => {
    const before = ops.slice(0, start);
    const body = ops.slice(start, end);
    const count = (list: readonly Op[], skip: '+' | '-'): number => list.filter((op) => op.tag !== skip).length;
    const oldCount = count(body, '+');
    const newCount = count(body, '-');
    // An empty side starts at the line before the change.
    const oldStart = count(before, '+') + (oldCount === 0 ? 0 : 1);
    const newStart = count(before, '-') + (newCount === 0 ? 0 : 1);
    return [`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`, ...body.map((op) => op.tag + op.text)];
  });
}

/** The same text git would write for the change from one tree to the other. */
export function unifiedDiff(base: Tree, head: Tree): string {
  const paths = [...new Set([...Object.keys(base), ...Object.keys(head)])].sort();
  const out: string[] = [];
  for (const path of paths) {
    const before = base[path];
    const after = head[path];
    if (before === after) continue;
    out.push(`diff --git a/${path} b/${path}`);
    if (before === undefined) out.push('new file mode 100644');
    if (after === undefined) out.push('deleted file mode 100644');
    out.push(before === undefined ? '--- /dev/null' : `--- a/${path}`);
    out.push(after === undefined ? '+++ /dev/null' : `+++ b/${path}`);
    out.push(...hunks(operations(linesOf(before ?? ''), linesOf(after ?? ''))));
  }
  return out.length === 0 ? '' : `${out.join('\n')}\n`;
}

const sha = (text: string): string => createHash('sha1').update(text, 'utf8').digest('hex');

/** A repository that exists only in memory: one base commit and one head commit. */
export function memoryGit(id: string, base: Tree, head: Tree): GitSource {
  const change: ChangeSet = {
    baseSha: sha(`base:${id}`),
    headSha: sha(`head:${id}`),
    diff: new TextEncoder().encode(unifiedDiff(base, head)),
  };
  const treeAt = (commit: string): Tree => (commit === change.baseSha ? base : head);
  const content = (commit: string, path: string): Result<Uint8Array, GitError> => {
    const tree = treeAt(commit);
    const text = Object.hasOwn(tree, path) ? tree[path] : undefined;
    return text === undefined
      ? err({ kind: 'command_failed', message: `no such file: ${path}` })
      : ok(new TextEncoder().encode(text));
  };

  return {
    readChange: () => Promise.resolve(ok(change)),
    listFiles: (commit) => Promise.resolve(ok(Object.keys(treeAt(commit)).sort())),
    listSymlinks: () => Promise.resolve(ok([])),
    fileSize: (commit, path) => {
      const found = content(commit, path);
      return Promise.resolve(found.ok ? ok(found.value.byteLength) : found);
    },
    readFile: (commit, path) => Promise.resolve(content(commit, path)),
  };
}
