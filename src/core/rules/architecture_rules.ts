import type { Category, Severity } from '../../domain/types.js';

export interface ArchitectureRule {
  readonly category: Category;
  readonly title: string;
  readonly severity: Severity;
  readonly mode: 'advisory' | 'enforce';
  readonly message: string;
  readonly remediation: string;
  readonly lesson: string;
}

export const ARCHITECTURE_RULES = {
  GR_ARCH_LAYER_VIOLATION: {
    category: 'architecture_boundary',
    title: 'New import crosses a layer boundary',
    severity: 'high',
    mode: 'enforce',
    message: 'This change adds an import that the layer rules in .guardrail.yml do not allow.',
    remediation: 'Depend on an interface in a layer you are allowed to use, or move the code.',
    lesson:
      'Layer rules keep the core free of input and output details. One direct import is enough to tie them together, and the next one is easier to add.',
  },
  GR_ARCH_RESTRICTED_IMPORT: {
    category: 'restricted_import',
    title: 'New import of a restricted package',
    severity: 'high',
    mode: 'enforce',
    message: 'This change imports a package that the policy restricts to other paths.',
    remediation: 'Use the approved module that the policy message names.',
    lesson:
      'Restricting a package to one place means there is one place to review, test and secure every use of it.',
  },
  GR_POLICY_CHANGE: {
    category: 'policy_change',
    title: 'This change edits the review policy or a workflow',
    severity: 'medium',
    mode: 'advisory',
    message: 'A file that decides what gets checked was changed. A person should read it.',
    remediation: 'Confirm that the new policy is wanted before you merge.',
    lesson:
      'A change that weakens a check can hide every later problem, so it is always shown, even when everything else passes.',
  },
} as const satisfies Readonly<Record<string, ArchitectureRule>>;
