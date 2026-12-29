import type { Analyzer, AnalyzerInput, AnalyzerOutput } from '../../ports/analyzer.js';
import type { CallSummary, FileSummary } from '../../ports/language_adapter.js';
import {
  guardMatcher,
  type FrameworkContext,
  type FrameworkMap,
  type Route,
} from '../languages/frameworks/common.js';
import { django } from '../languages/frameworks/django.js';
import { express } from '../languages/frameworks/express.js';
import { fastapi } from '../languages/frameworks/fastapi.js';
import { fastify } from '../languages/frameworks/fastify.js';
import { nextAppRouter } from '../languages/frameworks/next_app_router.js';
import { ACCESS_RULES } from '../rules/access_rules.js';
import { CandidateList, symbolChanged, touches } from './candidates.js';
import { readValue } from './values.js';

export const MISSING_CONTROL_ANALYZER_VERSION = '0.1.0';

const FRAMEWORKS: readonly FrameworkMap[] = [express, fastify, nextAppRouter, fastapi, django];

/** A root middleware may already cover the route. */
const WEAK_GUARD_DISCOUNT = 0.15;

const CHANGES_DATA = new Set<Route['method']>(['post', 'put', 'patch', 'delete', 'all']);
/** Routes that must accept callers who are not logged in. */
const PUBLIC_HANDLER = /(?:^|\.|_)(?:login|logout|register|signup|sign_up|signin|sign_in|webhook|health)/i;

/** Asks questions about routes that lack a check. Its candidates are never findings. */
export const missingControlAnalyzer: Analyzer = {
  name: 'ast_analyzer',
  version: MISSING_CONTROL_ANALYZER_VERSION,
  analyze(input: AnalyzerInput, signal: AbortSignal): Promise<AnalyzerOutput> {
    const context: FrameworkContext = {
      isGuard: guardMatcher([
        ...(input.policy.guards?.authentication ?? []),
        ...(input.policy.guards?.authorization ?? []),
      ]),
      contextFiles: [...(input.contextFiles ?? []), ...input.files],
    };
    const list = new CandidateList();

    for (const file of input.files) {
      signal.throwIfAborted();
      if (!input.changedLines.has(file.path)) continue;
      const routes = routesOf(file, context);
      const removed = removedGuards(input, file, routes, context, list);
      for (const route of routes) {
        if (!removed.has(route.key)) askAboutRoute(input, file, route, list);
      }
    }
    return Promise.resolve({ candidates: list.ranked(), findings: [] });
  },
};

function routesOf(file: FileSummary, context: FrameworkContext): Route[] {
  return FRAMEWORKS.flatMap((framework) => framework.routes(file, context));
}

function askAboutRoute(input: AnalyzerInput, file: FileSummary, route: Route, list: CandidateList): void {
  if (route.guards.length > 0) return;
  const added = input.changedLines.get(file.path)?.added ?? [];
  const inDiff = touches(added, route.registration) || touches(added, route.body);
  if (!inDiff && !symbolChanged(input, file, route.symbol)) return;
  const discount = route.weakGuards.length > 0 ? WEAK_GUARD_DISCOUNT : 0;

  const lookup = unscopedLookup(file, route);
  if (lookup !== null) {
    const { call, requestText } = lookup;
    const range = { startLine: call.startLine, endLine: call.endLine };
    list.add(input.policy, {
      ruleId: 'GR_IDOR_UNSCOPED_LOOKUP',
      rule: ACCESS_RULES.GR_IDOR_UNSCOPED_LOOKUP,
      path: file.path,
      symbol: route.symbol,
      sink: { ...range, text: `${call.callee}(${call.argumentTexts.join(', ')})` },
      source: { ...range, text: requestText },
      prior: ACCESS_RULES.GR_IDOR_UNSCOPED_LOOKUP.prior - discount,
      inDiff: touches(added, range),
    });
    return;
  }

  if (!CHANGES_DATA.has(route.method) || PUBLIC_HANDLER.test(route.symbol ?? '')) return;
  list.add(input.policy, {
    ruleId: 'GR_AUTH_MISSING_GUARD',
    rule: ACCESS_RULES.GR_AUTH_MISSING_GUARD,
    path: file.path,
    symbol: route.symbol,
    sink: { ...route.registration, text: route.label },
    source: null,
    prior: ACCESS_RULES.GR_AUTH_MISSING_GUARD.prior - discount,
    inDiff,
  });
}

const LOOKUP_METHOD = /^(?:findById|findByPk|findByIdAndUpdate|findByIdAndDelete|findUnique|findUniqueOrThrow|findFirst|findOne|findOneAndUpdate|findOneAndDelete|updateOne|deleteOne|get_object_or_404|find|get|filter|filter_by|update|delete)$/;
/** These names are used by databases only, so any receiver will do. */
const CLEAR_LOOKUP = /^(?:find(?:ById|ByPk|Unique|UniqueOrThrow|First|One)\w*|updateOne|deleteOne|get_object_or_404)$/;
/** A receiver that reads as a database or a model class. */
const DATA_RECEIVER = /(?:^|\.)(?:db|database|prisma|session|repo|repository|collection|\w+(?:Repo|Repository|Model))(?:\.|\(|$)|\.objects\b|^[A-Z][A-Za-z0-9]*(?:\.|$)/;
const ID_NAME = /id\b|_id\b|Id\b|\bpk\b|uuid|slug/i;
const OWNER_FILTER = /\b(?:owner|user|tenant|org|organization|account|author|workspace|team|created_?by)(?:_?[iI]d|__id)?\s*(?::|=|==)|\b(?:req|request|ctx)\.(?:user|auth|session)\b|\bsession\.(?:user|userId)\b|\bcurrent_?[uU]ser\b|\buser\.id\b/;

function unscopedLookup(
  file: FileSummary,
  route: Route,
): { call: CallSummary; requestText: string } | null {
  for (const call of file.calls) {
    if (call.startLine < route.body.startLine || call.endLine > route.body.endLine) continue;
    const dot = call.callee.lastIndexOf('.');
    const method = call.callee.slice(dot + 1);
    const receiver = dot === -1 ? '' : call.callee.slice(0, dot);
    if (!LOOKUP_METHOD.test(method)) continue;
    if (!CLEAR_LOOKUP.test(method) && !DATA_RECEIVER.test(receiver)) continue;
    // The filter may sit earlier in the chain, as in `objects.filter(owner=...).get(...)`.
    if (OWNER_FILTER.test(receiver) || call.argumentTexts.some((text) => OWNER_FILTER.test(text))) continue;

    for (const argument of call.argumentTexts) {
      const requestText = requestId(file, route, argument, call);
      if (requestText !== null) return { call, requestText };
    }
  }
  return null;
}

/** The request value that selects a record through this argument, if one does. */
function requestId(file: FileSummary, route: Route, argument: string, call: CallSummary): string | null {
  const value = readValue(file, argument, call.enclosingSymbol, call.startLine);
  if (!value.texts.some((text) => ID_NAME.test(text))) return null;
  if (value.request !== null) return argument;
  const input = route.inputs.find((name) => {
    const use = new RegExp(`(?<![\\w$.])${name.replace(/[^\w]/g, '')}(?![\\w$]|\\s*=(?!=))`);
    return value.texts.some((text) => use.test(text));
  });
  return input === undefined ? null : argument;
}

/** Anonymous functions are named by line, which moves. Number them in order instead. */
function stableNames(file: FileSummary): (symbol: string | null) => string {
  const order = file.symbols.filter((item) => item.name.startsWith('<anonymous@')).map((item) => item.name);
  return (symbol) => {
    if (symbol === null) return '';
    const index = order.indexOf(symbol);
    return index === -1 ? symbol : `<anonymous ${index + 1}>`;
  };
}

/**
 * A guard that was on a route before and is not there now. This needs no added line. Returns the
 * routes that got such a candidate.
 */
function removedGuards(
  input: AnalyzerInput,
  file: FileSummary,
  routes: readonly Route[],
  context: FrameworkContext,
  list: CandidateList,
): ReadonlySet<string> {
  const found = new Set<string>();
  const previous = input.previousFiles?.find((item) => item.path === file.path);
  if (previous === undefined) return found;

  const before = new Map(routesOf(previous, context).map((route) => [route.key, route]));
  const oldName = stableNames(previous);
  const newName = stableNames(file);

  for (const route of routes) {
    const old = before.get(route.key);
    if (old === undefined || oldName(old.symbol) !== newName(route.symbol)) continue;
    const kept = new Set(route.guards.map((guard) => guard.text));
    const lost = old.guards.find((guard) => !kept.has(guard.text));
    // A guard that was rewritten still counts as present when no fewer guards remain.
    if (lost === undefined || route.guards.length >= old.guards.length) continue;

    const added = input.changedLines.get(file.path)?.added ?? [];
    found.add(route.key);
    list.add(input.policy, {
      ruleId: 'GR_AUTH_GUARD_REMOVED',
      rule: ACCESS_RULES.GR_AUTH_GUARD_REMOVED,
      path: file.path,
      symbol: route.symbol,
      sink: { ...route.registration, text: route.label },
      source: { startLine: lost.startLine, endLine: lost.endLine, text: lost.text },
      prior: ACCESS_RULES.GR_AUTH_GUARD_REMOVED.prior,
      inDiff: touches(added, route.registration),
    });
  }
  return found;
}
