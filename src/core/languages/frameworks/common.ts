/*
 * What every framework map returns, and how a guard is recognized. A guard is known by its name:
 * a common one, or one listed under `guards` in the policy.
 */

import type { FileSummary, LineRange } from '../../../ports/language_adapter.js';

export interface GuardUse extends LineRange {
  readonly text: string;
}

export interface Route {
  /** Stays the same when lines move, so a route can be compared before and after a change. */
  readonly key: string;
  /** `any` when the method cannot be read from the summary. */
  readonly method: 'get' | 'post' | 'put' | 'patch' | 'delete' | 'all' | 'any';
  /** The handler, when it is in the same file. */
  readonly symbol: string | null;
  /** The handler body, or the registration when the handler is elsewhere. */
  readonly body: LineRange;
  readonly label: string;
  readonly registration: LineRange;
  /** Guards on the route, its router or inside its handler. */
  readonly guards: readonly GuardUse[];
  /** Guards that may not run for this route, such as a root middleware. */
  readonly weakGuards: readonly GuardUse[];
  /** Names through which the handler receives request values, besides the request object. */
  readonly inputs: readonly string[];
}

export interface FrameworkContext {
  readonly isGuard: (name: string) => boolean;
  readonly contextFiles: readonly FileSummary[];
}

export interface FrameworkMap {
  readonly name: string;
  /** Empty when the file does not use this framework. */
  routes(file: FileSummary, context: FrameworkContext): Route[];
}

const COMMON_GUARD = /^(?:authenticate|authorize|authorise|isAuthenticated|isAuthorized|ensureLoggedIn|withAuth|auth|authMiddleware|jwtVerify|getServerSession|currentUser|login_required|permission_required|user_passes_test|staff_member_required|LoginRequiredMixin|PermissionRequiredMixin|UserPassesTestMixin|IsAuthenticated|IsAdminUser|get_current_user|get_current_active_user)$/;
const GUARD_SHAPE = /^(?:require|ensure|check|verify|assert)_?\w*(?:auth|user|session|login|admin|role|permission|access|owner)\w*$/i;

export function guardMatcher(names: readonly string[]): (name: string) => boolean {
  const own = new Set(names);
  return (name) => {
    const last = name.slice(name.lastIndexOf('.') + 1);
    return own.has(name) || own.has(last) || COMMON_GUARD.test(last) || GUARD_SHAPE.test(last);
  };
}

export function mentionsGuard(text: string, isGuard: (name: string) => boolean): boolean {
  const names = text.match(/[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*/g) ?? [];
  return names.some(isGuard);
}

/*
 * A condition about the caller. A bare `!user` is left out on purpose: it is usually the "not found"
 * check after a lookup, which protects nothing.
 */
const OWNERSHIP = /\b(?:req|request|ctx)\.(?:user|auth|session)\b|\b(?:session|currentUser|current_user|isAdmin|is_admin|is_staff|roles?|permissions?|has_perm\w*|owner\w*|tenant\w*|authorId|author_id|userId|user_id)\b|\buser\.(?:id|role|is_\w+)\b/i;

/** Checks written inside the handler: guard calls, and conditions that stop on the caller. */
export function bodyGuards(file: FileSummary, body: LineRange, context: FrameworkContext): GuardUse[] {
  const within = (item: LineRange): boolean => item.startLine >= body.startLine && item.endLine <= body.endLine;
  const found: GuardUse[] = [];
  for (const call of file.calls.filter(within)) {
    const dependency = /^(?:Depends|Security)$/.test(call.callee);
    if (dependency ? call.argumentTexts.some((a) => mentionsGuard(a, context.isGuard)) : context.isGuard(call.callee)) {
      found.push({
        startLine: call.startLine,
        endLine: call.endLine,
        text: `${call.callee}(${call.argumentTexts.join(', ')})`,
      });
    }
  }
  for (const guard of file.guards.filter(within)) {
    if (OWNERSHIP.test(guard.text) || mentionsGuard(guard.text, context.isGuard)) {
      found.push({ startLine: guard.startLine, endLine: guard.endLine, text: guard.text });
    }
  }
  return found;
}

export function importsFrom(file: FileSummary, ...packages: string[]): boolean {
  return file.imports.some((item) =>
    packages.some(
      (name) => item.specifier === name || item.specifier.startsWith(`${name}.`) || item.specifier.startsWith(`${name}/`),
    ),
  );
}

/** Gives routes with equal names a number, in source order. */
export function keyer(): (base: string) => string {
  const seen = new Map<string, number>();
  return (base) => {
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return `${base} #${count}`;
  };
}
