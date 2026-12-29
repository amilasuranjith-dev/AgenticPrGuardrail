import type { FileSummary, SymbolSummary } from '../../../ports/language_adapter.js';
import {
  bodyGuards,
  importsFrom,
  mentionsGuard,
  type FrameworkContext,
  type FrameworkMap,
  type GuardUse,
  type Route,
} from './common.js';

const CLASS_METHODS: Readonly<Record<string, Route['method']>> = {
  get: 'get',
  list: 'get',
  retrieve: 'get',
  post: 'post',
  create: 'post',
  put: 'put',
  update: 'put',
  patch: 'patch',
  partial_update: 'patch',
  delete: 'delete',
  destroy: 'delete',
};

/** Function views take `request` first. Class views are methods that take `self, request`. */
export const django: FrameworkMap = {
  name: 'django',
  routes(file, context) {
    if (!importsFrom(file, 'django', 'rest_framework')) return [];
    const routes: Route[] = [];

    for (const symbol of file.symbols) {
      const parameters = symbol.parameters;
      let method: Route['method'];
      let owner: SymbolSummary | undefined;

      if (symbol.kind === 'function' && parameters[0] === 'request') {
        method = functionMethod(file, symbol);
      } else if (symbol.kind === 'method' && parameters[0] === 'self' && parameters[1] === 'request') {
        const [className, name] = symbol.name.split('.');
        const found = CLASS_METHODS[name ?? ''];
        if (found === undefined) continue;
        method = found;
        owner = file.symbols.find((item) => item.kind === 'class' && item.name === className);
      } else {
        continue;
      }

      routes.push({
        key: symbol.name,
        method,
        symbol: symbol.name,
        body: { startLine: symbol.startLine, endLine: symbol.endLine },
        label: symbol.name,
        registration: { startLine: symbol.startLine, endLine: symbol.startLine },
        guards: [...decoratorGuards(symbol, context), ...classGuards(file, owner, context), ...bodyGuards(file, symbol, context)],
        weakGuards: [],
        inputs: parameters.filter((name) => name !== 'self' && name !== 'request'),
      });
    }
    return routes;
  },
};

function functionMethod(file: FileSummary, symbol: SymbolSummary): Route['method'] {
  if (symbol.decorators.some((item) => /(?:^|\.)require_POST$/.test(item))) return 'post';
  const writes = [...file.calls, ...file.assignments].some(
    (item) =>
      item.startLine >= symbol.startLine &&
      item.endLine <= symbol.endLine &&
      ('callee' in item
        ? /\.(?:save|delete|create|update|bulk_create)$/.test(item.callee) || item.argumentTexts.some((a) => /\brequest\.(?:POST|data)\b/.test(a))
        : /\brequest\.(?:POST|data)\b/.test(item.valueText)),
  );
  return writes ? 'post' : 'get';
}

function decoratorGuards(symbol: SymbolSummary, context: FrameworkContext): GuardUse[] {
  return symbol.decorators
    .filter((text) => mentionsGuard(text, context.isGuard))
    .map((text) => ({ startLine: symbol.startLine, endLine: symbol.startLine, text }));
}

function classGuards(file: FileSummary, owner: SymbolSummary | undefined, context: FrameworkContext): GuardUse[] {
  if (owner === undefined) return [];
  const guards = decoratorGuards(owner, context);
  for (const base of owner.bases) {
    if (mentionsGuard(base, context.isGuard)) {
      guards.push({ startLine: owner.startLine, endLine: owner.startLine, text: base });
    }
  }
  for (const item of file.assignments) {
    if (item.target !== 'permission_classes') continue;
    if (item.startLine < owner.startLine || item.endLine > owner.endLine) continue;
    if (mentionsGuard(item.valueText, context.isGuard)) {
      guards.push({ startLine: item.startLine, endLine: item.endLine, text: item.valueText });
    }
  }
  return guards;
}
