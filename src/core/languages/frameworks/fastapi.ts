import { bodyGuards, importsFrom, mentionsGuard, type FrameworkMap, type GuardUse, type Route } from './common.js';

const ROUTE_DECORATOR = /^([\w.]+)\.(get|post|put|patch|delete)\(/;

export const fastapi: FrameworkMap = {
  name: 'fastapi',
  routes(file, context) {
    if (!importsFrom(file, 'fastapi')) return [];
    const routes: Route[] = [];

    for (const symbol of file.symbols) {
      for (const decorator of symbol.decorators) {
        const match = ROUTE_DECORATOR.exec(decorator);
        const router = match?.[1];
        const method = match?.[2];
        if (router === undefined || method === undefined) continue;

        const range = { startLine: symbol.startLine, endLine: symbol.endLine };
        const guards: GuardUse[] = bodyGuards(file, symbol, context);
        // `dependencies=[...]` on the route itself.
        if (/\bdependencies\s*=/.test(decorator) && mentionsGuard(decorator, context.isGuard)) {
          guards.push({ ...range, text: decorator });
        }
        for (const item of file.assignments) {
          if (item.target !== router || !/\b(?:APIRouter|FastAPI)\(/.test(item.valueText)) continue;
          if (mentionsGuard(item.valueText, context.isGuard)) {
            guards.push({ startLine: item.startLine, endLine: item.endLine, text: item.valueText });
          }
        }
        for (const call of file.calls) {
          if (!call.callee.endsWith('.include_router') || call.argumentTexts[0] !== router) continue;
          const text = call.argumentTexts.slice(1).join(', ');
          if (mentionsGuard(text, context.isGuard)) {
            guards.push({ startLine: call.startLine, endLine: call.endLine, text });
          }
        }

        routes.push({
          key: `${router}.${method} ${symbol.name}`,
          method: method as Route['method'],
          symbol: symbol.name,
          body: range,
          label: decorator,
          registration: { startLine: symbol.startLine, endLine: symbol.startLine },
          guards,
          weakGuards: [],
          inputs: symbol.parameters.filter((name) => name !== 'self'),
        });
      }
    }
    return routes;
  },
};
