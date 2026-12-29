import { importsFrom, keyer, mentionsGuard, bodyGuards, type FrameworkMap, type Route } from './common.js';
import { createdBy, middlewareRoutes } from './express.js';

const ROUTER_NAME = /^(?:fastify|server|app|instance)$/;

export const fastify: FrameworkMap = {
  name: 'fastify',
  routes(file, context) {
    if (!importsFrom(file, 'fastify')) return [];
    const isRouter = (receiver: string): boolean =>
      ROUTER_NAME.test(receiver) || createdBy(file, receiver, /^(?:fastify|Fastify)\(/);
    const routes = middlewareRoutes(file, context, { isRouter, scopeMethods: ['addHook', 'register'] });

    // `server.route({ method, url, preHandler, handler })`. The method is a literal, so it is unknown.
    const key = keyer();
    for (const call of file.calls) {
      const receiver = /^([\w$.]+)\.route$/.exec(call.callee)?.[1];
      const options = call.argumentTexts[0];
      if (receiver === undefined || !isRouter(receiver) || options === undefined || !options.startsWith('{')) continue;
      const handler = file.symbols.find(
        (symbol) => symbol.kind !== 'class' && symbol.startLine >= call.startLine && symbol.endLine <= call.endLine,
      );
      const range = { startLine: call.startLine, endLine: call.endLine };
      const hooked = /\b(?:preHandler|onRequest|preValidation)\b/.test(options) && mentionsGuard(options, context.isGuard);
      const guards = [
        ...(hooked ? [{ ...range, text: options }] : []),
        ...bodyGuards(file, range, context),
      ];
      const method: Route['method'] = 'any';
      routes.push({
        key: key(`${receiver}.route`),
        method,
        symbol: handler?.name ?? null,
        body: range,
        label: `${call.callee}(${options})`,
        registration: range,
        guards,
        weakGuards: [],
        inputs: [],
      });
    }
    return routes;
  },
};
