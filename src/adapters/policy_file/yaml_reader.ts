import { isMap, isScalar, isSeq, LineCounter, parseDocument, visit, type Document, type YAMLError } from 'yaml';
import { err, ok, type Result } from '../../domain/result.js';
import type { PolicyDocument, PolicyReadError } from '../../ports/policy_source.js';

export const MAX_POLICY_BYTES = 256 * 1024;
const MAX_ALIASES = 50;

/** YAML core schema only: no custom tags, no duplicate keys, few aliases. */
export function readPolicyDocument(text: string): Result<PolicyDocument, PolicyReadError> {
  if (Buffer.byteLength(text, 'utf8') > MAX_POLICY_BYTES) {
    return err({ message: 'the policy file is larger than 256 KB', line: null });
  }
  const lines = new LineCounter();
  const lineAt = (offset: number): number => lines.linePos(offset).line;

  try {
    const document = parseDocument(text, { schema: 'core', uniqueKeys: true, lineCounter: lines });
    const problem: YAMLError | undefined = document.errors[0] ?? document.warnings[0];
    if (problem !== undefined) {
      return err({ message: problem.message.split('\n')[0] ?? 'invalid YAML', line: lineAt(problem.pos[0]) });
    }

    let tagged: number | null = null;
    visit(document, {
      Node: (_key, node) => {
        if (node.tag === undefined) return undefined;
        tagged = lineAt(node.range?.[0] ?? 0);
        return visit.BREAK;
      },
    });
    if (tagged !== null) return err({ message: 'YAML tags are not allowed', line: tagged });

    const value: unknown = document.toJS({ maxAliasCount: MAX_ALIASES });
    return ok({ value, lineOf: (pointer) => lineOf(document, pointer, lineAt) });
  } catch (cause) {
    const message = cause instanceof Error ? cause.message.split('\n')[0] : undefined;
    return err({ message: message ?? 'invalid YAML', line: null });
  }
}

function lineOf(document: Document, pointer: string, lineAt: (offset: number) => number): number | null {
  let node: unknown = document.contents;
  let line: number | null = null;
  for (const raw of pointer.split('/').slice(1)) {
    const segment = raw.replaceAll('~1', '/').replaceAll('~0', '~');
    let next: unknown;
    let at: unknown;
    if (isMap(node)) {
      const pair = node.items.find((item) => String(isScalar(item.key) ? item.key.value : item.key) === segment);
      next = pair?.value;
      at = pair?.key;
    } else if (isSeq(node)) {
      next = node.items[Number(segment)];
      at = next;
    }
    const range = (at as { range?: readonly number[] } | undefined)?.range;
    if (range?.[0] === undefined) break;
    line = lineAt(range[0]);
    node = next;
  }
  return line;
}
