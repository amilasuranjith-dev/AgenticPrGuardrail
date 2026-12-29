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
  type SyntaxNode,
} from './syntax.js';

export const PYTHON_EXTENSIONS = ['.py', '.pyi'] as const;

interface Frame {
  readonly node: SyntaxNode;
  readonly symbol: string | null;
  readonly className: string | null;
  readonly decorators: readonly SyntaxNode[];
  readonly typeOnly: boolean;
}

export function extractPython(path: string, source: string, root: SyntaxNode): FileSummary {
  const render = createRenderer(source, new Map());
  const symbols: SymbolSummary[] = [];
  const imports: ImportSummary[] = [];
  const calls: CallSummary[] = [];
  const assignments: AssignmentSummary[] = [];
  const guards: GuardSummary[] = [];

  const stack: Frame[] = [{ node: root, symbol: null, className: null, decorators: [], typeOnly: false }];

  for (let frame = stack.pop(); frame !== undefined; frame = stack.pop()) {
    const { node } = frame;
    let { symbol, className, typeOnly } = frame;
    let decorators: readonly SyntaxNode[] = [];
    const range = { startLine: node.startLine, endLine: node.endLine };

    switch (node.type) {
      case 'decorated_definition':
        decorators = node.children.filter((c) => c.type === 'decorator');
        break;
      case 'function_definition': {
        const own = render(field(node, 'name'));
        const method = className !== null && symbol === null;
        symbol = method ? `${className}.${own}` : own;
        const parameters = field(node, 'parameters');
        symbols.push({
          ...range,
          name: symbol,
          kind: method ? 'method' : 'function',
          decorators: frame.decorators.map((d) => render(d).slice(1).trim()),
          parameters:
            parameters === undefined
              ? []
              : namedChildren(parameters).map((p) => render(p).split(/[:=]/)[0]?.trim() ?? ''),
          bases: [],
        });
        break;
      }
      case 'class_definition': {
        className = render(field(node, 'name'));
        symbol = null;
        const bases = field(node, 'superclasses');
        symbols.push({
          ...range,
          name: className,
          kind: 'class',
          decorators: frame.decorators.map((d) => render(d).slice(1).trim()),
          parameters: [],
          bases: bases === undefined ? [] : namedChildren(bases).map((b) => render(b)),
        });
        break;
      }
      case 'call': {
        const callee = render(field(node, 'function')).replace(/\s/g, '');
        const args = field(node, 'arguments');
        const list = args?.type === 'argument_list' ? namedChildren(args) : [];
        calls.push({ ...range, callee, enclosingSymbol: symbol, argumentTexts: list.map((a) => render(a)) });
        if (callee === 'importlib.import_module' || callee === '__import__' || callee === 'import_module') {
          const specifier = staticString(source, list[0]);
          if (specifier !== null) imports.push({ ...range, specifier, names: [], typeOnly, reexport: false });
        }
        break;
      }
      case 'import_statement':
        for (const child of namedChildren(node)) {
          const name = child.type === 'aliased_import' ? field(child, 'name') : child;
          imports.push({ ...range, specifier: render(name), names: [], typeOnly, reexport: false });
        }
        break;
      case 'import_from_statement': {
        const module = field(node, 'module_name');
        const names = node.children
          .filter((c) => c.field === 'name')
          .map((c) => render(c.type === 'aliased_import' ? field(c, 'name') : c));
        imports.push({
          ...range,
          specifier: render(module).replace(/\s/g, ''),
          names,
          typeOnly,
          reexport: path.endsWith('__init__.py'),
        });
        break;
      }
      case 'assignment':
      case 'augmented_assignment': {
        const right = field(node, 'right');
        if (right === undefined) break;
        const target = render(field(node, 'left'));
        const value = render(right);
        assignments.push({
          ...range,
          target,
          valueText: node.type === 'assignment' ? value : `${target} + ${value}`,
          enclosingSymbol: symbol,
        });
        break;
      }
      case 'if_statement': {
        const condition = render(field(node, 'condition'));
        if (/^(typing\.)?TYPE_CHECKING$/.test(condition)) typeOnly = true;
        if (exits(field(node, 'consequence'))) {
          guards.push({ ...range, text: condition, enclosingSymbol: symbol });
        }
        break;
      }
      case 'assert_statement':
        guards.push({ ...range, text: render(node).replace(/^assert /, ''), enclosingSymbol: symbol });
        break;
      default:
        break;
    }

    for (let i = node.children.length - 1; i >= 0; i -= 1) {
      const child = node.children[i] as SyntaxNode;
      if (child.type === 'comment') continue;
      stack.push({
        node: child,
        symbol,
        className,
        typeOnly,
        decorators: node.type === 'decorated_definition' && child.field === 'definition' ? decorators : [],
      });
    }
  }

  return {
    path,
    language: 'python',
    syntaxErrors: syntaxErrorRanges(root),
    symbols,
    imports,
    calls,
    assignments,
    guards,
  };
}

function exits(body: SyntaxNode | undefined): boolean {
  if (body === undefined) return false;
  if (childOfType(body, 'return_statement') || childOfType(body, 'raise_statement')) return true;
  let found = false;
  walk(body, (node) => {
    if (node.type === 'return_statement' || node.type === 'raise_statement') found = true;
    return !found && node.type !== 'function_definition';
  });
  return found;
}
