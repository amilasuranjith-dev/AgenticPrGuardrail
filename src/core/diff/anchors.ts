import type { DiffFile, LineKind } from './diff_parser.js';

export interface Anchor {
  /** L for a changed line, C for a context line. */
  readonly id: string;
  readonly path: string;
  readonly side: 'RIGHT' | 'LEFT';
  readonly line: number;
  readonly hunkId: number;
  readonly kind: LineKind;
  readonly text: string;
}

/** The id format allows at most 6 digits. Later lines get no anchor. */
const MAX_ANCHOR = 999_999;

export function createAnchors(file: DiffFile): Anchor[] {
  const anchors: Anchor[] = [];
  let changed = 0;
  let context = 0;
  for (const hunk of file.hunks) {
    for (const line of hunk.lines) {
      const isContext = line.kind === 'context';
      const count = isContext ? ++context : ++changed;
      if (count > MAX_ANCHOR) continue;
      const side = line.kind === 'removed' ? 'LEFT' : 'RIGHT';
      anchors.push({
        id: `${isContext ? 'C' : 'L'}${String(count).padStart(4, '0')}`,
        path: file.path,
        side,
        line: (side === 'LEFT' ? line.oldLine : line.newLine) as number,
        hunkId: hunk.id,
        kind: line.kind,
        text: line.text,
      });
    }
  }
  return anchors;
}
