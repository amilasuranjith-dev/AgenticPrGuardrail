import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
  validateFinding,
  validatePolicy,
  validateSuppressionFile,
  validateVerdict,
  type ValidationResult,
} from '../../../src/generated/validators.js';

const SHA = '9f2c4e6a8b0d1f3e5a7c9b2d4f6e8a0c1b3d5f7e';
const HASH = '3b7e1c09a4d2f8653b7e1c09a4d2f8653b7e1c09a4d2f8653b7e1c09a4d2f865';

const finding = {
  schema_version: '1.0',
  finding_id: 'F3b7e1c09a4d2f865',
  fingerprint: HASH,
  rule_id: 'GR_IDOR_UNSCOPED_LOOKUP',
  title: 'Invoice can be read by users from another tenant',
  category: 'idor',
  cwe: ['CWE639'],
  severity: 'high',
  confidence: 0.92,
  confidence_band: 'high',
  origin: 'hybrid',
  analyzers: [{ name: 'ast_analyzer', version: '0.1.0' }],
  verdict: 'confirmed',
  disposition: 'blocking',
  status: 'open',
  location: {
    path: 'src/controllers/invoice.ts',
    start_line: 42,
    end_line: 42,
    side: 'RIGHT',
    symbol: 'InvoiceController.download',
    in_diff: true,
  },
  evidence: [
    {
      role: 'sink',
      path: 'src/controllers/invoice.ts',
      start_line: 42,
      end_line: 42,
      commit_sha: SHA,
      snippet: 'const invoice = await invoices.findById(req.params.id);',
    },
  ],
  message: 'Any logged in user can change the ID and download an invoice of another customer.',
  remediation: {
    summary: 'Add the tenant ID from the session to the lookup.',
    example_before: null,
    example_after: null,
    auto_applicable: false,
  },
  suppression: null,
  run: {
    run_id: 'run_example_001',
    base_sha: SHA,
    head_sha: SHA,
    policy_hash: HASH,
    model_alias: null,
    prompt_version: null,
  },
  created_at_ms: 1798416000000,
};

const verdict = {
  candidate_id: 'c1',
  verdict: 'confirmed',
  reason: 'The lookup uses only the ID from the URL.',
  evidence: [{ anchor_id: 'L0042', role: 'sink', quote: 'findById(req.params.id)' }],
  checked_locations: ['src/routes/billing.ts'],
  remediation_summary: 'Scope the lookup by tenant.',
};

const suppression = {
  fingerprint: HASH,
  reason: 'false_positive',
  actor: 'reviewer',
  created_at_ms: 1798416000000,
};

function paths(result: ValidationResult<unknown>): string[] {
  return result.ok ? [] : result.error.map((error) => error.path);
}

describe('validateFinding', () => {
  it('accepts a valid finding', () => {
    expect(validateFinding(finding)).toEqual({ ok: true, value: finding });
  });

  it.each([
    ['origin', 'llm_only'],
    ['verdict', 'refuted'],
    ['verdict', 'uncertain'],
    ['verdict', 'not_verified'],
  ])('rejects a blocking finding with %s=%s', (key, value) => {
    const result = validateFinding({ ...finding, [key]: value });
    expect(result.ok).toBe(false);
    expect(paths(result)).toContain('/disposition');
  });

  it.each(['advisory', 'suppressed'])('accepts an llm_only finding that is %s', (disposition) => {
    expect(validateFinding({ ...finding, origin: 'llm_only', disposition }).ok).toBe(true);
  });

  it('reports the path of an unknown key', () => {
    expect(paths(validateFinding({ ...finding, blocking: true }))).toContain('/blocking');
  });

  it('rejects an own __proto__ key', () => {
    const hostile = JSON.parse(`{"__proto__":{"a":1},${JSON.stringify(finding).slice(1)}`) as unknown;
    expect(paths(validateFinding(hostile))).toContain('/__proto__');
    expect(({} as Record<string, unknown>)['a']).toBeUndefined();
  });

  it('does not accept inherited fields', () => {
    expect(validateFinding(Object.create(finding)).ok).toBe(false);
  });

  it.each([null, undefined, 1, 'text', [], {}])('returns errors and does not throw for %j', (value) => {
    expect(validateFinding(value).ok).toBe(false);
  });

  it('does not throw when a getter throws', () => {
    const hostile = {
      ...finding,
      get title(): string {
        throw new Error('boom');
      },
    };
    expect(validateFinding(hostile).ok).toBe(false);
  });
});

describe('validateVerdict', () => {
  it('accepts a valid verdict', () => {
    expect(validateVerdict(verdict).ok).toBe(true);
  });

  it.each([
    { verdict: 'blocking' },
    { reason: 'too short' },
    { evidence: [{ anchor_id: 'X1', role: 'sink', quote: 'abc' }] },
    { extra: true },
  ])('rejects %j', (change) => {
    expect(validateVerdict({ ...verdict, ...change }).ok).toBe(false);
  });
});

describe('validatePolicy', () => {
  it('accepts a minimal and a typical policy', () => {
    expect(validatePolicy({ version: 1 }).ok).toBe(true);
    expect(
      validatePolicy({
        version: 1,
        layers: { ui: { paths: ['src/ui/**'], allow: ['shared'] } },
        rules: { GR_ARCH_LAYER_VIOLATION: { mode: 'enforce', severity: 'high' } },
        confidence: { blocking: 0.8, inline: 0.6, summary: 0.4 },
      }).ok,
    ).toBe(true);
  });

  it.each([
    [{}, '/version'],
    [{ version: 2 }, '/version'],
    [{ version: 1, reviews: {} }, '/reviews'],
    [{ version: 1, llm: { api_key: 'placeholder' } }, '/llm/api_key'],
    [{ version: 1, confidence: { blocking: 0.5 } }, '/confidence/blocking'],
    [{ version: 1, budget: { max_cost_usd: 6 } }, '/budget/max_cost_usd'],
    [{ version: 1, layers: { ui: { paths: ['a'], allow: [], deny: [] } } }, '/layers/ui'],
  ])('rejects %j at %s', (policy, path) => {
    expect(paths(validatePolicy(policy))).toContain(path);
  });

  it('rejects a __proto__ layer name', () => {
    const hostile = JSON.parse('{"version":1,"layers":{"__proto__":{"paths":["a"]}}}') as unknown;
    expect(validatePolicy(hostile).ok).toBe(false);
  });
});

describe('validateSuppressionFile', () => {
  const file = (entry: object) => ({ version: 1, suppressions: [entry] });

  it('accepts a false positive with no expiry', () => {
    expect(validateSuppressionFile(file(suppression)).ok).toBe(true);
  });

  it.each(['accepted_risk', 'fix_planned'])('requires an expiry for %s', (reason) => {
    expect(validateSuppressionFile(file({ ...suppression, reason })).ok).toBe(false);
    expect(validateSuppressionFile(file({ ...suppression, reason, expires_at_ms: null })).ok).toBe(false);
    expect(validateSuppressionFile(file({ ...suppression, reason, expires_at_ms: 1 })).ok).toBe(true);
  });

  it('rejects unknown keys and a bad fingerprint', () => {
    expect(validateSuppressionFile(file({ ...suppression, extra: 1 })).ok).toBe(false);
    expect(validateSuppressionFile(file({ ...suppression, fingerprint: 'abc' })).ok).toBe(false);
  });
});

describe('compiled validators', () => {
  it('run with code generation from strings forbidden', () => {
    const moduleUrl = new URL('../../../src/generated/validators.js', import.meta.url).href;
    const script = `
      const validators = await import(${JSON.stringify(moduleUrl)});
      const results = [
        validators.validateFinding(${JSON.stringify(finding)}).ok,
        validators.validateVerdict(${JSON.stringify(verdict)}).ok,
        validators.validatePolicy({ version: 1 }).ok,
        validators.validateSuppressionFile({ version: 1, suppressions: [] }).ok,
      ];
      process.stdout.write(JSON.stringify(results));
    `;
    const output = execFileSync(
      process.execPath,
      ['--disallow-code-generation-from-strings', '--input-type=module', '--eval', script],
      { encoding: 'utf8' },
    );
    expect(JSON.parse(output)).toEqual([true, true, true, true]);
  });
});
