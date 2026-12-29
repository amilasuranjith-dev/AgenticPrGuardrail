import { bodyGuards, mentionsGuard, type FrameworkMap, type GuardUse, type Route } from './common.js';

const ROUTE_FILE = /^(.*?)(?:^|\/)app\/(?:.*\/)?route\.(?:ts|js|tsx|jsx)$/;
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Route handlers under `app/`. A root middleware may not match a route, so a guard that is only
 * there is reported as weak.
 */
export const nextAppRouter: FrameworkMap = {
  name: 'next_app_router',
  routes(file, context) {
    const prefix = ROUTE_FILE.exec(file.path)?.[1];
    if (prefix === undefined) return [];

    const root = prefix === '' ? '' : `${prefix}/`;
    const isMiddleware = (path: string): boolean =>
      path.startsWith(root) && /^(?:src\/)?middleware\.(?:ts|js)$/.test(path.slice(root.length));
    const weakGuards: GuardUse[] = context.contextFiles
      .filter((item) => isMiddleware(item.path))
      .flatMap((item) => [
        ...bodyGuards(item, { startLine: 1, endLine: Number.MAX_SAFE_INTEGER }, context),
        ...item.imports
          .filter((line) => /(?:^|\/)(?:next-auth\/middleware|auth)$/.test(line.specifier))
          .map((line) => ({ startLine: line.startLine, endLine: line.endLine, text: line.specifier })),
      ]);

    const routes: Route[] = [];
    const add = (name: string, symbol: string | null, range: Route['body'], wrapper: string | null): void => {
      const guards = bodyGuards(file, range, context);
      if (wrapper !== null && mentionsGuard(wrapper, context.isGuard)) {
        guards.push({ startLine: range.startLine, endLine: range.endLine, text: wrapper });
      }
      routes.push({
        key: name,
        method: name.toLowerCase() as Route['method'],
        symbol,
        body: { startLine: range.startLine, endLine: range.endLine },
        label: `export ${name}`,
        registration: { startLine: range.startLine, endLine: range.startLine },
        guards,
        weakGuards,
        inputs: ['params', 'searchParams'],
      });
    };

    for (const symbol of file.symbols) {
      if (METHODS.has(symbol.name)) add(symbol.name, symbol.name, symbol, null);
    }
    // `export const POST = withAuth(async () => {})`
    for (const item of file.assignments) {
      if (item.enclosingSymbol !== null || !METHODS.has(item.target)) continue;
      const handler = file.symbols.find((symbol) => item.valueText.includes(symbol.name));
      add(item.target, handler?.name ?? null, item, item.valueText);
    }
    return routes;
  },
};
