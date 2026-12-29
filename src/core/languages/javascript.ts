import type {
  AssignmentSummary,
  CallSummary,
  FileSummary,
  GuardSummary,
  ImportSummary,
  SymbolSummary,
} from '../../ports/language_adapter.js';
import {
  childOfType,
  createRenderer,
  field,
  namedChildren,
  staticString,
  syntaxErrorRanges,
  walk,
  type Renderer,
  type SyntaxNode,
} from './syntax.js';

export const JAVASCRIPT_EXTENSIONS = ['.js', '.mjs', '.cjs', '.jsx'] as const;

const FUNCTIONS = new Set([
  'function_declaration',
  'generator_function_declaration',
  'function_expression',
  'function',
  'generator_function',
  'arrow_function',
  'method_definition',
]);

export function extractJavaScript(
  path: string,
  language: string,
  source: string,
  root: SyntaxNode,
): FileSummary {
  const functionNames = nameFunctions(source, root);
  const render = createRenderer(source, functionNames);
  const symbols: SymbolSummary[] = [];
  const imports: ImportSummary[] = [];
  const calls: CallSummary[] = [];
  const assignments: AssignmentSummary[] = [];
  const guards: GuardSummary[] = [];

  const stack: { node: SyntaxNode; symbol: string | null; className: string | null; decorators: SyntaxNode[] }[] = [
    { node: root, symbol: null, className: null, decorators: [] },
  ];

  for (let item = stack.pop(); item !== undefined; item = stack.pop()) {
    const { node, className } = item;
    let { symbol } = item;
    let childClass = className;
    const range = { startLine: node.startLine, endLine: node.endLine };

    const own = functionNames.get(node);
    if (own !== undefined) {
      const isMethod = node.type === 'method_definition';
      symbol = isMethod && className !== null ? `${className}.${own}` : own;
      symbols.push({
        ...range,
        name: symbol,
        kind: isMethod ? 'method' : 'function',
        decorators: item.decorators.map((d) => render(d).slice(1)),
        parameters: parameterNames(node, render),
        bases: [],
      });
    } else if ((node.type === 'class_declaration' || node.type === 'class') && node.named) {
      childClass = render(field(node, 'name')) || 'default';
      const heritage = childOfType(node, 'class_heritage');
      symbols.push({
        ...range,
        name: childClass,
        kind: 'class',
        decorators: [...item.decorators, ...node.children.filter((c) => c.type === 'decorator')].map((d) =>
          render(d).slice(1),
        ),
        parameters: [],
        bases: heritage === undefined ? [] : [render(heritage).replace(/^extends /, '')],
      });
    } else if (node.type === 'call_expression' || node.type === 'new_expression') {
      const callee = field(node, node.type === 'new_expression' ? 'constructor' : 'function');
      const args = field(node, 'arguments');
      const list = args?.type === 'arguments' ? namedChildren(args) : [];
      const name = render(callee).replace(/\s/g, '');
      calls.push({
        ...range,
        callee: node.type === 'new_expression' ? `new ${name}` : name,
        enclosingSymbol: symbol,
        argumentTexts: list.map((arg) => render(arg)),
      });
      if ((name === 'require' || callee?.type === 'import') && list.length === 1) {
        const specifier = staticString(source, list[0]);
        if (specifier !== null) imports.push({ ...range, specifier, names: [], typeOnly: false, reexport: false });
      }
    } else if (node.type === 'import_statement' || node.type === 'export_statement') {
      const from = field(node, 'source') ?? childOfType(node, 'import_require_clause')?.children.find((c) => c.type === 'string');
      const specifier = staticString(source, from);
      if (specifier !== null) {
        imports.push({
          ...range,
          specifier,
          names: [],
          typeOnly: isTypeOnly(node),
          reexport: node.type === 'export_statement',
        });
      }
    } else if (node.type === 'variable_declarator') {
      const value = field(node, 'value');
      if (value !== undefined && !FUNCTIONS.has(value.type)) {
        assignments.push({
          ...range,
          target: render(field(node, 'name')),
          valueText: render(value),
          enclosingSymbol: symbol,
        });
      }
    } else if (node.type === 'assignment_expression' || node.type === 'augmented_assignment_expression') {
      const target = render(field(node, 'left'));
      const value = render(field(node, 'right'));
      assignments.push({
        ...range,
        target,
        valueText: node.type === 'assignment_expression' ? value : `${target} + ${value}`,
        enclosingSymbol: symbol,
      });
    } else if (node.type === 'jsx_attribute') {
      const [name, value] = namedChildren(node);
      if (name !== undefined && render(name) === 'dangerouslySetInnerHTML') {
        assignments.push({ ...range, target: 'dangerouslySetInnerHTML', valueText: render(value), enclosingSymbol: symbol });
      }
    } else if (node.type === 'if_statement' && exits(field(node, 'consequence'))) {
      guards.push({
        startLine: node.startLine,
        endLine: node.endLine,
        text: render(field(node, 'condition')),
        enclosingSymbol: symbol,
      });
    }

    let pending: SyntaxNode[] = [];
    const next: typeof stack = [];
    for (const child of node.children) {
      if (child.type === 'decorator') {
        pending.push(child);
        next.push({ node: child, symbol, className: childClass, decorators: [] });
        continue;
      }
      if (child.type === 'comment') continue;
      // Decorators of an exported class sit beside the class node.
      const inherited = node.type === 'export_statement' ? [...item.decorators, ...pending] : pending;
      next.push({ node: child, symbol, className: childClass, decorators: inherited });
      if (child.named) pending = [];
    }
    for (let i = next.length - 1; i >= 0; i -= 1) stack.push(next[i] as (typeof stack)[number]);
  }

  return {
    path,
    language,
    syntaxErrors: syntaxErrorRanges(root),
    symbols,
    imports,
    calls,
    assignments,
    guards,
  };
}

function nameFunctions(source: string, root: SyntaxNode): Map<SyntaxNode, string> {
  const render = createRenderer(source, new Map());
  const hints = new Map<SyntaxNode, string>();
  const names = new Map<SyntaxNode, string>();
  const perLine = new Map<number, number>();
  walk(root, (node) => {
    if (node.type === 'variable_declarator' || node.type === 'pair' || node.type === 'assignment_expression') {
      const value = field(node, node.type === 'assignment_expression' ? 'right' : 'value');
      const label = field(node, node.type === 'pair' ? 'key' : node.type === 'assignment_expression' ? 'left' : 'name');
      if (value !== undefined && FUNCTIONS.has(value.type)) hints.set(value, render(label));
    }
    if (!FUNCTIONS.has(node.type) || !node.named) return;
    const declared = field(node, 'name');
    let name = declared === undefined ? hints.get(node) : render(declared);
    if (name === undefined || name === '') {
      const count = (perLine.get(node.startLine) ?? 0) + 1;
      perLine.set(node.startLine, count);
      name = `<anonymous@${node.startLine}${count > 1 ? `.${count}` : ''}>`;
    }
    names.set(node, name);
  });
  return names;
}

function parameterNames(node: SyntaxNode, render: Renderer): string[] {
  const single = field(node, 'parameter');
  if (single !== undefined) return [render(single)];
  const list = field(node, 'parameters');
  if (list === undefined) return [];
  return namedChildren(list).map((p) => render(field(p, 'pattern') ?? field(p, 'left') ?? p));
}

function isTypeOnly(node: SyntaxNode): boolean {
  if (node.children.some((c) => c.type === 'type')) return true;
  const specifiers: SyntaxNode[] = [];
  let other = false;
  walk(node, (current) => {
    if (current.type === 'import_specifier' || current.type === 'export_specifier') {
      specifiers.push(current);
      return false;
    }
    if (current.type === 'namespace_import' || current.type === 'namespace_export') other = true;
    if (current.type === 'import_clause' && current.children.some((c) => c.type === 'identifier')) other = true;
    return true;
  });
  return !other && specifiers.length > 0 && specifiers.every((s) => s.children.some((c) => c.type === 'type'));
}

function exits(body: SyntaxNode | undefined): boolean {
  if (body === undefined) return false;
  let found = false;
  walk(body, (node) => {
    if (node.type === 'return_statement' || node.type === 'throw_statement') found = true;
    return !found && !FUNCTIONS.has(node.type);
  });
  return found;
}
