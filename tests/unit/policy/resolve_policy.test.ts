import { describe, expect, it } from 'vitest';
import { MAX_POLICY_BYTES, readPolicyDocument } from '../../../src/adapters/policy_file/yaml_reader.js';
import { DEFAULT_POLICY_SOURCE, STARTER_POLICY } from '../../../src/core/policy/defaults.js';
import { resolvePolicy } from '../../../src/core/policy/resolve_policy.js';
import { RULES } from '../../../src/core/rules/registry.js';

const options = { knownRuleIds: [...RULES.keys()] };

function read(text: string) {
  const document = readPolicyDocument(text);
  if (!document.ok) throw new Error(document.error.message);
  return document.value;
}

function errorsOf(text: string) {
  const result = resolvePolicy(read(text), options);
  return result.ok ? [] : result.error;
}

describe('resolvePolicy', () => {
  it('gives the defaults when there is no file', () => {
    const result = resolvePolicy(null, options);
    expect(result).toMatchObject({ ok: true, value: { source: DEFAULT_POLICY_SOURCE } });
  });

  it('accepts the starter policy', () => {
    expect(errorsOf(STARTER_POLICY)).toEqual([]);
  });

  it('names an unknown key, its line and the closest key', () => {
    expect(errorsOf('version: 1\nreviw: {}\n')).toEqual([
      { path: '/reviw', line: 2, message: 'unknown key "reviw". Did you mean "review"?' },
    ]);
  });

  it('suggests a rule and a layer name', () => {
    const rule = errorsOf('version: 1\nrules:\n  GR_ARCH_LAYER_VIOLATON: {mode: off}\n');
    expect(rule[0]?.message).toContain('Did you mean "GR_ARCH_LAYER_VIOLATION"?');
    const layer = errorsOf('version: 1\nlayers:\n  domain: {paths: [a], allow: [domian]}\n');
    expect(layer[0]?.message).toContain('Did you mean "domain"?');
  });

  it('checks the order of the confidence values', () => {
    const errors = errorsOf('version: 1\nconfidence:\n  inline: 0.9\n');
    expect(errors.map((error) => error.path)).toEqual(['/confidence/inline']);
  });

  it('refuses allow and deny together', () => {
    const errors = errorsOf('version: 1\nlayers:\n  a: {paths: [a], allow: [], deny: []}\n');
    expect(errors.map((error) => error.path)).toEqual(['/layers/a/deny']);
  });

  it.each([
    'version: 1\nbudget: {max_cost_usd: 6}\n',
    'version: 1\nbudget: {max_sessions: 21}\n',
    'version: 1\nconfidence: {blocking: 0.5}\n',
  ])('refuses a value past a hard limit: %j', (text) => {
    expect(errorsOf(text)).not.toEqual([]);
  });

  it('needs a reason to lower a secret rule', () => {
    const id = [...RULES.keys()].find((key) => key.startsWith('GR_SECRET_'));
    if (id === undefined) return;
    expect(errorsOf(`version: 1\nrules:\n  ${id}: {mode: off}\n`)[0]?.message).toContain('reason');
  });

  it('refuses a key inside the policy', () => {
    const errors = errorsOf('version: 1\nllm:\n  model: "https://user:pass@example.invalid"\n');
    expect(errors[0]?.message).toContain('must not hold');
  });
});

describe('readPolicyDocument', () => {
  it.each([
    ['a duplicate key', 'version: 1\nversion: 1\n', 2],
    ['a custom tag', 'version: 1\nreview: !thing {}\n', 2],
  ])('refuses %s', (_name, text, line) => {
    expect(readPolicyDocument(text)).toMatchObject({ ok: false, error: { line } });
  });

  it('refuses a file larger than 256 KB', () => {
    expect(readPolicyDocument(`# ${'x'.repeat(MAX_POLICY_BYTES)}\n`).ok).toBe(false);
  });

  it('refuses too many aliases', () => {
    const text = `a: &a [1]\nb: [${'*a, '.repeat(60)}*a]\n`;
    expect(readPolicyDocument(text).ok).toBe(false);
  });
});
