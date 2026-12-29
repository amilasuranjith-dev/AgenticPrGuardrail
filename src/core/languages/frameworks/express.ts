import type { CallSummary, FileSummary } from '../../../ports/language_adapter.js';
import {
  bodyGuards,
  importsFrom,
  keyer,
  mentionsGuard,
  type FrameworkContext,
  type FrameworkMap,
  type GuardUse,
  type Route,
} from './common.js';

const ROUTE_CALL = /^([\w$.]+?)(\.route\(<str>\)(?:\.\w+\(.*\))*)?\.(get|post|put|patch|delete|all)$/;
const ROUTER_NAME = /^(?:app|server|router|api|\w+(?:Router|App))$/;

export const express: FrameworkMap = {
  name: 'express',
  routes(file, context) {
    if (!importsFrom(file, 'express')) return [];
    return middlewareRoutes(file, context, {
      isRouter: (receiver) => ROUTER_NAME.test(receiver) || createdBy(file, receiver, /^(?:express|(?:express\.)?Router)\(/),
      scopeMethods: ['use'],
    });
  },
};

export function createdBy(file: FileSummary, name: string, factory: RegExp): boolean {
  return file.assignments.some((item) => item.target === name && factory.test(item.valueText));
}

export interface MiddlewareStyle {
  readonly isRouter: (receiver: string) => boolean;
  /** Calls on a router that add a guard to the routes after them. */
  readonly scopeMethods: readonly string[];
}

/** Routes written as `router.method(path, ...middleware, handler)`. Fastify shares this shape. */
export function middlewareRoutes(file: FileSummary, context: FrameworkContext, style: MiddlewareStyle): Route[] {
  const key = keyer();
  const routes: Route[] = [];
  const toGuard = (call: CallSummary, text: string): GuardUse => ({
    startLine: call.startLine,
    endLine: call.endLine,
    text,
  });

  for (const call of [...file.calls].sort((a, b) => a.startLine - b.startLine)) {
    const match = ROUTE_CALL.exec(call.callee);
    const receiver = match?.[1];
    const method = match?.[3];
    if (receiver === undefined || method === undefined || !style.isRouter(receiver)) continue;
    // With `.route(path)` the path is not repeated among the arguments.
    const chained = match?.[2] !== undefined;
    const args = chained ? call.argumentTexts : call.argumentTexts.slice(1);
    const last = args.at(-1);
    if (last === undefined) continue;

    const handler = file.symbols.find(
      (symbol) =>
        symbol.kind !== 'class' &&
        (last === symbol.name || last.includes(symbol.name.startsWith('<') ? symbol.name : `(${symbol.name})`)),
    );
    const withoutHandler = handler === undefined ? last : last.replace(handler.name, '');
    const guards = [...args.slice(0, -1), withoutHandler]
      .filter((text) => mentionsGuard(text, context.isGuard))
      .map((text) => toGuard(call, text));

    for (const scope of file.calls) {
      if (scope.startLine >= call.startLine) continue;
      if (!style.scopeMethods.some((name) => scope.callee === `${receiver}.${name}`)) continue;
      for (const text of scope.argumentTexts) {
        if (mentionsGuard(text, context.isGuard)) guards.push(toGuard(scope, text));
      }
    }

    const body = handler ?? call;
    if (handler !== undefined) guards.push(...bodyGuards(file, handler, context));

    routes.push({
      key: key(`${receiver}.${method}`),
      method: method as Route['method'],
      symbol: handler?.name ?? null,
      body: { startLine: body.startLine, endLine: body.endLine },
      label: `${call.callee}(${call.argumentTexts.join(', ')})`,
      registration: { startLine: call.startLine, endLine: call.endLine },
      guards,
      weakGuards: [],
      inputs: [],
    });
  }
  return routes;
}
