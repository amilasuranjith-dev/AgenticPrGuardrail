import type { CandidateRule } from './sink_rules.js';

export const ACCESS_RULES = {
  GR_IDOR_UNSCOPED_LOOKUP: {
    category: 'idor',
    title: 'Record looked up by request ID without an owner check',
    severity: 'high',
    cwe: 'CWE639',
    prior: 0.45,
    hypothesis: 'Can one user read or change a record of another user through {sink} with a changed {source}?',
    message: 'A record is selected by an ID from the request, with no owner or tenant filter and no guard.',
    remediation: 'Add the current user or tenant to the filter, or check ownership before use.',
    lesson:
      'Being logged in is not the same as owning a record. Filter every lookup by the current user or tenant, so a changed ID finds nothing.',
  },
  GR_AUTH_MISSING_GUARD: {
    category: 'authorization',
    title: 'Route changes data without an access check',
    severity: 'high',
    cwe: 'CWE862',
    prior: 0.35,
    hypothesis: 'Can a caller without permission use {sink} to change data?',
    message: 'This route changes data and no authentication or authorization guard was found for it.',
    remediation: 'Add a guard to the route or its router, or name your guard in .guardrail.yml.',
    lesson:
      'Each route needs its own answer to who may call it. A check in the user interface does not protect the server.',
  },
  GR_AUTH_GUARD_REMOVED: {
    category: 'authorization',
    title: 'An access check was removed',
    severity: 'high',
    cwe: 'CWE862',
    prior: 0.5,
    hypothesis: 'Does removing {source} let more callers reach {sink} than before?',
    message: 'A guard that protected this code is no longer there.',
    remediation: 'Restore the guard, or show where the same check happens now.',
    lesson:
      'A removed line adds no new code to read, so it is easy to miss. Treat every removed check as a change in who has access.',
  },
} as const satisfies Readonly<Record<string, CandidateRule>>;

export type AccessRuleId = keyof typeof ACCESS_RULES;
