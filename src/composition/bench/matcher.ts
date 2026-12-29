import type { Finding } from '../../domain/types.js';
import type { ExpectedFinding, MatchResult } from './types.js';

export const LINE_TOLERANCE = 3;

export const normalizePath = (path: string): string => path.replaceAll('\\', '/').replace(/^(?:\.\/)+/, '');

/** Zero when the line is inside the finding, otherwise the number of lines between them. */
function distance(finding: Finding, line: number): number {
  const { start_line: start, end_line: end } = finding.location;
  return Math.max(0, start - line, line - Math.max(start, end));
}

/** One finding matches at most one label. A second report of the same problem is a false positive. */
export function matchFindings(expected: readonly ExpectedFinding[], actual: readonly Finding[]): MatchResult {
  const unused = new Set(actual);
  const truePositives: Array<{ expected: ExpectedFinding; actual: Finding }> = [];
  const falseNegatives: ExpectedFinding[] = [];

  for (const label of expected) {
    let best: Finding | null = null;
    for (const finding of unused) {
      if (finding.category !== label.category) continue;
      if (normalizePath(finding.location.path) !== normalizePath(label.path)) continue;
      const gap = distance(finding, label.line);
      if (gap <= LINE_TOLERANCE && (best === null || gap < distance(best, label.line))) best = finding;
    }
    if (best === null) falseNegatives.push(label);
    else {
      unused.delete(best);
      truePositives.push({ expected: label, actual: best });
    }
  }
  return { truePositives, falsePositives: [...unused], falseNegatives };
}
