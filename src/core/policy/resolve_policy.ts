import { createHash } from 'node:crypto';
import { closest } from '../../domain/closest.js';
import { err, ok, type Result } from '../../domain/result.js';
import type { Policy } from '../../domain/types.js';
import { validatePolicy } from '../../generated/validators.js';
import type { PolicyDocument } from '../../ports/policy_source.js';
import { DEFAULT_CONFIDENCE, DEFAULT_POLICY, DEFAULT_POLICY_SOURCE, POLICY_FILE } from './defaults.js';

export interface ResolvedPolicy {
  readonly policy: Policy;
  readonly source: string;
  readonly hash: string;
}

export interface PolicyError {
  /** JSON pointer to the wrong value. */
  readonly path: string;
  readonly line: number | null;
  readonly message: string;
}

export interface ResolveOptions {
  readonly knownRuleIds: readonly string[];
}

// Keys allowed at each place. `*` stands for a name the user chooses.
const KEYS: Readonly<Record<string, readonly string[]>> = {
  '': ['version', 'review', 'layers', 'restricted_imports', 'guards', 'rules', 'secrets', 'confidence', 'budget', 'privacy', 'llm'],
  '/review': ['strict', 'fail_on_degraded', 'ignore_paths', 'sensitive_paths'],
  '/layers/*': ['paths', 'allow', 'deny'],
  '/restricted_imports/*': ['packages', 'except_paths', 'message'],
  '/guards': ['authentication', 'authorization'],
  '/rules/*': ['mode', 'severity', 'reason'],
  '/secrets': ['ignore_paths'],
  '/confidence': ['blocking', 'inline', 'summary'],
  '/budget': ['max_cost_usd', 'max_input_tokens', 'max_output_tokens', 'max_sessions'],
  '/privacy': ['allow_external_egress', 'never_send_paths'],
  '/llm': ['provider', 'model', 'models'],
  '/llm/models/*': ['vendor_id', 'input_usd_per_million', 'output_usd_per_million'],
};

const CREDENTIAL = /:\/\/[^/\s:@]+:[^/\s@]+@|\b(?:sk-[\w-]{16,}|gh[pousr]_\w{20,}|AKIA[0-9A-Z]{16})/;

/** A missing file gives the defaults. A wrong file is an error, never a silent fallback. */
export function resolvePolicy(
  document: PolicyDocument | null,
  options: ResolveOptions,
): Result<ResolvedPolicy, readonly PolicyError[]> {
  if (document === null) return ok(resolved(DEFAULT_POLICY, DEFAULT_POLICY_SOURCE));

  const errors: PolicyError[] = [];
  const add = (path: string, message: string): void => {
    errors.push({ path, message, line: document.lineOf(path) });
  };
  const root = document.value;

  if (isRecord(root) && isRecord(root.layers)) {
    for (const [name, layer] of Object.entries(root.layers)) {
      if (isRecord(layer) && layer.allow !== undefined && layer.deny !== undefined) {
        add(`/layers/${escape(name)}/deny`, 'use "allow" or "deny" in a layer, not both');
      }
    }
  }
  if (errors.length > 0) return err(errors);

  const checked = validatePolicy(root);
  if (!checked.ok) {
    for (const problem of checked.error) add(problem.path, describe(problem.path, problem.message));
    return err(errors);
  }
  const value = checked.value;
  const merged = merge(value);

  const { blocking, inline, summary } = merged.confidence ?? {};
  if ((summary as number) > (inline as number)) {
    add('/confidence/summary', `"summary" (${summary}) must not be higher than "inline" (${inline})`);
  }
  if ((inline as number) > (blocking as number)) {
    add('/confidence/inline', `"inline" (${inline}) must not be higher than "blocking" (${blocking})`);
  }

  const layers = Object.keys(value.layers ?? {});
  for (const [name, layer] of Object.entries(value.layers ?? {})) {
    for (const key of ['allow', 'deny'] as const) {
      for (const [index, other] of (layer[key] ?? []).entries()) {
        if (!layers.includes(other)) {
          add(`/layers/${escape(name)}/${key}/${index}`, `unknown layer "${other}"${suggest(other, layers)}`);
        }
      }
    }
  }

  for (const [ruleId, override] of Object.entries(value.rules ?? {})) {
    if (!options.knownRuleIds.includes(ruleId)) {
      add(`/rules/${ruleId}`, `unknown rule "${ruleId}"${suggest(ruleId, options.knownRuleIds)}`);
    } else if (
      ruleId.startsWith('GR_SECRET_') &&
      override.reason === undefined &&
      ((override.mode !== undefined && override.mode !== 'enforce') ||
        (override.severity !== undefined && override.severity !== 'critical'))
    ) {
      add(`/rules/${ruleId}`, 'lowering a secret rule needs a written "reason"');
    }
  }

  findCredentials(value, '', add);

  return errors.length > 0 ? err(errors) : ok(resolved(merged, POLICY_FILE));
}

export function formatPolicyError(error: PolicyError): string {
  const where = error.line === null ? POLICY_FILE : `${POLICY_FILE}:${error.line}`;
  return `${where}: ${error.path === '' ? '/' : error.path}: ${error.message}`;
}

function resolved(policy: Policy, source: string): ResolvedPolicy {
  return { policy, source, hash: createHash('sha256').update(JSON.stringify(policy)).digest('hex') };
}

function merge(value: Policy): Policy {
  return {
    ...value,
    review: { ...DEFAULT_POLICY.review, ...value.review },
    confidence: { ...DEFAULT_CONFIDENCE, ...value.confidence },
    budget: { ...DEFAULT_POLICY.budget, ...value.budget },
    privacy: { ...DEFAULT_POLICY.privacy, ...value.privacy },
    llm: { ...DEFAULT_POLICY.llm, ...value.llm },
  };
}

function describe(path: string, message: string): string {
  const parts = path.split('/');
  const key = parts.pop() ?? '';
  const known = KEYS[pattern(parts)];
  if (known !== undefined && path !== '' && !known.includes(key) && /additional|unknown/i.test(message)) {
    const near = closest(key, known);
    return near === null
      ? `unknown key "${key}". Allowed keys: ${known.join(', ')}`
      : `unknown key "${key}". Did you mean "${near}"?`;
  }
  return message;
}

function pattern(parts: readonly string[]): string {
  const named = parts[1] === 'layers' || parts[1] === 'restricted_imports' || parts[1] === 'rules' ? 2 : -1;
  const model = parts[1] === 'llm' && parts[2] === 'models' ? 3 : -1;
  return parts.map((part, index) => (index === named || index === model ? '*' : part)).join('/');
}

function suggest(value: string, known: readonly string[]): string {
  const near = closest(value, known);
  return near === null ? '' : `. Did you mean "${near}"?`;
}

function findCredentials(value: unknown, path: string, add: (path: string, message: string) => void): void {
  if (typeof value === 'string') {
    if (CREDENTIAL.test(value)) add(path, 'the policy must not hold an API key or a URL with a password');
  } else if (typeof value === 'object' && value !== null) {
    for (const [key, child] of Object.entries(value)) findCredentials(child, `${path}/${escape(key)}`, add);
  }
}

function escape(key: string): string {
  return key.replaceAll('~', '~0').replaceAll('/', '~1');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
