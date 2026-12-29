import { afterAll, describe, expect, it } from 'vitest';
import { createParser } from '../../../src/adapters/parser/worker_pool.js';
import { missingControlAnalyzer } from '../../../src/core/analyzers/missing_control_analyzer.js';
import { DEFAULT_POLICY } from '../../../src/core/policy/defaults.js';
import type { Candidate, Policy } from '../../../src/domain/types.js';
import { validateCandidate } from '../../../src/generated/validators.js';
import type { ChangedLines } from '../../../src/ports/analyzer.js';
import type { FileSummary } from '../../../src/ports/language_adapter.js';

const parser = createParser({ timeoutMs: 10_000, workerUrl: null });
afterAll(() => parser.close());

type Source = readonly [path: string, lines: readonly string[]];

interface Options {
  readonly changed?: ChangedLines;
  readonly policy?: Policy;
  readonly before?: readonly string[];
  readonly context?: Source;
}

async function summarize([path, lines]: Source): Promise<FileSummary> {
  const summary = await parser.summarize({ path, text: lines.join('\n') });
  if (!summary.ok) throw new Error(summary.error.message);
  return summary.value;
}

/** Analyzes one file. Every line counts as added unless `changed` says otherwise. */
async function candidates(source: Source, options: Options = {}): Promise<readonly Candidate[]> {
  const [path, lines] = source;
  const all = { added: lines.map((_, index) => index + 1), removed: [] };
  const output = await missingControlAnalyzer.analyze(
    {
      files: [await summarize(source)],
      changedLines: new Map([[path, options.changed ?? all]]),
      policy: options.policy ?? DEFAULT_POLICY,
      ...(options.before === undefined ? {} : { previousFiles: [await summarize([path, options.before])] }),
      ...(options.context === undefined ? {} : { contextFiles: [await summarize(options.context)] }),
    },
    new AbortController().signal,
  );
  expect(output.findings).toEqual([]);
  for (const item of output.candidates) expect(validateCandidate(item).ok).toBe(true);
  return output.candidates;
}

const rules = (found: readonly Candidate[]): string[] => found.map((item) => item.rule_id);

interface Framework {
  readonly name: string;
  readonly path: string;
  /** A lookup by a request ID, with the given guard. `mine` is the policy guard name. */
  readonly unguarded: readonly string[];
  readonly guarded: readonly string[];
  readonly routerGuarded: readonly string[];
  readonly policyGuarded: readonly string[];
}

const expressRoute = (guard: string, setup = ''): string[] => [
  "import express from 'express';",
  'const router = express.Router();',
  setup,
  `router.get('/orders/:id', ${guard}async (req, res) => {`,
  '  res.json(await db.order.findById(req.params.id));',
  '});',
];

const fastifyRoute = (options: string, setup = ''): string[] => [
  "import Fastify from 'fastify';",
  'const app = Fastify();',
  setup,
  `app.get('/orders/:id', ${options}async (request) => {`,
  '  return db.order.findById(request.params.id);',
  '});',
];

const nextRoute = (first: string): string[] => [
  'export async function GET(request: Request, { params }: { params: { id: string } }) {',
  `  ${first}`,
  '  return Response.json(await prisma.order.findUnique({ where: { id: params.id } }));',
  '}',
];

const fastapiRoute = (parameters: string, router = 'APIRouter()'): string[] => [
  'from fastapi import APIRouter, Depends',
  `router = ${router}`,
  '@router.get("/orders/{order_id}")',
  `def read_order(order_id: int${parameters}):`,
  '    return db.query(Order).filter(Order.id == order_id).first()',
];

const djangoRoute = (decorator: string): string[] => [
  'from django.shortcuts import get_object_or_404',
  decorator,
  'def order_detail(request, pk):',
  '    return get_object_or_404(Order, pk=pk)',
];

const djangoClass = (permissions: string): string[] => [
  'from rest_framework.views import APIView',
  'class OrderView(APIView):',
  permissions,
  '    def get(self, request, pk):',
  '        return Order.objects.get(pk=pk)',
];

const FRAMEWORKS: readonly Framework[] = [
  {
    name: 'express',
    path: 'src/routes/orders.ts',
    unguarded: expressRoute(''),
    guarded: expressRoute('requireAuth, '),
    routerGuarded: expressRoute('', 'router.use(requireAuth);'),
    policyGuarded: expressRoute('mine, '),
  },
  {
    name: 'fastify',
    path: 'src/routes/orders.ts',
    unguarded: fastifyRoute(''),
    guarded: fastifyRoute('{ preHandler: [requireAuth] }, '),
    routerGuarded: fastifyRoute('', "app.addHook('preHandler', requireAuth);"),
    policyGuarded: fastifyRoute('{ preHandler: mine }, '),
  },
  {
    name: 'next_app_router',
    path: 'src/app/api/orders/[id]/route.ts',
    unguarded: nextRoute(''),
    guarded: nextRoute('await requireUser();'),
    routerGuarded: ["export const GET = withAuth(async (request: Request, { params }: any) => {", '  return prisma.order.findUnique({ where: { id: params.id } });', '});'],
    policyGuarded: nextRoute('await mine();'),
  },
  {
    name: 'fastapi',
    path: 'app/orders.py',
    unguarded: fastapiRoute(''),
    guarded: fastapiRoute(', user=Depends(get_current_user)'),
    routerGuarded: fastapiRoute('', 'APIRouter(dependencies=[Depends(require_user)])'),
    policyGuarded: fastapiRoute(', user=Depends(mine)'),
  },
  {
    name: 'django function view',
    path: 'shop/views.py',
    unguarded: djangoRoute(''),
    guarded: djangoRoute('@login_required'),
    routerGuarded: djangoRoute('@permission_required("shop.view_order")'),
    policyGuarded: djangoRoute('@mine'),
  },
  {
    name: 'django class view',
    path: 'shop/views.py',
    unguarded: djangoClass('    model = Order'),
    guarded: djangoClass('    permission_classes = [IsAuthenticated]'),
    routerGuarded: djangoClass('    permission_classes = [IsAdminUser]'),
    policyGuarded: djangoClass('    permission_classes = [mine]'),
  },
];

const WITH_MINE: Policy = { ...DEFAULT_POLICY, guards: { authentication: ['mine'] } };

describe('missing access control candidates', () => {
  it.each(FRAMEWORKS)('$name: asks only about the route without a guard', async (framework) => {
    const { path } = framework;
    expect(rules(await candidates([path, framework.unguarded]))).toEqual(['GR_IDOR_UNSCOPED_LOOKUP']);
    expect(await candidates([path, framework.guarded])).toEqual([]);
    expect(await candidates([path, framework.routerGuarded])).toEqual([]);
    expect(await candidates([path, framework.policyGuarded], { policy: WITH_MINE })).toEqual([]);
  });

  it('accepts a lookup that filters on the caller', async () => {
    const lines = expressRoute('').map((line) =>
      line.replace('findById(req.params.id)', 'findFirst({ where: { id: req.params.id, ownerId: req.user.id } })'),
    );
    expect(await candidates(['src/routes/orders.ts', lines])).toEqual([]);
  });

  it('does not treat a "not found" check as a guard', async () => {
    const found = await candidates([
      'src/routes/users.ts',
      [
        "import express from 'express';",
        'const app = express();',
        "app.get('/users/:id', async (req, res) => {",
        '  const user = await db.user.findById(req.params.id);',
        '  if (!user) return res.sendStatus(404);',
        '  res.json(user);',
        '});',
      ],
    ]);
    expect(rules(found)).toEqual(['GR_IDOR_UNSCOPED_LOOKUP']);
  });

  it('asks about a route that changes data without a guard', async () => {
    const found = await candidates([
      'src/routes/orders.ts',
      ["import express from 'express';", 'const app = express();', "app.post('/orders', createOrder);"],
    ]);
    expect(rules(found)).toEqual(['GR_AUTH_MISSING_GUARD']);
  });

  it('ranks a route lower when only a root middleware may cover it', async () => {
    const source: Source = ['src/app/api/orders/[id]/route.ts', nextRoute('')];
    const [plain] = await candidates(source);
    const [weak] = await candidates(source, {
      context: ['src/middleware.ts', ["export { auth as middleware } from '@/auth';"]],
    });
    expect(weak?.rule_id).toBe('GR_IDOR_UNSCOPED_LOOKUP');
    expect(weak?.prior).toBeLessThan(plain?.prior ?? 0);
  });

  it('asks about a removed guard even when no line was added', async () => {
    const found = await candidates(['src/routes/orders.ts', expressRoute('')], {
      before: expressRoute('requireAuth, '),
      changed: { added: [], removed: [4] },
    });
    expect(rules(found)).toEqual(['GR_AUTH_GUARD_REMOVED']);
    expect(found[0]?.location.in_diff).toBe(false);
  });

  it('asks about a removed decorator', async () => {
    const found = await candidates(['shop/views.py', djangoRoute('')], {
      before: djangoRoute('@login_required'),
      changed: { added: [], removed: [2] },
    });
    expect(rules(found)).toEqual(['GR_AUTH_GUARD_REMOVED']);
  });

  it('asks only about routes the change touched', async () => {
    const found = await candidates(['src/routes/orders.ts', expressRoute('')], {
      changed: { added: [2], removed: [] },
    });
    expect(found).toEqual([]);
  });

  it('does not guess for an unknown framework', async () => {
    const found = await candidates([
      'src/routes/orders.ts',
      ["import { Hono } from 'hono';", 'const app = new Hono();', "app.post('/orders/:id', (c) => db.order.findById(c.req.param('id')));"],
    ]);
    expect(found).toEqual([]);
  });
});
