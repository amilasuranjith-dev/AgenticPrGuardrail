/*
 * A plain copy of a syntax tree and the helpers that read it. The parser adapter fills it from a
 * tree cursor, so nothing here holds WASM memory.
 */

export interface SyntaxNode {
  readonly type: string;
  readonly field: string | null;
  readonly named: boolean;
  readonly missing: boolean;
  readonly start: number;
  readonly end: number;
  readonly startLine: number;
  readonly endLine: number;
  readonly children: SyntaxNode[];
}

export interface CursorLike {
  readonly nodeType: string;
  readonly currentFieldName: string | null;
  readonly nodeIsNamed: boolean;
  readonly nodeIsMissing: boolean;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly startPosition: { readonly row: number };
  readonly endPosition: { readonly row: number };
  gotoFirstChild(): boolean;
  gotoNextSibling(): boolean;
  gotoParent(): boolean;
}

const MAX_NODES = 600_000;
const MAX_TEXT = 400;

/** Iterative, so deeply nested input cannot overflow the stack. Throws past the node limit. */
export function readTree(cursor: CursorLike): SyntaxNode {
  const root = toNode(cursor);
  const parents: SyntaxNode[] = [];
  let current = root;
  let count = 1;
  for (;;) {
    if (cursor.gotoFirstChild()) {
      parents.push(current);
    } else {
      while (parents.length > 0 && !cursor.gotoNextSibling()) {
        cursor.gotoParent();
        parents.pop();
      }
      if (parents.length === 0) return root;
    }
    current = toNode(cursor);
    (parents[parents.length - 1] as SyntaxNode).children.push(current);
    count += 1;
    if (count > MAX_NODES) throw new Error('the syntax tree is too large');
  }
}

function toNode(cursor: CursorLike): SyntaxNode {
  return {
    type: cursor.nodeType,
    field: cursor.currentFieldName,
    named: cursor.nodeIsNamed,
    missing: cursor.nodeIsMissing,
    start: cursor.startIndex,
    end: cursor.endIndex,
    startLine: cursor.startPosition.row + 1,
    endLine: cursor.endPosition.row + 1,
    children: [],
  };
}

export function field(node: SyntaxNode, name: string): SyntaxNode | undefined {
  return node.children.find((child) => child.field === name);
}

export function childOfType(node: SyntaxNode, type: string): SyntaxNode | undefined {
  return node.children.find((child) => child.type === type);
}

export function namedChildren(node: SyntaxNode): SyntaxNode[] {
  return node.children.filter((child) => child.named && child.type !== 'comment');
}

/** Visits in source order. Returning false skips the children. */
export function walk(root: SyntaxNode, visit: (node: SyntaxNode) => boolean | void): void {
  const stack = [root];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    if (visit(node) === false) continue;
    for (let i = node.children.length - 1; i >= 0; i -= 1) stack.push(node.children[i] as SyntaxNode);
  }
}

export function syntaxErrorRanges(root: SyntaxNode): { startLine: number; endLine: number }[] {
  const ranges: { startLine: number; endLine: number }[] = [];
  walk(root, (node) => {
    if (node.type !== 'ERROR' && !node.missing) return true;
    if (ranges.length < 50) ranges.push({ startLine: node.startLine, endLine: node.endLine });
    return false;
  });
  return ranges;
}

/** Describes what a literal is without keeping any of it. */
export function literalPlaceholder(content: string): string {
  const text = content.toLowerCase();
  const has = (word: string): boolean => new RegExp(`\\b${word}\\b`).test(text);
  if (
    (has('select') && has('from')) ||
    (has('insert') && has('into')) ||
    (has('update') && has('set')) ||
    (has('delete') && has('from')) ||
    /^[\s'"]*(where|order by|group by)\b/.test(text)
  ) {
    return '<sql>';
  }
  if (/^[\s'"`rbuf]*https?:\/\/[^/\s'"]+\//.test(text)) return '<url>';
  return '<str>';
}

interface Replacement {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export interface Renderer {
  /** Source text of a node with every literal, comment and broken part replaced. */
  (node: SyntaxNode | undefined): string;
}

/** `names` gives functions a short name so their bodies are not repeated inside arguments. */
export function createRenderer(source: string, names: ReadonlyMap<SyntaxNode, string>): Renderer {
  const slice = (node: SyntaxNode): string => source.slice(node.start, node.end);

  return (node) => {
    if (node === undefined) return '';
    const replacements: Replacement[] = [];
    const replace = (target: SyntaxNode, text: string): void => {
      replacements.push({ start: target.start, end: target.end, text });
    };
    walk(node, (current) => {
      const name = names.get(current);
      if (name !== undefined) {
        replace(current, name);
        return false;
      }
      switch (current.type) {
        case 'comment':
          replace(current, ' ');
          return false;
        case 'ERROR':
          replace(current, '<error>');
          return false;
        case 'number':
        case 'integer':
        case 'float':
          replace(current, '<num>');
          return false;
        case 'regex':
          replace(current, '<regex>');
          return false;
        case 'jsx_text':
          replace(current, '<text>');
          return false;
        case 'format_specifier':
          replace(current, '');
          return false;
        case 'string':
        case 'template_string': {
          const parts = current.children.filter((child) =>
            ['string_fragment', 'escape_sequence', 'string_content'].includes(child.type),
          );
          const interpolated = current.children.some(
            (child) => child.type === 'template_substitution' || child.type === 'interpolation',
          );
          if (!interpolated) {
            replace(current, literalPlaceholder(slice(current).slice(1, -1)));
            return false;
          }
          const kind = literalPlaceholder(parts.map(slice).join(' '));
          parts.forEach((part, index) => replace(part, index === 0 ? kind : '<str>'));
          return true;
        }
        case 'string_fragment':
        case 'string_content':
        case 'escape_sequence':
          return false;
        default:
          return true;
      }
    });

    replacements.sort((a, b) => a.start - b.start);
    let out = '';
    let position = node.start;
    for (const item of replacements) {
      if (item.start < position) continue;
      out += source.slice(position, item.start) + item.text;
      position = item.end;
    }
    out += source.slice(position, node.end);
    out = out.replace(/\s+/g, ' ').trim();
    return out.length > MAX_TEXT ? `${out.slice(0, MAX_TEXT)}…` : out;
  };
}

/** The value of a string that has no interpolation. Only for module names, never for other data. */
export function staticString(source: string, node: SyntaxNode | undefined): string | null {
  if (node === undefined || (node.type !== 'string' && node.type !== 'template_string')) return null;
  if (node.children.some((c) => c.type === 'template_substitution' || c.type === 'interpolation')) return null;
  const value = source
    .slice(node.start, node.end)
    .replace(/^[rbuf]*['"`]+/i, '')
    .replace(/['"`]+$/, '');
  return /^[\w@$~#./:-]{1,300}$/.test(value) ? value : null;
}
